/** 报告 AI 增强：把聚合执行数据交给模型撰写各章叙事。数字由系统计算，模型只负责叙述。 */
import { createHash } from 'node:crypto';
import { jsonCompletion } from './client.js';
import { severityLabel, statusLabel } from '../modules/defects/index.js';
import type { ReportDocxData } from '../services/reportDocx.js';
import type { ReportAiInsight, ReportData } from '../services/reportGenerator.js';

const MAX_FAILED_CASES = 30;
const NOTE_LIMIT = 160;
const MAX_TOKENS = 1600;
const RICH_MAX_TOKENS = 3600;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 24;
export const REPORT_AI_TIMEOUT_MS = 90_000;

type CacheEntry = { at: number; value: ReportAiInsight };
const insightCache = new Map<string, CacheEntry>();

/** 同一份统计数据在 TTL 内只调用一次模型：导出/重新导出命中缓存，数据变化后指纹自然失效。 */
function cacheKey(kind: string, digest: unknown): string {
  return createHash('sha1').update(kind).update(JSON.stringify(digest)).digest('hex');
}
function readCache(key: string): ReportAiInsight | null {
  const hit = insightCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    insightCache.delete(key);
    return null;
  }
  // 命中后移到队尾，保证淘汰顺序是最近最少使用。
  insightCache.delete(key);
  insightCache.set(key, hit);
  return hit.value;
}
function writeCache(key: string, value: ReportAiInsight): void {
  insightCache.set(key, { at: Date.now(), value });
  while (insightCache.size > CACHE_MAX) {
    const oldest = insightCache.keys().next().value;
    if (oldest === undefined) break;
    insightCache.delete(oldest);
  }
}

type FailureGroup<T> = { round: string; records: T[] };

/** 失败记录按轮次分组：报告与 AI 事实包共用，保证每个有失败的轮次都进入统计与抽样。 */
function groupFailuresByRound<T>(records: T[], roundOf: (record: T) => { id: number | string; name: string }): FailureGroup<T>[] {
  const groups = new Map<string, FailureGroup<T>>();
  for (const record of records) {
    const { id, name } = roundOf(record);
    const key = String(id);
    const group = groups.get(key);
    if (group) group.records.push(record);
    else groups.set(key, { round: name || '未归属轮次', records: [record] });
  }
  return [...groups.values()];
}

/** 跨轮次分层抽样：逐轮交错取样，避免全局截断时模型只看到排序靠前的第一轮。 */
function sampleFailuresByRound<T>(groups: FailureGroup<T>[], limit: number): T[] {
  const sampled: T[] = [];
  for (let index = 0; sampled.length < limit; index++) {
    let added = false;
    for (const group of groups) {
      const record = group.records[index];
      if (!record) continue;
      sampled.push(record);
      added = true;
      if (sampled.length >= limit) break;
    }
    if (!added) break;
  }
  return sampled;
}

