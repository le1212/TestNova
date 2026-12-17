/** 纠偏计划校验与事务应用：字段白名单、漂移守卫、引用随迁与幂等落库。 */
import { asyncDb, now } from '../../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import { logAudit } from '../../platform/public.js';
import { markRequirementPointsAnalysisStale } from './staleness.js';
import { normalizePointTitle } from './audit.js';
import type { StructuredPoint } from './structure.js';
import { listRequirementPointsFullAsync } from '../repositories/pointQueries.js';
import {
  countPointReferences as countPointReferencesRow,
  deleteRequirementPointAnalysis,
  deleteRequirementPoint as deleteRequirementPointRow,
  deleteRequirementPointsByIds,
  insertRequirementPointWithNextSort,
  reassignMergedPointLinks as reassignMergedPointLinksRow,
  stampMergedTestPointSources,
  updateRequirementPointFields,
} from '../repositories/points.js';

export const PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3']);
export const flatText = (value: string) => String(value || '').replace(/\s+/g, '').trim();

export type FixOpType = 'update' | 'merge' | 'delete' | 'create' | 'split';

export interface FixOpFields {
  title?: string;
  description?: string;
  priority?: string;
  category?: string;
}

export interface FixOp {
  op: FixOpType;
  /** update/merge/delete 指向既有需求点（merge 指向合并后的主点） */
  point_id?: number;
  point_title?: string;
  fields?: FixOpFields;
  /** update/merge 的旧值快照（仅变化的字段），供前端渲染 diff */
  old?: FixOpFields;
  /** create 的新需求点 */
  point?: StructuredPoint;
  /** split 的拆分结果（第一条回写原点保住挂载关系，其余按顺序新建） */
  points?: StructuredPoint[];
  /** merge 被并入主点的需求点 */
  absorb_ids?: number[];
  absorb_titles?: string[];
  reason: string;
  evidence?: string;
  /** 目标点已被人工确认时置位：UI 默认不勾选，apply 时服务端强校验 */
  on_confirmed?: boolean;
}

export interface FixPlanSummary {
  existing: number;
  ai_points: number;
  /** AI 点与现有点成功配对的数量（标题精确 + 语义匹配） */
  matched: number;
  updates: number;
  creates: number;
  deletes: number;
  merges: number;
  /** merge 被吸收的需求点条数 */
  absorbed: number;
  /** split 应用后的操作条数 */
  splits: number;
  untouched: number;
  /** 应用全部操作后需求点的净变化（create 为正，delete/merge 吸收为负） */
  net: number;
  warnings: string[];
  /** 本次是否命中缓存（未重新调用模型） */
  cached?: boolean;
  /** 缓存计划的生成时间（仅计划级缓存命中时携带） */
  cached_at?: string;
}

export interface FixPlan {
  ops: FixOp[];
  summary: FixPlanSummary;
}

/** 供计划构建使用的既有需求点行。 */
export interface ExistingPoint {
  id: number;
  title: string;
  description: string;
  priority: string;
  category: string;
  status?: string;
}

/** AI 点与现有点的语义配对阈值：低于此值视为「原文里新拆出的点」进 create。 */
export async function countPointReferences(database: AsyncQueryable, pointId: number): Promise<number> {
  return countPointReferencesRow(pointId, database);
}

export interface PlanValidation {
  ok: boolean;
  error?: string;
}

