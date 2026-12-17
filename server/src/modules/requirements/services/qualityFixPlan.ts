/**
 * 第 2 层补充：体检驱动纠偏（按体检问题逐条修复，与「对齐原文」模式互补）。
 * 以 auditRequirementPoints 的确定性报告为输入生成修复计划：
 * - multi_rule → AI 拆分（split，内容只来自原描述，禁止编造）；
 * - duplicate_title → AI 决定合并（merge）或改名区分（update）；
 * - category_missing → AI 归类（update）；
 * - pseudo_point → 确定性 delete（仍守引用：被测试点/场景/评论引用的跳过）；
 * - too_short / dangling_reference / priority_default → 补全需要原文依据，交给「对齐原文」模式，此处仅提示。
 * 计划同样走人工勾选确认 + applyFixPlan 事务应用；应用后前端自动复检对比，形成「体检 → 修复 → 复检」循环。
 */
import { jsonCompletion } from '../../../ai/client.js';
import { asyncDb } from '../../../db.js';
import type { AsyncDatabase } from '../../../db/async.js';
import { logAudit } from '../../platform/public.js';
import { auditRequirementPoints, normalizePointTitle } from './audit.js';
import { listRequirementPointsFullAsync } from '../repositories/pointQueries.js';
import {
  countPointReferences,
  pointsFingerprint,
  readPlanCache,
  writePlanCache,
  type ExistingPoint,
  type FixOp,
  type FixPlan,
} from './fixplan.js';

/** 体检修复的算法版本：修复策略/提示词变化时递增（与对齐模式的 FIXPLAN_VERSION 分开演进）。 */
export const QUALITY_PLAN_VERSION = 1;
/** 体检模式在计划缓存表中的 content_hash 占位：体检计划只依赖需求点指纹，与原文无关。 */
const QUALITY_CACHE_KEY = 'quality-mode';
/** 单次模型调用承载的问题数：multi_rule 的拆分结果较长，避免单次输出被截断。 */
const FIX_BATCH = 12;
const FIX_CONCURRENCY = 3;
/** 送入模型的问题描述长度上限：拆分只需要规则密集的前段。 */
const ISSUE_DESC_CHARS = 1500;

export interface QualityFixIssue {
  key: string;
  type: 'multi_rule' | 'duplicate_title' | 'category_missing';
  point_id: number;
  title: string;
  description: string;
  /** duplicate_title 组内其余同名点 */
  others?: Array<{ id: number; title: string; description: string }>;
}

export type QualityFixResolution =
  | { key: string; action: 'split'; points: Array<{ title: string; description: string; priority?: string; category?: string }> }
  | { key: string; action: 'merge'; survivor_id: number; description?: string }
  | { key: string; action: 'rename'; point_id: number; new_title: string }
  | { key: string; action: 'classify'; category: string }
  | { key: string; action: 'skip'; reason?: string };

const QUALITY_FIX_SYSTEM =
  '你是资深的测试需求分析师。只输出合法 JSON：{"fixes":[{"key":"","action":"split|merge|rename|classify|skip"}]}。\n' +
  '规则：\n' +
  '1. multi_rule：描述里含多条独立规则时拆分（action=split，points 数组，每条 {"title":"","description":"","priority":"P2","category":""}）：title 具体到能力（如「支持手机号验证码登录」），description 保留数值、边界、状态流转；只能使用原描述已有内容归纳，禁止编造；每条应是可独立验证的行为；无法拆就 action=skip。\n' +
  '2. duplicate_title：组内点去掉编号后同名。描述同一能力 → action=merge，survivor_id 选内容更完整的一条，需要时可给 description 补充合并说明；是不同功能撞名 → action=rename，point_id 指定要改名的一条，new_title 具体区分差异（不要只加序号）。\n' +
  '3. category_missing：action=classify，category 从参考分类中选最贴切的一个，都不合适就自拟简短业务名词。\n' +
  '4. 每个问题必须回一条 fix 且 key 原样带回；不确定就 action=skip。';

const clipIssueDesc = (text: string) => {
  const flat = String(text || '').trim();
  return flat.length > ISSUE_DESC_CHARS ? `${flat.slice(0, ISSUE_DESC_CHARS)}…` : flat;
};