function buildStatsDigest(data: ReportData) {
  const failedAll = data.rounds.flatMap((r) => r.failedCases);
  const failedGroups = groupFailuresByRound(failedAll, (record) => ({ id: record.roundId, name: record.roundName }));
  const failedSample = failedAll.length <= MAX_FAILED_CASES ? failedAll : sampleFailuresByRound(failedGroups, MAX_FAILED_CASES);
  return {
    版本: { 名称: data.version.name, 编号: data.version.code, 负责人: data.version.owner },
    统计范围: data.round ? `仅轮次「${data.round.name}」` : `全部轮次（${data.rounds.length} 轮，版本验收口径）`,
    统计口径: data.acceptance
      ? '版本全部轮次，按（用例 × 被测端）取最新执行结果后按用例汇总；多端用例任一端未通过即不计通过；通过率与结论使用本口径'
      : '所选单轮批次，按执行记录统计，仅代表该轮范围，不代表版本验收结论',
    用例总数: data.totalCases,
    已执行用例数: data.testedCases,
    执行汇总: data.totals,
    轮次明细: data.rounds.map((r) => ({
      名称: r.name,
      说明: '轮次口径：仅该轮批次范围，后续轮次通常是回归/补测子集',
      状态: r.status,
      通过: r.passed,
      失败: r.failed,
      阻塞: r.blocked,
      跳过: r.skipped,
      已执行: r.executed,
      通过率: `${r.passRate}%`,
    })),
    按端统计: data.rounds.flatMap((r) =>
      r.byEndpoint.map((b) => ({ 轮次: r.name, 端: b.endpoint, 通过: b.passed, 失败: b.failed, 已执行: b.executed }))
    ),
    失败记录按轮次: failedGroups.map((group) => ({ 轮次: group.round, 数量: group.records.length })),
    失败用例: failedSample.map((f) => ({
      轮次: f.roundName,
      用例: f.title,
      端: f.endpointName,
      执行人: f.executor || null,
      备注: f.note ? f.note.slice(0, NOTE_LIMIT) : null,
      缺陷: f.defectNo || f.defectUrl || null,
    })),
    失败用例说明:
      failedAll.length > failedSample.length
        ? `共 ${failedAll.length} 条，按轮次分层抽样展示 ${failedSample.length} 条；各轮数量以「失败记录按轮次」为准`
        : undefined,
    未执行用例数: data.unexecuted.length,
    未执行示例: data.unexecuted.slice(0, 10).map((c) => ({ 优先级: c.priority, 用例: c.title, 模块: c.module_name })),
    场景覆盖: scenarioCoverageFact(data.coverage),
  };
}

function countLabels(rows: any[], label: (value: unknown) => string) {
  return rows.map((row) => ({ 类别: label(row.k), 数量: row.n }));
}

/** 场景覆盖事实：E2E 覆盖与步骤点覆盖分开给模型，禁止互相替代。 */
function scenarioCoverageFact(coverage: {
  total: number;
  point_covered: number;
  point_rate: number;
  e2e_covered: number;
  e2e_rate: number;
}) {
  if (!coverage.total) {
    return { 场景总数: 0, E2E覆盖: null, 步骤点覆盖: null, 说明: '暂无业务场景数据，覆盖率不可计算' };
  }
  return {
    场景总数: coverage.total,
    E2E覆盖: { 已覆盖: coverage.e2e_covered, 覆盖率: `${coverage.e2e_rate}%` },
    点级覆盖: { 已覆盖: coverage.point_covered, 覆盖率: `${coverage.point_rate}%`, 说明: 'E2E 不计入，只统一点级专项用例' },
    说明: 'E2E 覆盖 = 至少一条用例串起场景全链路；步骤点覆盖 = 场景关联的每个需求点都有用例，二者不可互相替代',
  };
}