/** 逐条校验客户端提交的计划：归属、字段白名单、已确认点必须显式覆盖。 */
export function validateFixPlanOp(op: any, existingById: Map<number, ExistingPoint>): PlanValidation {
  if (!op || typeof op !== 'object') return { ok: false, error: '非法操作项' };
  if (op.op === 'create') {
    const title = String(op.point?.title || '').trim();
    if (!title) return { ok: false, error: 'create 缺少标题' };
    const priority = String(op.point?.priority || 'P2').toUpperCase();
    if (!PRIORITIES.has(priority)) return { ok: false, error: `非法优先级 ${priority}` };
    return { ok: true };
  }
  const pointId = Number(op.point_id);
  const existing = existingById.get(pointId);
  if (!existing) return { ok: false, error: `需求点 ${pointId} 不属于该文档` };
  if (op.op === 'delete') {
    if (existing.status === 'confirmed' && op.on_confirmed !== true) {
      return { ok: false, error: `需求点 ${pointId} 已确认，需显式覆盖才能删除` };
    }
    return { ok: true };
  }
  if (op.op === 'split') {
    if (existing.status === 'confirmed' && op.on_confirmed !== true) {
      return { ok: false, error: `需求点 ${pointId} 已确认，需显式覆盖才能拆分` };
    }
    const parts = Array.isArray(op.points) ? op.points : [];
    if (parts.length < 2) return { ok: false, error: '拆分至少需要两条结果' };
    for (const part of parts) {
      const title = String(part?.title || '').trim();
      if (!title) return { ok: false, error: '拆分结果缺少标题' };
      const priority = String(part?.priority || 'P2').toUpperCase();
      if (!PRIORITIES.has(priority)) return { ok: false, error: `拆分结果非法优先级 ${priority}` };
    }
    return { ok: true };
  }
  if (op.op === 'merge') {
    const absorbIds: number[] = Array.isArray(op.absorb_ids) ? op.absorb_ids.map(Number) : [];
    if (!absorbIds.length) return { ok: false, error: 'merge 缺少被并入的需求点' };
    if (new Set(absorbIds).size !== absorbIds.length) return { ok: false, error: 'merge 存在重复的并入目标' };
    for (const absorbId of absorbIds) {
      if (absorbId === pointId) return { ok: false, error: 'merge 不能把主点并入自身' };
      if (!existingById.has(absorbId)) return { ok: false, error: `需求点 ${absorbId} 不属于该文档` };
    }
    const confirmedInvolved = existing.status === 'confirmed' || absorbIds.some((id) => existingById.get(id)?.status === 'confirmed');
    if (confirmedInvolved && op.on_confirmed !== true) {
      return { ok: false, error: `需求点 ${pointId} 含已确认点，需显式覆盖才能合并` };
    }
    return validatePlanFields(op);
  }
  if (op.op === 'update') {
    if (existing.status === 'confirmed' && op.on_confirmed !== true) {
      return { ok: false, error: `需求点 ${pointId} 已确认，需显式覆盖才能修改` };
    }
    return validatePlanFields(op);
  }
  return { ok: false, error: `未知操作类型 ${op.op}` };
}

/** update/merge 共用的字段白名单与取值校验。 */
function validatePlanFields(op: any): PlanValidation {
  const fields = op.fields || {};
  const allowed = ['title', 'description', 'priority', 'category'];
  for (const key of Object.keys(fields)) {
    if (!allowed.includes(key)) return { ok: false, error: `不支持的字段 ${key}` };
  }
  if (fields.title !== undefined && !String(fields.title).trim()) return { ok: false, error: '标题不能为空' };
  if (fields.priority !== undefined && !PRIORITIES.has(String(fields.priority).toUpperCase())) {
    return { ok: false, error: `非法优先级 ${fields.priority}` };
  }
  return { ok: true };
}

/** merge 的引用随迁：测试点/场景步骤/缺陷关联重挂到主点，点上的评论迁到主点；
 *  场景与缺陷先删「同场景/同缺陷已挂主点」的重复挂载，避免合并后出现同场景重复步骤；
 *  被吸收点的深度分析记录随点删除，避免留下孤儿行。
 *  测试点先逐点打 merged_from 来源标记再随迁：否则用户会在一个从未提取过的主点名下
 *  看到成批 AI 测试点，无从解释来路（迁移 061）。 */
async function reassignMergedPointLinks(database: AsyncQueryable, requirementId: number, primaryId: number, absorbIds: number[], absorbedTitles: string[]): Promise<void> {
  await stampMergedTestPointSources(
    requirementId,
    absorbIds.map((absorbId, index) => ({ absorbId, title: absorbedTitles[index] || '' })),
    database,
  );
  await reassignMergedPointLinksRow(requirementId, primaryId, absorbIds, now(), database);
}

/** 计划快照与当前库值的比对口径与 diffFields 一致：标题去编号、描述压空白、优先级/分类直比。
 *  split 没有 fields（整点替换），只要快照里有该键就参与比对。 */