/** 默认模型决议：按批调 jsonCompletion，输出受控为 fixes 数组。 */
async function resolveWithAi(batch: QualityFixIssue[], categories: string[]): Promise<QualityFixResolution[]> {
  const value = await jsonCompletion(
    `【业务分类参考】${categories.join('、') || '（暂无）'}\n\n【待修复问题清单】\n${JSON.stringify(batch)}\n\n请逐条给出修复决议，按系统提示的 JSON 结构输出。`,
    { system: QUALITY_FIX_SYSTEM, max_tokens: 3500 }
  );
  return Array.isArray((value as any)?.fixes) ? (value as any).fixes as QualityFixResolution[] : [];
}

export interface BuildQualityFixPlanOptions {
  force?: boolean;
  /** 测试注入点 */
  database?: AsyncDatabase;
  /** 测试注入点：逐批返回修复决议 */
  resolve?: (batch: QualityFixIssue[], categories: string[]) => Promise<QualityFixResolution[]>;
}

export interface QualityFixPlanResult {
  plan: FixPlan;
  /** 构建时的体检基线，供应用后复检对比 */
  report: { total: number; issue_count: number; score: number };
}

/** 以体检报告为输入生成修复计划；命中缓存时直接复用（体检报告由当前点重算，天然一致）。 */
export async function buildQualityFixPlan(requirementId: number, options: BuildQualityFixPlanOptions = {}): Promise<QualityFixPlanResult> {
  const database = options.database || asyncDb;
  const resolve = options.resolve || resolveWithAi;
  const points = await listRequirementPointsFullAsync(requirementId, database) as any[];
  const rows: ExistingPoint[] = points.map((row) => ({ ...row, status: row.status || 'open' }));
  const report = auditRequirementPoints(rows);
  if (!rows.length) return { plan: { ops: [], summary: emptySummary(0, ['该文档暂无需求点']) }, report: { total: 0, issue_count: 0, score: 100 } };

  const pointsHash = pointsFingerprint(rows);
  if (options.force !== true) {
    const cachedPlan = await readPlanCache(database, requirementId, QUALITY_CACHE_KEY, pointsHash, QUALITY_PLAN_VERSION);
    if (cachedPlan) return { plan: cachedPlan, report: { total: report.total, issue_count: report.issue_count, score: report.score } };
  }

  const byId = new Map<number, ExistingPoint>(rows.map((row) => [Number(row.id), row]));
  const ops: FixOp[] = [];
  const warnings: string[] = [];

  // 章节伪点：确定性删除，仍守引用（应用侧同样有守卫兜底）
  let referencedPseudo = 0;
  for (const issue of report.issues) {
    if (issue.type !== 'pseudo_point' || issue.point_id === null) continue;
    const refs = await countPointReferences(database, issue.point_id);
    if (refs > 0) {
      referencedPseudo += 1;
      continue;
    }
    const point = byId.get(issue.point_id)!;
    ops.push({
      op: 'delete',
      point_id: point.id,
      point_title: point.title,
      reason: '体检：章节标题被当成了需求点',
      evidence: String(point.description || '').slice(0, 80),
      on_confirmed: point.status === 'confirmed' || undefined,
    });
  }
  if (referencedPseudo) warnings.push(`${referencedPseudo} 个章节伪点仍被测试点/场景/评论引用，不能直接删除（可在「对齐原文」模式中合并进具体功能点）`);

  // 需要原文依据的问题交给「对齐原文」模式，这里只提示数量
  const deferred = report.issues.filter((issue) => issue.type === 'too_short' || issue.type === 'dangling_reference').length;
  if (deferred) warnings.push(`${deferred} 条内容缺失/过短问题需要补全原文内容，请使用「对齐原文」模式处理`);
  if (report.by_type.priority_default) warnings.push('优先级几乎全是默认 P2：可在「对齐原文」模式中让 AI 按业务重要性校准');

  // AI 修复的问题清单：multi_rule / category_missing 逐点，duplicate_title 按同名组
  const aiIssues: QualityFixIssue[] = [];
  for (const issue of report.issues) {
    if (issue.point_id === null) continue;
    const point = byId.get(issue.point_id);
    if (!point) continue;
    if (issue.type === 'multi_rule') {
      aiIssues.push({ key: `multi:${point.id}`, type: 'multi_rule', point_id: point.id, title: point.title, description: clipIssueDesc(point.description) });
    } else if (issue.type === 'category_missing') {
      aiIssues.push({ key: `cat:${point.id}`, type: 'category_missing', point_id: point.id, title: point.title, description: clipIssueDesc(point.description) });
    }
  }
  const byNormalized = new Map<string, ExistingPoint[]>();
  for (const point of rows) {
    const key = normalizePointTitle(point.title);
    if (!key) continue;
    const group = byNormalized.get(key) || [];
    group.push(point);
    byNormalized.set(key, group);
  }
  for (const group of byNormalized.values()) {
    if (group.length < 2) continue;
    aiIssues.push({
      key: `dup:${group.map((point) => point.id).join('-')}`,
      type: 'duplicate_title',
      point_id: group[0].id,
      title: group[0].title,
      description: clipIssueDesc(group[0].description),
      others: group.slice(1).map((point) => ({ id: point.id, title: point.title, description: clipIssueDesc(point.description) })),
    });
  }

  // 参考分类：取同文档现有点中出现最多的分类
  const categoryCount = new Map<string, number>();
  for (const point of rows) {
    const category = String(point.category || '').trim();
    if (category) categoryCount.set(category, (categoryCount.get(category) || 0) + 1);
  }
  const categories = [...categoryCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([category]) => category);

  // 分批并发调模型，按 key 映射回操作
  const resolutions = new Map<string, QualityFixResolution>();
  let cursor = 0;
  const worker = async () => {
    while (cursor < aiIssues.length) {
      const batch = aiIssues.slice(cursor, cursor + FIX_BATCH);
      cursor += FIX_BATCH;
      if (!batch.length) return;
      for (const fix of await resolve(batch, categories)) {
        if (fix && typeof fix.key === 'string') resolutions.set(fix.key, fix);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(FIX_CONCURRENCY, Math.ceil(aiIssues.length / FIX_BATCH) || 1) }, () => worker()));

  const applyResolution = (issue: QualityFixIssue, fix: QualityFixResolution | undefined): boolean => {
    if (!fix || fix.action === 'skip') return false;
    if (issue.type === 'multi_rule' && fix.action === 'split' && Array.isArray(fix.points) && fix.points.length >= 2) {
      const point = byId.get(issue.point_id)!;
      ops.push({
        op: 'split',
        point_id: point.id,
        point_title: point.title,
        points: fix.points.slice(0, 6).map((part) => ({
          title: String(part?.title || '').trim(),
          description: String(part?.description || '').trim(),
          priority: String(part?.priority || 'P2').toUpperCase(),
          category: String(part?.category || point.category || '').trim(),
          code: '',
        })),
        old: { description: point.description },
        reason: '体检：一条需求点包含多条独立规则，按规则拆分（内容取自原描述）',
        evidence: clipIssueDesc(point.description).slice(0, 80),
        on_confirmed: point.status === 'confirmed' || undefined,
      });
      return true;
    }
    if (issue.type === 'duplicate_title' && (fix.action === 'merge' || fix.action === 'rename')) {
      const groupIds = [issue.point_id, ...(issue.others || []).map((other) => other.id)];
      if (fix.action === 'merge') {
        const survivor = byId.get(Number(fix.survivor_id));
        if (!survivor || !groupIds.includes(survivor.id)) return false;
        const absorbIds = groupIds.filter((id) => id !== survivor.id);
        if (!absorbIds.length) return false;
        const confirmedInvolved = groupIds.some((id) => byId.get(id)?.status === 'confirmed');
        ops.push({
          op: 'merge',
          point_id: survivor.id,
          point_title: survivor.title,
          absorb_ids: absorbIds,
          absorb_titles: absorbIds.map((id) => byId.get(id)!.title),
          ...(String(fix.description || '').trim() ? { fields: { description: String(fix.description).trim() }, old: { description: survivor.description } } : {}),
          reason: '体检：与其他点去掉编号后同名且描述同一能力，合并保追溯链',
          on_confirmed: confirmedInvolved || undefined,
        });
        return true;
      }
      const target = byId.get(Number(fix.point_id));
      const newTitle = String(fix.new_title || '').trim();
      if (!target || !groupIds.includes(target.id) || !newTitle) return false;
      ops.push({
        op: 'update',
        point_id: target.id,
        point_title: target.title,
        fields: { title: newTitle },
        old: { title: target.title },
        reason: '体检：与同名点描述的是不同功能，改名区分',
        on_confirmed: target.status === 'confirmed' || undefined,
      });
      return true;
    }
    if (issue.type === 'category_missing' && fix.action === 'classify') {
      const category = String(fix.category || '').trim();
      const point = byId.get(issue.point_id)!;
      if (!category) return false;
      ops.push({
        op: 'update',
        point_id: point.id,
        point_title: point.title,
        fields: { category },
        old: { category: point.category },
        reason: '体检：需求点未分类，AI 按业务归类',
        on_confirmed: point.status === 'confirmed' || undefined,
      });
      return true;
    }
    return false;
  };
  const resolved = aiIssues.reduce((sum, issue) => sum + (applyResolution(issue, resolutions.get(issue.key)) ? 1 : 0), 0);
  if (resolved < aiIssues.length) warnings.push(`${aiIssues.length - resolved} 条问题未形成修复操作（模型判断无法处理或返回缺失），可在「对齐原文」模式或人工编辑中处理`);

  const updates = ops.filter((op) => op.op === 'update').length;
  const creates = ops.filter((op) => op.op === 'create').length;
  const deletes = ops.filter((op) => op.op === 'delete').length;
  const merges = ops.filter((op) => op.op === 'merge').length;
  const splits = ops.filter((op) => op.op === 'split').length;
  const absorbed = ops.reduce((sum, op) => sum + (op.absorb_ids?.length || 0), 0);
  const plan: FixPlan = {
    ops,
    summary: {
      existing: rows.length,
      ai_points: aiIssues.length,
      matched: 0,
      updates,
      creates,
      deletes,
      merges,
      absorbed,
      splits,
      untouched: 0,
      net: creates - deletes - absorbed,
      warnings,
    },
  };
  await writePlanCache(database, requirementId, QUALITY_CACHE_KEY, pointsHash, QUALITY_PLAN_VERSION, plan);
  return { plan, report: { total: report.total, issue_count: report.issue_count, score: report.score } };
}

