import {
  aborts,
  findByRequestKey,
  finishRow,
  getExtractionTask,
  isUniqueConstraintError,
  launchExtractionTask,
  notifyTaskFinished,
  rowOf,
  safeParse,
} from './extractionTaskRuntime.js';
export { getExtractionTask } from './extractionTaskRuntime.js';
export {
  createScenarioE2eBatchTask,
  createScenarioExtractionTask,
  getLatestScenarioE2eBatchTask,
  getLatestScenarioExtractionTask,
  getScenarioE2eBatchTask,
  getScenarioExtractionTask,
  scenarioE2eBatchTaskView,
  scenarioExtractionTaskView,
} from './extractionScenarioTasks.js';

/**
 * AI 后台任务统一承载：任务落库（迁移 056）+ 异步执行 + 取消 + 完成写站内通知。
 * 大范围提取不再受前端 HTTP 超时约束；结果保留在任务行上，工作台载入后标记 consumed。
 * 迁移 057 起同表承载需求导入的 AI 结构化任务（kind='import_structure'，preview_json 保存导入预览）。
 * 迁移 094 起同表承载用例生成任务（kind='case_generation'：总量随测试点扩容，progress_json 记录批次进度）。
 * kind='scenario_extraction' 承载业务场景提取（分块进度 + 截断失败上报）；所有任务统一经 launchExtractionTask 启动。
 */
import { now } from '../../../db.js';
import * as extractionRepo from '../repositories/extractionTasks.js';
import { AiError, getAiConfig } from '../../../ai/client.js';
import {
  CASE_GENERATION_PROMPT_VERSION, extractTestPointsForPoints, generateCasesWithReport, toClientTestPoints,
  type CaseGenerationCheckpoint, type GenerateCasesOptions, type GeneratedCase, type ScopedRequirementPoint, type TestPoint,
} from '../../../ai/caseDesign.js';
import { resolveActiveTemplate, templateFingerprint } from '../../cases/public.js';
import { buildDocSummaryContext } from '../../../ai/docSummary.js';
import { extractTestPointsFromProto, type ProtoSectionGroup } from '../../../ai/protoVision.js';
import { draftRequirementFromBoards, type ProtoBoardInput, type ProtoDocDraft } from '../../../ai/protoDoc.js';
import { caseBatchKey, type CaseBatchCheckpointEntry } from './caseGenerationCheckpoint.js';
import { structureRequirementDoc } from '../../requirements/public.js';

export type ExtractionTaskStatus = extractionRepo.ExtractionTaskStatus;
export type ExtractionTaskKind = extractionRepo.ExtractionTaskKind;
export type ExtractionTaskRow = extractionRepo.ExtractionTaskRow;

/** 进行中任务的 AbortController：仅存内存，进程重启后靠 read 的过期兜底标记失败 */
/**
 * 任务行的客户端视图：任务轮询、历史恢复与草稿恢复共用同一形状。
 * scope_json 按 kind 存不同结构（需求点任务存数组；原型草稿任务存画板与原型清单）；
 * 解析失败一律降级为 null/空数组，不能因为一行坏 JSON 让任务查询 500。
 */
export function extractionTaskView(row: ExtractionTaskRow) {
  const scope = safeParse(row.scope_json);
  const scopePointIds = Array.isArray(scope)
    ? scope.map((point: any) => Number(point?.id)).filter((id: number) => Number.isFinite(id))
    : [];
  const failures = safeParse(row.failures_json);
  const progress = safeParse(row.progress_json);
  return {
    id: row.id,
    requirement_id: row.requirement_id,
    kind: row.kind || 'points',
    status: row.status,
    error: row.error,
    failures: Array.isArray(failures) ? failures : [],
    points: row.status === 'succeeded' ? safeParse(row.result_json) : null,
    preview: safeParse(row.preview_json),
    /** 需求点提取进度（已完成/总数）；其他任务类型也复用该字段，形状由各自前端按 kind 解读 */
    progress: progress && typeof progress === 'object' ? progress : null,
    scope_point_ids: scopePointIds,
    // 原型草稿任务回传画板与原型：弹窗恢复未消费草稿时据此定位来源与默认落库文档
    scope: row.kind === 'proto_doc' ? scope : undefined,
    consumed: Boolean(row.consumed_at),
    created_at: row.created_at,
    finished_at: row.finished_at,
  };
}