function driftedFieldNames(op: FixOp, current: ExistingPoint): string[] {
  const old = op.old || {};
  const fields = op.fields || {};
  const checked = (key: 'title' | 'description' | 'priority' | 'category') => old[key] !== undefined && (fields[key] !== undefined || op.op === 'split');
  const drift: string[] = [];
  if (checked('title') && normalizePointTitle(current.title) !== normalizePointTitle(old.title!)) drift.push('标题');
  if (checked('description') && flatText(current.description) !== flatText(old.description!)) drift.push('描述');
  if (checked('priority') && (current.priority || 'P2') !== old.priority) drift.push('优先级');
  if (checked('category') && (current.category || '') !== old.category) drift.push('分类');
  return drift;
}

export interface ApplyResult {
  updated: number;
  created: number;
  deleted: number;
  merged: number;
  /** merge 被吸收的需求点条数 */
  absorbed: number;
  /** split 应用后的操作条数 */
  splits: number;
  skipped: string[];
}

export interface ApplyFixPlanOptions {
  /** 测试注入点：默认使用全局连接 */
  database?: AsyncDatabase;
}

/** 事务应用计划：缺行自动跳过（update/delete 天然幂等），create 按归一化标题去重；
 *  update/merge 先比对计划构建时的旧值快照与当前库值，人工改动过的点跳过以防覆盖。 */