/** Word 报告版的完整事实包：模块/优先级/类型、轮次时间、缺陷、失败与未执行明细都提供给模型。 */
function buildDocxDigest(data: ReportDocxData) {
  const acceptance = data.acceptance;
  const failedGroups = groupFailuresByRound(data.failedRecords, (record: any) => ({
    id: record.round_id,
    name: record.round_name,
  }));
  const failedSample =
    data.failedRecords.length <= MAX_FAILED_CASES ? data.failedRecords : sampleFailuresByRound(failedGroups, MAX_FAILED_CASES);
  return {
    项目: {
      名称: data.project?.name || null,
      版本: data.version.name,
      编号: data.version.code || null,
      负责人: data.version.owner || null,
      计划周期:
        data.version.plan_start || data.version.plan_end
          ? `${data.version.plan_start || '—'} 至 ${data.version.plan_end || '—'}`
          : null,
    },
    测试范围: {
      版本用例: data.totalCases,
      版本已执行用例: acceptance.executed,
      版本执行率: `${acceptance.executeRate}%`,
      被测端: data.endpoints.map((item: any) => item.name),
      分端验收: acceptance.byEndpoint.map((row) => ({
        端: row.endpoint,
        适用用例: row.cases,
        已执行用例: row.executed,
        通过: row.passed,
        未通过: Math.max(0, row.executed - row.passed),
        通过率: row.executed ? `${row.passRate}%` : null,
      })),
      需求文档: data.requirementCount,
      需求点: data.requirementPointCount,
      业务场景覆盖: scenarioCoverageFact(data.coverage),
    },
    用例资产: {
      一级模块: data.byModule.slice(0, 10),
      模块总数: data.byModule.length,
      优先级: data.byPriority,
      类型: data.byType,
    },
    验收口径: {
      说明:
        '版本全部轮次，每条用例在各适用端取最新一次有效执行结果后按用例汇总；多端用例任一端未通过即不计通过；通过率、质量评估与总体结论必须使用本口径',
      用例总数: acceptance.totalCases,
      已执行用例: acceptance.executed,
      未执行: acceptance.unexecuted,
      通过: acceptance.passed,
      失败: acceptance.failed,
      阻塞: acceptance.blocked,
      跳过: acceptance.skipped,
      部分端未执行: acceptance.partial,
      执行率: `${acceptance.executeRate}%`,
      通过率: `${acceptance.passRate}%`,
      当前失败用例总数: acceptance.failed,
      当前失败用例: acceptance.failedInstances.slice(0, MAX_FAILED_CASES).map((row) => ({
        用例: row.title,
        端: row.endpoint || '不分端',
        优先级: row.priority,
        最近执行轮次: row.roundName,
        缺陷: row.defectNo || null,
      })),
      当前失败用例说明:
        acceptance.failed > MAX_FAILED_CASES ? `共 ${acceptance.failed} 条，仅展示前 ${MAX_FAILED_CASES} 条` : undefined,
    },
    轮次明细: data.blocks.map((block) => ({
      名称: block.round.name,
      说明: '轮次口径：仅该轮批次范围，后续轮次通常是回归/补测子集，不得作为验收结论',
      状态: block.round.status === 'closed' ? '已关闭' : '进行中',
      执行时间: `${block.first_at || '—'} 至 ${block.last_at || '—'}`,
      执行人: block.executors,
      通过: block.stats.passed,
      失败: block.stats.failed,
      阻塞: block.stats.blocked,
      跳过: block.stats.skipped,
      已执行记录: block.stats.executed,
      去重用例: block.distinct_cases,
      通过率: `${block.stats.pass_rate}%`,
    })),
    过程累计: { 说明: '各轮执行记录累加，仅用于规模参考', ...data.overall },
    执行方式: { 自动化执行记录: data.automationCount, 参与执行人: data.executors },
    缺陷: {
      总数: data.defectTotal,
      按状态: countLabels(data.defectByStatus, (value) => statusLabel(value) || '未设置'),
      按严重度: countLabels(data.defectBySeverity, (value) => severityLabel(value) || '未设置'),
      未闭环: data.openDefectTotal,
      高严重未闭环: data.criticalOpenTotal,
      失败用例关联缺陷数: data.linkedDefectNos.length,
      未闭环示例: data.openDefects.slice(0, 10).map((row: any) => ({
        编号: row.defect_no,
        标题: row.title,
        严重度: row.severity ? severityLabel(row.severity) : row.severity,
        状态: row.status ? statusLabel(row.status) : row.status,
      })),
    },
    失败用例: {
      总数: data.failedRecords.length,
      按最新结论仍失败: acceptance.failed,
      说明: '总数为执行过程中的失败记录（按轮次 × 用例 × 端去重），含后续轮次已回归通过的记录；明细为按轮次分层抽样，各轮数量以「失败记录按轮次」为准，完整清单见附录 C',
      失败记录按轮次: failedGroups.map((group) => ({ 轮次: group.round, 数量: group.records.length })),
      明细: failedSample.map((row: any) => ({
        轮次: row.round_name,
        用例: row.title,
        端: row.endpoint_name || '不分端',
        优先级: row.priority,
        模块: row.module_name,
        备注: row.note ? String(row.note).slice(0, NOTE_LIMIT) : null,
        缺陷: row.defect_no || null,
      })),
    },
    未执行用例: {
      数量: data.unexecuted.length,
      示例: data.unexecuted.slice(0, 10).map((row: any) => ({
        用例: row.title,
        优先级: row.priority,
        模块: row.module_name,
      })),
    },
  };
}