/** 创建任务行并立即启动异步执行；调用方先把 scope 解析好（含归属用的需求点全文） */
export async function createExtractionTask(projectId: number, requirementId: number, userId: number | null, scope: ScopedRequirementPoint[]): Promise<ExtractionTaskRow> {
  const created = now();
  const id = await extractionRepo.insertExtractionTask({
    projectId,
    requirementId,
    createdByUserId: userId,
    scopeJson: JSON.stringify(scope.map((p) => ({ id: p.id, title: p.title }))),
    progressJson: JSON.stringify({ done: 0, total: scope.length }),
    createdAt: created,
    updatedAt: created,
  });
  const row = (await rowOf(id))!;
  launchExtractionTask(row, async (ctrl) => {
    const { points, failures } = await extractTestPointsForPoints(projectId, scope, {
      signal: ctrl.signal,
      // 后台提取与同步接口同口径：文档理解摘要提供术语与业务规则，批量与单点都吃同一份上下文
      docContext: await buildDocSummaryContext(requirementId),
      onProgress: (done, total) => {
        void extractionRepo.updateExtractionTaskProgress(id, JSON.stringify({ done, total }), now());
      },
    });
    if (await finishRow(id, 'succeeded', { resultJson: JSON.stringify(toClientTestPoints(points, scope)), failuresJson: failures.length ? JSON.stringify(failures) : null })) {
      await notifyTaskFinished(row, true, `${points.length} 个测试点，请打开测试点工作台核对保存${failures.length ? `（${failures.length} 个需求点未完整覆盖，可重新提取补齐）` : ''}`);
    }
  });
  return row;
}

/** 该需求文档最新一次「测试点/原型提取」任务（工作台打开时恢复状态/载入未消费结果）。
 *  必须限定 kind 与创建者：用例生成任务也落在同一张表，不能混入提取链路。 */
export async function getLatestExtractionTask(requirementId: number, userId: number | null): Promise<ExtractionTaskRow | null> {
  if (!userId) return null;
  const row = await extractionRepo.findLatestExtractionTask(requirementId, userId);
  if (!row) return null;
  return await getExtractionTask(row.id);
}

/** 取消运行中的任务：立即置 canceled 并中止在途请求；非 running 返回 false */
export async function cancelExtractionTask(id: number): Promise<boolean> {
  const row = await rowOf(id);
  if (!row || row.status !== 'running') return false;
  if (!await finishRow(id, 'canceled', { error: '用户取消' })) return false;
  // 取消的任务不会自动续跑，批次断点没有保留价值
  await clearCaseBatchCheckpoint(id);
  aborts.get(id)?.abort();
  return true;
}

/** 工作台载入结果后调用：避免下次打开重复合并 */
export async function consumeExtractionTask(id: number): Promise<void> {
  const at = now();
  await extractionRepo.markExtractionTaskConsumed(id, at);
  // 结果已被工作台载入：批次断点完成使命，及时回收避免大任务长期占用磁盘
  await clearCaseBatchCheckpoint(id);
}

/** 任务归属校验：创建者本人或管理员可取消 */
export function canManageExtractionTask(row: ExtractionTaskRow, userId: number | null, isAdmin: boolean): boolean {
  return isAdmin || (row.created_by_user_id !== null && row.created_by_user_id === userId);
}

/* ---------- 需求导入的 AI 结构化任务（kind='import_structure'，requirement_id=0） ---------- */