export async function applyFixPlan(requirementId: number, ops: any[], userName: string, options: ApplyFixPlanOptions = {}): Promise<ApplyResult> {
  const database = options.database || asyncDb;
  const rows = await listRequirementPointsFullAsync(requirementId, database) as any[];
  const existingById = new Map<number, ExistingPoint>(rows.map((row) => ({ ...row, status: row.status || 'open' })).map((row) => [Number(row.id), row as ExistingPoint]));

  const result: ApplyResult = { updated: 0, created: 0, deleted: 0, merged: 0, absorbed: 0, splits: 0, skipped: [] };
  const touched = new Set<number>();

  await database.tx(async (tx) => {
    for (const op of ops) {
      const verdict = validateFixPlanOp(op, existingById);
      if (!verdict.ok) {
        result.skipped.push(verdict.error || '操作被跳过');
        continue;
      }
      if (op.op === 'update') {
        const drift = driftedFieldNames(op, existingById.get(Number(op.point_id))!);
        if (drift.length) {
          result.skipped.push(`「${op.point_title || op.point_id}」的${drift.join('、')}在计划生成后已被人工修改，为防覆盖已跳过（可重新生成计划后应用）`);
          continue;
        }
        const fields = op.fields || {};
        const changed = await updateRequirementPointFields({
          id: Number(op.point_id),
          requirementId,
          title: fields.title?.trim() ?? null,
          description: fields.description ?? null,
          priority: fields.priority ? String(fields.priority).toUpperCase() : null,
          category: fields.category ?? null,
          updatedAt: now(),
        }, tx);
        if (changed > 0) {
          result.updated += 1;
          touched.add(Number(op.point_id));
        } else {
          result.skipped.push(`需求点 ${op.point_id} 不存在，已跳过`);
        }
        continue;
      }
      if (op.op === 'delete') {
        const refs = await countPointReferences(tx, Number(op.point_id));
        if (refs > 0) {
          result.skipped.push(`「${op.point_title || op.point_id}」仍被 ${refs} 条测试点/场景步骤/评论引用，为保住追溯链已跳过（可改用合并）`);
          continue;
        }
        const changed = await deleteRequirementPointRow(Number(op.point_id), requirementId, tx);
        if (changed > 0) {
          result.deleted += 1;
          await deleteRequirementPointAnalysis(requirementId, Number(op.point_id), tx);
        } else {
          result.skipped.push(`需求点 ${op.point_id} 不存在，已跳过（重复应用幂等）`);
        }
        continue;
      }
      if (op.op === 'merge') {
        const primary = existingById.get(Number(op.point_id))!;
        const drift = driftedFieldNames(op, primary);
        if (drift.length) {
          result.skipped.push(`「${op.point_title || op.point_id}」的${drift.join('、')}在计划生成后已被人工修改，为防覆盖已跳过（可重新生成计划后应用）`);
          continue;
        }
        const absorbIds = (op.absorb_ids || []).map(Number).filter((id: number) => existingById.has(id) && id !== primary.id);
        if (!absorbIds.length) {
          result.skipped.push(`「${op.point_title || op.point_id}」的并入目标不存在，已跳过（重复应用幂等）`);
          continue;
        }
        // 主点内容以 AI 归一化结果为准；被并入点里主点没覆盖的描述追加保底，避免合并丢内容
        const fields = op.fields || {};
        let description = String(fields.description ?? primary.description ?? '');
        for (const absorbId of absorbIds) {
          const extra = String(existingById.get(absorbId)?.description || '').trim();
          if (extra && !flatText(description).includes(flatText(extra))) description = `${description}\n${extra}`.trim();
        }
        await updateRequirementPointFields({
          id: primary.id,
          requirementId,
          title: fields.title ? String(fields.title).trim() : null,
          description: description || null,
          priority: fields.priority ? String(fields.priority).toUpperCase() : null,
          category: fields.category ?? null,
          updatedAt: now(),
        }, tx);
        await reassignMergedPointLinks(tx, requirementId, primary.id, absorbIds, absorbIds.map((id: number) => existingById.get(id)?.title || ''));
        await deleteRequirementPointsByIds(requirementId, absorbIds, tx);
        result.merged += 1;
        result.absorbed += absorbIds.length;
        touched.add(primary.id);
        continue;
      }
      if (op.op === 'split') {
        const drift = driftedFieldNames(op, existingById.get(Number(op.point_id))!);
        if (drift.length) {
          result.skipped.push(`「${op.point_title || op.point_id}」的${drift.join('、')}在计划生成后已被人工修改，为防覆盖已跳过（可重新生成计划后应用）`);
          continue;
        }
        const [first, ...rest] = (op.points || []) as StructuredPoint[];
        // 第一条回写原点：保住 id 与挂载的测试点/场景/评论引用，其余部分追加新建
        await updateRequirementPointFields({
          id: Number(op.point_id),
          requirementId,
          title: String(first.title).trim(),
          description: String(first.description || '').trim() ? String(first.description) : null,
          priority: PRIORITIES.has(String(first.priority || '').toUpperCase()) ? String(first.priority).toUpperCase() : 'P2',
          category: String(first.category || '').trim() ? String(first.category) : null,
          updatedAt: now(),
        }, tx);
        result.updated += 1;
        touched.add(Number(op.point_id));
        for (const part of rest) {
          const key = normalizePointTitle(String(part.title)).toLowerCase();
          if (rows.some((row) => normalizePointTitle(String(row.title)).toLowerCase() === key)) {
            result.skipped.push(`「${part.title}」已存在同名需求点，已跳过`);
            continue;
          }
          await insertRequirementPointWithNextSort({
            requirementId,
            title: String(part.title).trim().slice(0, 120),
            description: String(part.description || '').slice(0, 4000),
            priority: PRIORITIES.has(String(part.priority || '').toUpperCase()) ? String(part.priority).toUpperCase() : 'P2',
            category: String(part.category || '').slice(0, 60),
          }, tx);
          // 登记新点标题，同一批拆分结果之间也做同名去重
          rows.push({ title: String(part.title) });
          result.created += 1;
        }
        result.splits += 1;
        continue;
      }
      // create：归一化标题重复即跳过，重复应用同一份计划不会产生重复点
      const point = op.point;
      const key = normalizePointTitle(String(point.title)).toLowerCase();
      const duplicated = rows.some((row) => normalizePointTitle(String(row.title)).toLowerCase() === key);
      if (duplicated) {
        result.skipped.push(`「${point.title}」已存在同名需求点，已跳过`);
        continue;
      }
      await insertRequirementPointWithNextSort({
        requirementId,
        title: String(point.title).trim().slice(0, 120),
        description: String(point.description || '').slice(0, 4000),
        priority: PRIORITIES.has(String(point.priority || 'P2').toUpperCase()) ? String(point.priority).toUpperCase() : 'P2',
        category: String(point.category || '').slice(0, 60),
      }, tx);
      result.created += 1;
    }
  });

  // 一次应用改动多个点，批量置陈旧（单条 IN 语句），点数受路由 300 条守卫约束不会超 SQLite 参数上限
  await markRequirementPointsAnalysisStale(requirementId, [...touched]);
  logAudit(
    userName,
    'requirement_fix_plan_apply',
    `req:${requirementId}`,
    `应用纠偏计划：更新 ${result.updated}、合并 ${result.merged}（吸收 ${result.absorbed}）、新增 ${result.created}、删除 ${result.deleted}、拆分 ${result.splits}、跳过 ${result.skipped.length}`
  );
  return result;
}