/** 调用模型生成 Markdown 报告叙事（摘要/评估/建议）；返回字段均可为空，渲染层逐字段回退。 */
export async function analyzeReportData(data: ReportData, opts?: { signal?: AbortSignal }): Promise<ReportAiInsight> {
  const digest = buildStatsDigest(data);
  const key = cacheKey('markdown', digest);
  const cached = readCache(key);
  if (cached) return cached;
  const prompt = `以下是某版本测试执行的聚合数据（JSON，所有数字均为系统统计事实）：
${JSON.stringify(digest, null, 1)}

请基于以上数据为测试报告撰写三部分内容。严格要求：
- 只使用数据中出现的事实与数字，不得编造、不得自行推算新数字；数字引用必须与数据一致
- 若场景覆盖的 E2E覆盖或步骤点覆盖为 null，表示项目尚未梳理业务场景，必须写作“暂无业务场景数据，覆盖率不可计算”，不得写成 0%
- E2E 覆盖与步骤点覆盖是两个独立指标：不得把步骤点覆盖写成 E2E 覆盖，也不得用点级用例证明场景端到端已覆盖
- 若统计口径为「版本验收口径」，通过率、执行率、遗留失败必须引用「执行汇总」的数字，禁止用单轮轮次数据代替；轮次明细只能用于描述执行过程
- 「失败记录按轮次」给出各轮真实失败记录数；「失败用例」明细为按轮次分层抽样，只能用于举例，禁止仅凭抽样明细推断某一轮没有失败或失败集中在某一轮
- 中文撰写，专业、克制、面向测试准出评审；禁止使用 emoji
1. summary：一句话摘要（不超过 70 字），概括统计范围、通过率、执行率、遗留失败与场景覆盖。
2. assessment：综合评估段落（150-280 字），解读质量态势：通过率水平、失败集中点（可引用具体用例、模块或端）、阻塞与未执行风险、场景覆盖缺口；有明显亮点也请指出。
3. conclusions：3-6 条结论与建议，每条 20-60 字、以动词开头、可执行，并引用数据支撑。

只输出 JSON 对象本身：
{"summary": "...", "assessment": "...", "conclusions": ["..."]}`;

  const parsed = await jsonCompletion(prompt, {
    system: '你是资深测试负责人，为测试报告撰写分析结论。只输出合法的 JSON，不要输出任何其他内容。禁止使用 emoji。',
    max_tokens: MAX_TOKENS,
    timeoutMs: REPORT_AI_TIMEOUT_MS,
    signal: opts?.signal,
  });
  const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  const assessment = typeof parsed.assessment === 'string' ? parsed.assessment.trim() : '';
  const conclusions = Array.isArray(parsed.conclusions)
    ? parsed.conclusions.filter((item): item is string => typeof item === 'string' && !!item.trim()).map((item) => item.trim())
    : [];
  if (!summary && !assessment && !conclusions.length) {
    throw new Error('AI 返回的分析内容为空');
  }
  const insight: ReportAiInsight = { summary, assessment, conclusions };
  writeCache(key, insight);
  return insight;
}