export interface ImportStructurePreview {
  name: string;
  source_file?: string;
  raw_content: string;
  /** 规则解析结果：结构化失败时兜底恢复用 */
  points: unknown[];
}

/** 创建导入结构化后台任务并启动执行；完成写 'import_structure' 类型通知（requirement_id 置空，深链走独立分支） */
export async function createImportStructureTask(projectId: number, userId: number | null, preview: ImportStructurePreview): Promise<ExtractionTaskRow> {
  const created = now();
  const id = await extractionRepo.insertExtractionTask({
    projectId,
    requirementId: 0,
    createdByUserId: userId,
    kind: 'import_structure',
    previewJson: JSON.stringify({ name: preview.name, source_file: preview.source_file || '', raw_content: preview.raw_content, points: preview.points }),
    createdAt: created,
    updatedAt: created,
  });
  const row = (await rowOf(id))!;
  launchExtractionTask(row, async (ctrl) => {
    const result = await structureRequirementDoc(preview.raw_content, { signal: ctrl.signal });
    if (await finishRow(id, 'succeeded', { resultJson: JSON.stringify(result.points), failuresJson: result.warnings.length ? JSON.stringify(result.warnings) : null })) {
      await notifyTaskFinished(row, true, `${result.points.length} 个需求点（${result.shard_count} 片${result.warnings.length ? `，${result.warnings.length} 片失败已保留规则解析` : ''}）`);
    }
  });
  return row;
}

/** 当前用户最近一次导入结构化任务（导入弹窗恢复进度/结果用） */
export async function getLatestImportStructureTask(userId: number): Promise<ExtractionTaskRow | null> {
  const row = await extractionRepo.findLatestImportStructureTask(userId);
  if (!row) return null;
  return await getExtractionTask(row.id);
}

/* ---------- 原型撰写需求草稿任务（kind='proto_doc'，requirement_id=0，scope 存画板清单与建议名） ---------- */

/** 创建「从原型画板生成需求草稿」任务并启动执行；结果为章节草稿，人工预览确认后走人工通道落库 */
export async function createProtoDocTask(
  projectId: number,
  userId: number | null,
  input: { name: string; prototypeId: number | null; prototypeName: string; boards: ProtoBoardInput[]; endpoint: { id: number; name: string } }
): Promise<ExtractionTaskRow> {
  const scope = {
    name: input.name,
    prototype_id: input.prototypeId,
    prototype_name: input.prototypeName,
    endpoint_id: input.endpoint.id,
    endpoint_name: input.endpoint.name,
    board_ids: input.boards.map((b) => b.id),
    board_names: input.boards.map((b) => b.name),
  };
  const created = now();
  const id = await extractionRepo.insertExtractionTask({
    projectId,
    requirementId: 0,
    createdByUserId: userId,
    kind: 'proto_doc',
    scopeJson: JSON.stringify(scope),
    createdAt: created,
    updatedAt: created,
  });
  const row = (await rowOf(id))!;
  launchExtractionTask(row, async (ctrl) => {
    const draft: ProtoDocDraft = await draftRequirementFromBoards(projectId, input.boards, { signal: ctrl.signal, endpoint: input.endpoint });
    const result = { ...draft, title: draft.title || input.name };
    if (await finishRow(id, 'succeeded', { resultJson: JSON.stringify(result), failuresJson: draft.failures.length ? JSON.stringify(draft.failures) : null })) {
      await notifyTaskFinished(row, true, `从 ${input.boards.length} 个画板生成 ${draft.sections.length} 个章节草稿，请到原型库确认落库${draft.failures.length ? `（${draft.failures.length} 批失败已跳过）` : ''}`);
    }
  });
  return row;
}

/** 当前用户在某项目最近一次原型草稿任务（弹窗恢复进度/结果用）。
 *  必须按项目过滤：跨项目的任务既不该恢复，也不该遮蔽本项目更早的未消费结果。 */