function emptySummary(existing: number, warnings: string[]): FixPlan['summary'] {
  return {
    existing,
    ai_points: 0,
    matched: 0,
    updates: 0,
    creates: 0,
    deletes: 0,
    merges: 0,
    absorbed: 0,
    splits: 0,
    untouched: 0,
    net: 0,
    warnings,
  };
}

/** 供审计日志使用的简短摘要（与路由共用，避免重复拼装）；未形成操作的问题数由 warnings 如实告警。 */
export function qualityFixPlanSummaryText(summary: FixPlan['summary']): string {
  return `拆分 ${summary.splits}、合并 ${summary.merges}（吸收 ${summary.absorbed}）、改名/分类 ${summary.updates}、新增 ${summary.creates}、删除 ${summary.deletes}`;
}

/** 构建入口的审计记录：与对齐模式的 buildFixPlan 不同，这里不带原文哈希语义，只记问题基线。 */
export async function buildQualityFixPlanWithAudit(requirementId: number, userName: string, options: BuildQualityFixPlanOptions = {}): Promise<QualityFixPlanResult> {
  const result = await buildQualityFixPlan(requirementId, options);
  logAudit(
    userName,
    'req_quality_fix_plan_build',
    `req:${requirementId}`,
    `构建体检修复计划${options.force ? '（强制重建）' : ''}${result.plan.summary.cached ? '（命中缓存）' : ''}：基线问题 ${result.report.issue_count}（分数 ${result.report.score}），${qualityFixPlanSummaryText(result.plan.summary)}`
  );
  return result;
}