/** Word 报告专用：按完整事实包生成全章节叙事，缺失字段由渲染层逐段回退模板。 */
export async function analyzeDocxReportData(data: ReportDocxData, opts?: { signal?: AbortSignal }): Promise<ReportAiInsight> {
  const digest = buildDocxDigest(data);
  const key = cacheKey('docx', digest);
  const cached = readCache(key);
  if (cached) return cached;
  const prompt = `以下是某版本测试报告的全部统计数据（JSON，所有数字均由系统计算，是唯一事实来源）：
${JSON.stringify(digest, null, 1)}

数据时点：${data.generatedAt}（仅用于报告落款说明，不属于统计口径）

请为这份正式验收报告撰写各章节叙事。严格要求：
- 只使用给定事实与数字，不得编造或自行推算；引用数字必须与数据一致；无数据的部分明确写“暂无数据”或“尚未执行”
- 若业务场景覆盖中 E2E覆盖或步骤点覆盖为 null，表示项目尚未梳理业务场景，必须写“暂无业务场景数据，覆盖率不可计算”，不得写成 0%
- E2E 覆盖与步骤点覆盖必须分别引用：E2E 覆盖指有整链用例，步骤点覆盖指关联需求点都有用例，不得互相替代
- 通过率、执行率、质量评估与总体结论只能引用「验收口径」的数字；「轮次明细」只是过程数据（后续轮次通常只回归上一轮未通过用例），禁止用单轮数据下验收结论，禁止出现「最近一轮通过率」式的验收表述
- 「失败记录按轮次」给出各轮真实失败记录数；「失败用例」明细为按轮次分层抽样，只能用于举例，禁止仅凭抽样明细推断某一轮没有失败或失败集中在某一轮
- 中文、正式、客观，面向版本发布评审；不要使用 emoji、Markdown、表格或第一人称
- 每段完整成句，结合数据给出判断与依据，避免“一是/二是”式空洞套话
- endpoints 的键必须是数据中出现的被测端名称，值为该端 40-90 字的结果解读
- 只输出 JSON 对象本身，不要输出任何解释

返回结构：
{
  "summary": "执行摘要，180-260 字，3-4 句，覆盖范围、结果、缺陷、结论",
  "scope": "测试范围解读，80-160 字，解释范围口径、端分布与覆盖情况",
  "method": "测试方法与工具，80-160 字，说明执行方式、证据留存与统计口径",
  "asset": "用例资产分析，80-160 字，解读模块集中度、优先级结构与门禁含义",
  "result": "执行结果分析，100-180 字，解读轮次、通过率、失败/阻塞/跳过与未执行",
  "endpoints": {"端名": "该端结果解读，40-90 字，仅使用该端数据"},
  "defects": "缺陷分析，100-180 字，解读总量、闭环、严重度、失败用例关联情况",
  "risks": "遗留问题与风险，100-180 字，解读未闭环缺陷、未执行用例与覆盖缺口",
  "assessment": "质量评估，150-240 字，对照准出条件逐项判断",
  "conclusion": "总体结论，100-160 字，明确是否具备发布条件及理由",
  "conclusions": ["3-6 条后续建议，每条 20-60 字，动词开头、可执行、带数据依据"]
}`;

  const parsed = await jsonCompletion(prompt, {
    system: '你是资深测试负责人，为版本验收报告撰写正式叙事。只输出合法 JSON，不编造数字，不使用 emoji。',
    max_tokens: RICH_MAX_TOKENS,
    timeoutMs: REPORT_AI_TIMEOUT_MS,
    signal: opts?.signal,
  });
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const endpoints: Record<string, string> = {};
  const rawEndpoints = parsed.endpoints;
  if (rawEndpoints && typeof rawEndpoints === 'object' && !Array.isArray(rawEndpoints)) {
    for (const [name, value] of Object.entries(rawEndpoints as Record<string, unknown>)) {
      const content = text(value);
      if (name.trim() && content) endpoints[name.trim()] = content;
    }
  }
  const conclusions = Array.isArray(parsed.conclusions)
    ? parsed.conclusions.filter((item): item is string => typeof item === 'string' && !!item.trim()).map((item) => item.trim())
    : [];
  const insight: ReportAiInsight = {
    summary: text(parsed.summary),
    scope: text(parsed.scope),
    method: text(parsed.method),
    asset: text(parsed.asset),
    result: text(parsed.result),
    endpoints,
    defects: text(parsed.defects),
    risks: text(parsed.risks),
    assessment: text(parsed.assessment),
    conclusion: text(parsed.conclusion),
    conclusions,
  };
  const hasContent = [
    insight.summary,
    insight.scope,
    insight.method,
    insight.asset,
    insight.result,
    insight.defects,
    insight.risks,
    insight.assessment,
    insight.conclusion,
    ...Object.values(insight.endpoints || {}),
    ...conclusions,
  ].some(Boolean);
  if (!hasContent) throw new Error('AI 返回的报告叙事为空');
  writeCache(key, insight);
  return insight;
}