export async function getLatestProtoDocTask(userId: number, projectId: number): Promise<ExtractionTaskRow | null> {
  const row = await extractionRepo.findLatestProtoDocTask(userId, projectId);
  if (!row) return null;
  return await getExtractionTask(row.id);
}

/* ---------- 原型画板提取任务（kind='proto_points'，scope_json 存分组画板 id 供归属校验） ---------- */

export interface ProtoTaskScopeGroup {
  section_id: string | null;
  section_title: string;
  board_ids: number[];
}

/** 创建原型画板测试点提取任务并启动执行（视觉模型逐组调用，完成写站内通知） */
export async function createProtoExtractionTask(
  projectId: number,
  requirementId: number,
  userId: number | null,
  groups: ProtoSectionGroup[],
  endpoint: { id: number; name: string }
): Promise<ExtractionTaskRow> {
  const scope: ProtoTaskScopeGroup[] = groups.map((g) => ({ section_id: g.section_id, section_title: g.section_title, board_ids: g.boards.map((b) => b.id) }));
  const created = now();
  const id = await extractionRepo.insertExtractionTask({
    projectId,
    requirementId,
    createdByUserId: userId,
    kind: 'proto_points',
    scopeJson: JSON.stringify({ endpoint_id: endpoint.id, endpoint_name: endpoint.name, groups: scope }),
    createdAt: created,
    updatedAt: created,
  });
  const row = (await rowOf(id))!;
  launchExtractionTask(row, async (ctrl) => {
    const { points, warnings, failures } = await extractTestPointsFromProto(projectId, groups, { signal: ctrl.signal, endpoint });
    if (await finishRow(id, 'succeeded', { resultJson: JSON.stringify(points), failuresJson: JSON.stringify([...failures, ...warnings]) })) {
      await notifyTaskFinished(row, true, `从 ${groups.length} 个绑定组提取 ${points.length} 个测试点，请打开测试点工作台核对保存${warnings.length ? `（${warnings.length} 条原文-画板差异待确认）` : ''}`);
    }
  });
  return row;
}

/* ---------- 用例生成后台任务（kind='case_generation'：总量随测试点扩容，长任务不受前端超时约束） ---------- */

export type CaseGenerationOrigin = 'ai_panel' | 'point_workbench' | 'requirements_batch';

export interface CaseGenerationScope {
  origin: CaseGenerationOrigin;
  requirement_id: number | null;
  /** 本次覆盖的需求文档 id；跨文档批量时 >1 */
  requirement_ids?: number[];
  /** 与 points 一一对应的需求点归属；null = 未归属（仅用于按文档注入上下文） */
  pointRequirementIds?: Array<number | null>;
  points: TestPoint[];
  options: Pick<GenerateCasesOptions, 'count' | 'style' | 'pointIds' | 'context' | 'docContext' | 'template'>;
}

/** 解析任务行里的生成范围：坏 JSON/缺 points 返回 null，调用方按「结果不可用」处理，不能拖垮列表。 */
export function caseGenerationScopeOf(row: ExtractionTaskRow): CaseGenerationScope | null {
  const parsed = safeParse(row.scope_json) as CaseGenerationScope | null;
  if (!parsed || !Array.isArray(parsed.points)) return null;
  if (!parsed.options || typeof parsed.options !== 'object') parsed.options = {} as CaseGenerationScope['options'];
  return parsed;
}

/** 文档理解上下文：只为实际涉及的文档构建，缺失/未完成的文档返回空串（生成侧会跳过该段）。 */
async function buildDocContextMap(requirementIds: number[]): Promise<Map<number, string | null>> {
  const contexts = new Map<number, string | null>();
  for (const id of requirementIds) {
    if (!Number.isInteger(id) || id <= 0 || contexts.has(id)) continue;
    try {
      contexts.set(id, (await buildDocSummaryContext(id)) || null);
    } catch {
      contexts.set(id, null);
    }
  }
  return contexts;
}

interface CaseBatchCheckpointRow {
  mode: string;
  doc_key: number | null;
  point_indexes: string;
  target: number;
  cases_json: string | null;
}

/** 从任务断点表读取已成功批次；坏行只跳过并留日志，不能让一条脏数据拖垮整次恢复。 */
async function loadCaseBatchCheckpoint(taskId: number): Promise<CaseBatchCheckpointEntry<GeneratedCase>[]> {
  let rows: CaseBatchCheckpointRow[] = [];
  try {
    rows = await extractionRepo.listSucceededExtractionTaskBatches(taskId);
  } catch (error) {
    // 迁移未执行/表损坏时退化为无断点，生成仍可正常进行
    console.error(`[ai] 用例生成断点读取失败（任务 ${taskId}）：`, error);
    return [];
  }
  const entries: CaseBatchCheckpointEntry<GeneratedCase>[] = [];
  for (const row of rows) {
    const pointIndexes = safeParse(row.point_indexes);
    const cases = safeParse(row.cases_json);
    if (!Array.isArray(pointIndexes) || !pointIndexes.every((index) => Number.isInteger(index))) {
      console.warn(`[ai] 用例生成断点行 ${taskId} 的点下标非法，已跳过`);
      continue;
    }
    if (!Array.isArray(cases)) {
      console.warn(`[ai] 用例生成断点行 ${taskId} 的用例数据非法，已跳过`);
      continue;
    }
    // cases 元素形状也校验：脏行（如 '[{}]'）混入会把垃圾数据当已生成用例合入结果，并虚增覆盖计数
    if (!cases.every((item) => item && typeof item === 'object' && !Array.isArray(item) && typeof (item as { title?: unknown }).title === 'string' && (item as { title: string }).title.trim())) {
      console.warn(`[ai] 用例生成断点行 ${taskId} 的用例元素形状非法，整行已跳过`);
      continue;
    }
    entries.push({
      mode: row.mode === 'refill' ? 'refill' : 'main',
      docKey: row.doc_key == null ? null : Number(row.doc_key),
      pointIndexes: pointIndexes.map(Number),
      target: Math.max(0, Number(row.target) || 0),
      cases: cases as GeneratedCase[],
    });
  }
  return entries;
}

/** 成功批次立即落库：进程重启/服务升级后，已完成的部分不再重新计费。 */
async function saveCaseBatchCheckpoint(taskId: number, entry: CaseBatchCheckpointEntry<GeneratedCase>): Promise<void> {
  const at = now();
  await extractionRepo.upsertExtractionTaskBatch({
    taskId,
    batchKey: caseBatchKey(entry),
    mode: entry.mode,
    docKey: entry.docKey,
    pointIndexes: JSON.stringify(entry.pointIndexes),
    target: entry.target,
    casesJson: JSON.stringify(entry.cases),
    createdAt: at,
    updatedAt: at,
  });
}

export async function createCaseGenerationCheckpoint(taskId: number): Promise<CaseGenerationCheckpoint> {
  const entries = await loadCaseBatchCheckpoint(taskId);
  return {
    entries,
    save: async (entry) => {
      await saveCaseBatchCheckpoint(taskId, entry);
      entries.push(entry);
    },
  };
}

async function clearCaseBatchCheckpoint(taskId: number): Promise<void> {
  await extractionRepo.deleteExtractionTaskBatches(taskId);
}

/** 重启恢复时清掉旧提示词/模型产出的断点，避免同一任务混用两套生成约束。 */
async function resetCaseGenerationCheckpoint(taskId: number, model: string, promptVersion: string): Promise<void> {
  await clearCaseBatchCheckpoint(taskId);
  await extractionRepo.resetExtractionTaskGeneration(taskId, model, promptVersion, now());
}

/** 创建用例生成任务并立即执行；进度写 progress_json，完成后结果落 result_json（未消费前可反复读取）。
 *  requestKey 由调用方按「用户 + 项目 + 客户端 UUID」生成，同键重复提交直接返回已存在的任务，避免双击/重试扣两次模型成本。 */
export async function createCaseGenerationTask(
  projectId: number,
  userId: number | null,
  scope: CaseGenerationScope,
  requestKey?: string | null
): Promise<ExtractionTaskRow> {
  if (!scope.points.length) throw new AiError('没有可生成的测试点');
  const scopedRequestKey = requestKey ? `${projectId}:${userId ?? 0}:${requestKey}` : null;
  if (scopedRequestKey) {
    const existing = await findByRequestKey(scopedRequestKey, 'case_generation', projectId, userId);
    if (existing) return existing;
  }

  // 模板冻结：create 时解析一次并写进 scope.options（断点复用批次与续跑批次模板一致）；
  // 模板指纹拼进 prompt_version——模板变更后重启恢复对比不相等，自动清断点重跑。
  const template = resolveActiveTemplate((scope.options as { template_id?: string }).template_id);
  if (template) {
    scope.options.template = { system_template: template.system_template, design_methods: template.design_methods };
  }
  const templateSuffix = template ? `.tpl.${templateFingerprint(template)}` : '';
  const created = now();
  const model = getAiConfig().model;
  let id: number;
  try {
    id = await extractionRepo.insertExtractionTask({
      projectId,
      requirementId: scope.requirement_id || 0,
      createdByUserId: userId,
      kind: 'case_generation',
      scopeJson: JSON.stringify(scope),
      progressJson: JSON.stringify({ done: 0, total: 0, cases: 0 }),
      requestKey: scopedRequestKey,
      origin: scope.origin,
      model,
      promptVersion: CASE_GENERATION_PROMPT_VERSION + templateSuffix,
      createdAt: created,
      updatedAt: created,
    });
  } catch (error) {
    // 并发同键请求：另一个请求已先插入，回查并返回它的任务，保持幂等语义
    if (scopedRequestKey && isUniqueConstraintError(error)) {
      const concurrent = await findByRequestKey(scopedRequestKey, 'case_generation', projectId, userId);
      if (concurrent) return concurrent;
    }
    throw error;
  }
  const row = (await rowOf(id))!;
  await launchCaseGenerationTask(row, scope);
  return row;
}

/** 启动/恢复同一条用例生成任务：创建与重启恢复共用，避免两套执行逻辑漂移。 */
async function launchCaseGenerationTask(row: ExtractionTaskRow, scope: CaseGenerationScope): Promise<void> {
  const taskId = row.id;
  const requirementIds = scope.requirement_ids?.length
    ? [...scope.requirement_ids]
    : [...new Set((scope.pointRequirementIds || []).map(Number).filter((value) => Number.isInteger(value) && value > 0))];
  if (!requirementIds.length && scope.requirement_id) requirementIds.push(scope.requirement_id);
  // 单文档任务里未归属的测试点也属于该文档：显式文档范围下补齐上下文，避免整批退化成无文档理解
  const pointRequirementIds = scope.pointRequirementIds?.length === scope.points.length
    ? scope.pointRequirementIds
    : requirementIds.length === 1
      ? scope.points.map(() => requirementIds[0])
      : undefined;
  const checkpoint = await createCaseGenerationCheckpoint(taskId);

  launchExtractionTask(row, async (ctrl) => {
    const result = await generateCasesWithReport(row.project_id, scope.points, {
      ...scope.options,
      pointRequirementIds,
      docContextById: await buildDocContextMap(requirementIds),
      checkpoint,
      signal: ctrl.signal,
      onProgress: (progress) => {
        void extractionRepo.updateExtractionTaskProgress(taskId, JSON.stringify(progress), now());
      },
    });
    // 每条用例带上生成任务 id：跨任务补生成后混合导入时，溯源按用例归属，而不是整批共用最后一次任务
    const cases = result.cases.map((item) => ({ ...item, generation_task_id: taskId }));
    if (await finishRow(taskId, 'succeeded', {
      resultJson: JSON.stringify(cases),
      failuresJson: result.failures.length ? JSON.stringify(result.failures) : null,
    })) {
      await notifyTaskFinished(row, true, `${result.cases.length} 条用例${result.failures.length ? `（${result.failures.length} 批失败已跳过）` : ''}`);
    }
  });
}

/**
 * 服务重启后恢复仍在 running 的用例生成任务：已成功批次从断点表复用，只补未完成部分。
 * 仅恢复 case_generation；其他任务类型的恢复策略保持原有「心跳超时置失败」，不混在本函数里。
 */
export async function resumeRunningCaseGenerationTasks(): Promise<number> {
  const rows = await extractionRepo.listRunningCaseGenerationTasks();
  let resumed = 0;
  for (const row of rows) {
    if (aborts.has(row.id)) continue;
    const scope = caseGenerationScopeOf(row);
    if (!scope || !scope.points.length) {
      if (await finishRow(row.id, 'failed', { error: '任务数据缺失，无法恢复，请重新发起生成' })) {
        await notifyTaskFinished(row, false, '任务数据缺失，无法恢复');
      }
      continue;
    }
    const model = getAiConfig().model;
    // 期望版本按任务 scope 里冻结的模板重算（create 时写入的就是这个值）：
    // 若与裸常量对比，带模板的任务每次重启都会被误判「版本变化」而清断点整批重跑。
    const scopeTemplate = caseGenerationScopeOf(row)?.options.template ?? null;
    const expectedVersion = CASE_GENERATION_PROMPT_VERSION + (scopeTemplate ? `.tpl.${templateFingerprint({ system_template: scopeTemplate.system_template, design_methods: scopeTemplate.design_methods, id: '', name: '', updated_at: '' })}` : '');
    if (row.model !== model || row.prompt_version !== expectedVersion) {
      console.log(`[ai] 用例生成任务 #${row.id} 的模型/提示词版本已变化，清空断点后重跑`);
      await resetCaseGenerationCheckpoint(row.id, model, expectedVersion);
    }
    // 恢复前重置进度并刷新心跳：进度从当前这次恢复重新计数，同时避免被 stale 兜底判成失败
    await extractionRepo.updateExtractionTaskProgress(row.id, JSON.stringify({ done: 0, total: 0, cases: 0 }), now());
    await launchCaseGenerationTask(row, scope);
    resumed += 1;
  }
  return resumed;
}

/** 按 id 读取用例生成任务；非本类型返回 null，避免跨类型读到其他任务结果。 */
export async function getCaseGenerationTask(id: number): Promise<ExtractionTaskRow | null> {
  const row = await getExtractionTask(id);
  return row && row.kind === 'case_generation' ? row : null;
}

/** 当前用户在某项目/需求下可恢复的用例生成任务：运行中优先，其次最近一次未消费的成功结果。
 *  失败/已取消/已消费的任务不返回，避免遮蔽更早的可用结果；origin 用于隔离工作台与需求管理批量入口。 */
export async function getLatestCaseGenerationTask(
  projectId: number,
  userId: number | null,
  requirementId: number,
  origin?: CaseGenerationOrigin
): Promise<ExtractionTaskRow | null> {
  if (!userId) return null;
  // 工作台还要能恢复迁移 095 之前创建的任务（origin 为空）；批量入口只认自己的 origin，
  // 避免单文档批量/补生成任务被执行了 requirement_id 后混进工作台的「最近任务」。
  const row = await extractionRepo.findLatestCaseGenerationTask(projectId, userId, requirementId, origin);
  return row ? await getExtractionTask(row.id) : null;
}
