/** 场景类后台任务：场景 E2E 批量生成与业务场景 AI 提取。 */
import { asyncDb, now } from '../../../db.js';
import { ApiError } from '../../../errors.js';
import { requireRequirementPermission } from '../../requirements/public.js';
import * as extractionRepo from '../repositories/extractionTasks.js';
import { AiError, getAiConfig } from '../../../ai/client.js';
import { extractScenarios, type GeneratedCase } from '../../../ai/caseDesign.js';
import { generateE2eCaseForScenario, loadScenarioE2eInput, SCENARIO_E2E_PROMPT_VERSION } from '../../../ai/scenarioE2eGeneration.js';
import {
  findByRequestKey,
  finishRow,
  getExtractionTask,
  getLatestOpenTaskOfKind,
  getTaskOfKind,
  isUniqueConstraintError,
  launchExtractionTask,
  notifyTaskFinished,
  rowOf,
  safeParse,
} from './extractionTaskRuntime.js';

type ExtractionTaskRow = extractionRepo.ExtractionTaskRow;

/* ---------- 场景 E2E 批量生成任务（kind='scenario_e2e_generation'） ---------- */

export interface ScenarioE2eBatchProgress {
  done: number;
  total: number;
  cases: number;
  failed: number;
}

export interface ScenarioE2eBatchFailure {
  scenario_id: number;
  scenario_name: string;
  error: string;
}

const SCENARIO_E2E_BATCH_CONCURRENCY = 3;

function uniqueScenarioIds(raw: number[]): number[] {
  return [...new Set(raw.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
}

/** 创建场景 E2E 批量任务并立即后台执行；跳过无挂载点/已有 E2E 用例的场景，避免重复扣模型成本。 */
export async function createScenarioE2eBatchTask(
  projectId: number,
  requirementId: number,
  userId: number | null,
  rawScenarioIds: number[],
  requestKey?: string | null
): Promise<ExtractionTaskRow> {
  const ownerProjectId = await requireRequirementPermission(userId ?? undefined, requirementId, 'story.write');
  if (ownerProjectId !== projectId) {
    throw new ApiError(404, 'Requirement not found', { error: 'requirement_not_found', message: 'Requirement not found' });
  }
  const scenarioIds = uniqueScenarioIds(rawScenarioIds);
  if (!scenarioIds.length) throw new AiError('请选择要生成 E2E 用例的场景');
  const scopedRequestKey = requestKey ? `${projectId}:${userId ?? 0}:${requestKey}` : null;
  if (scopedRequestKey) {
    const existing = await findByRequestKey(scopedRequestKey, 'scenario_e2e_generation', projectId, userId);
    if (existing) return existing;
  }

  const rows = await extractionRepo.listScenarioE2eCandidates(scenarioIds, requirementId, projectId);
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  const validIds: number[] = [];
  const skipped: string[] = [];
  for (const id of scenarioIds) {
    const row = byId.get(id);
    if (!row) {
      skipped.push(`场景 #${id}（不属于当前需求文档）`);
      continue;
    }
    if (Number(row.linked_count) <= 0) {
      skipped.push(`${row.name}（未挂载需求点）`);
      continue;
    }
    if (Number(row.e2e_count) > 0) {
      skipped.push(`${row.name}（已有 E2E 用例）`);
      continue;
    }
    validIds.push(id);
  }
  if (!validIds.length) {
    throw new AiError(`没有可生成的场景${skipped.length ? `：${skipped.slice(0, 3).join('、')}${skipped.length > 3 ? ' 等' : ''}` : ''}`);
  }

  const created = now();
  let id: number;
  try {
    id = await extractionRepo.insertExtractionTask({
      projectId,
      requirementId,
      createdByUserId: userId,
      kind: 'scenario_e2e_generation',
      scopeJson: JSON.stringify({ scenario_ids: validIds }),
      progressJson: JSON.stringify({ done: 0, total: validIds.length, cases: 0, failed: 0 }),
      requestKey: scopedRequestKey,
      origin: 'scenario_batch',
      model: getAiConfig().model,
      promptVersion: SCENARIO_E2E_PROMPT_VERSION,
      createdAt: created,
      updatedAt: created,
    });
  } catch (error) {
    if (scopedRequestKey && isUniqueConstraintError(error)) {
      const concurrent = await findByRequestKey(scopedRequestKey, 'scenario_e2e_generation', projectId, userId);
      if (concurrent) return concurrent;
    }
    throw error;
  }
  const row = (await rowOf(id))!;
  launchExtractionTask(row, (ctrl) => runScenarioE2eBatch(row, validIds, ctrl));
  return row;
}

async function runScenarioE2eBatch(row: ExtractionTaskRow, scenarioIds: number[], ctrl: AbortController): Promise<void> {
  const cases: GeneratedCase[] = [];
  const failures: ScenarioE2eBatchFailure[] = [];
  const total = scenarioIds.length;
  let done = 0;
  const updateProgress = () => {
    void extractionRepo.updateExtractionTaskProgress(row.id, JSON.stringify({ done, total, cases: cases.length, failed: failures.length }), now());
  };
  const queue = [...scenarioIds];
  const workers = Array.from({ length: Math.min(SCENARIO_E2E_BATCH_CONCURRENCY, queue.length) }, async () => {
    while (queue.length) {
      if (ctrl.signal.aborted) return;
      const scenarioId = queue.shift()!;
      let scenarioName = `场景 #${scenarioId}`;
      try {
        const input = await loadScenarioE2eInput(asyncDb, row.project_id, scenarioId);
        if (!input) throw new Error('场景不存在或不属于当前项目');
        scenarioName = input.scenario.name;
        if (!input.points.length) throw new Error('场景没有挂载需求点');
        const generated = await generateE2eCaseForScenario({
          database: asyncDb,
          projectId: row.project_id,
          input,
          signal: ctrl.signal,
        });
        cases.push(generated);
      } catch (error) {
        if (ctrl.signal.aborted) return;
        failures.push({
          scenario_id: scenarioId,
          scenario_name: scenarioName,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        done += 1;
        updateProgress();
      }
    }
  });
  await Promise.all(workers);
  if (ctrl.signal.aborted) return;
  const succeeded = cases.length > 0;
  const error = succeeded ? undefined : failures[0]?.error || '全部场景生成失败';
  if (await finishRow(row.id, succeeded ? 'succeeded' : 'failed', {
    resultJson: JSON.stringify(cases),
    failuresJson: failures.length ? JSON.stringify(failures) : null,
    error,
  })) {
    await notifyTaskFinished(
      row,
      succeeded,
      succeeded
        ? `${cases.length} 条 E2E 用例${failures.length ? `（${failures.length} 个场景失败）` : ''}`
        : error!
    );
  }
}

/** 按 id 读取场景 E2E 批量任务；非本类型返回 null。 */
export async function getScenarioE2eBatchTask(id: number): Promise<ExtractionTaskRow | null> {
  return await getTaskOfKind(id, 'scenario_e2e_generation');
}

export function scenarioE2eBatchTaskView(row: ExtractionTaskRow) {
  const progress = (safeParse(row.progress_json) as ScenarioE2eBatchProgress | null) || { done: 0, total: 0, cases: 0, failed: 0 };
  const failures = safeParse(row.failures_json);
  return {
    task_id: row.id,
    requirement_id: row.requirement_id,
    status: row.status,
    progress,
    cases: row.status === 'succeeded' ? (safeParse(row.result_json) || []) : [],
    failures: Array.isArray(failures) ? failures : [],
    error: row.error,
    consumed: Boolean(row.consumed_at),
    created_at: row.created_at,
    finished_at: row.finished_at,
  };
}

/** 当前用户在某需求文档下可恢复的批量任务：运行中优先，其次最近一次未消费的成功结果。 */
export async function getLatestScenarioE2eBatchTask(projectId: number, userId: number | null, requirementId: number): Promise<ExtractionTaskRow | null> {
  return await getLatestOpenTaskOfKind('scenario_e2e_generation', projectId, userId, requirementId);
}

/* ---------- 需求业务场景 AI 提取任务（kind='scenario_extraction'） ---------- */

export interface ScenarioExtractionTaskProgress {
  done: number;
  total: number;
  scenarios: number;
  failed: number;
}

const EMPTY_SCENARIO_PROGRESS: ScenarioExtractionTaskProgress = { done: 0, total: 0, scenarios: 0, failed: 0 };

function scenarioScopePointIds(row: ExtractionTaskRow): number[] {
  const scope = safeParse(row.scope_json) as { point_ids?: unknown } | null;
  return Array.isArray(scope?.point_ids)
    ? (scope.point_ids as unknown[]).map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];
}

/**
 * 创建场景提取任务并立即后台执行：长文档分块调用模型耗时数分钟，必须脱离 HTTP 请求生命周期。
 * 同一文档同一用户已有运行中任务时直接复用，避免重复扣模型成本。
 */
export async function createScenarioExtractionTask(
  projectId: number,
  requirementId: number,
  userId: number | null,
  pointIds: number[],
  requestKey?: string | null
): Promise<ExtractionTaskRow> {
  const scopedRequestKey = requestKey ? `${projectId}:${userId ?? 0}:${requestKey}` : null;
  if (scopedRequestKey) {
    const existing = await findByRequestKey(scopedRequestKey, 'scenario_extraction', projectId, userId);
    if (existing) return existing;
  }
  if (userId !== null) {
    const running = await extractionRepo.findRunningScenarioExtractionTask(projectId, requirementId, userId);
    if (running) return await getExtractionTask(running.id) || running;
  }

  const created = now();
  let id: number;
  try {
    id = await extractionRepo.insertExtractionTask({
      projectId,
      requirementId,
      createdByUserId: userId,
      kind: 'scenario_extraction',
      scopeJson: JSON.stringify({ point_ids: pointIds }),
      progressJson: JSON.stringify(EMPTY_SCENARIO_PROGRESS),
      requestKey: scopedRequestKey,
      model: getAiConfig().model,
      createdAt: created,
      updatedAt: created,
    });
  } catch (error) {
    if (scopedRequestKey && isUniqueConstraintError(error)) {
      const concurrent = await findByRequestKey(scopedRequestKey, 'scenario_extraction', projectId, userId);
      if (concurrent) return concurrent;
    }
    throw error;
  }
  const row = (await rowOf(id))!;
  launchExtractionTask(row, async (ctrl) => {
    const doc = await extractionRepo.findRequirementDoc(requirementId);
    if (!doc) throw new AiError('需求文档不存在或已被删除');
    let points = await extractionRepo.listRequirementPointsForExtraction(requirementId);
    const scopedIds = scenarioScopePointIds(row);
    if (scopedIds.length) {
      const idSet = new Set(scopedIds);
      points = points.filter((point) => idSet.has(Number(point.id)));
    }
    const result = await extractScenarios(projectId, doc, points, {
      signal: ctrl.signal,
      onProgress: (progress) => {
        void extractionRepo.updateExtractionTaskProgress(row.id, JSON.stringify(progress), now());
      },
    });
    if (ctrl.signal.aborted) return;
    const succeeded = result.scenarios.length > 0;
    const failureNote = result.failures.length ? `（${result.failures.length} 段未完整覆盖，可重新提取补齐）` : '';
    const error = succeeded ? undefined : result.failures[0] || '模型未返回有效场景，请重试';
    if (await finishRow(row.id, succeeded ? 'succeeded' : 'failed', {
      resultJson: JSON.stringify(result.scenarios),
      failuresJson: result.failures.length ? JSON.stringify(result.failures) : null,
      error,
    })) {
      await notifyTaskFinished(row, succeeded, succeeded ? `${result.scenarios.length} 个业务场景${failureNote}` : error!);
    }
  });
  return row;
}

/** 按 id 读取场景提取任务；非本类型返回 null。 */
export async function getScenarioExtractionTask(id: number): Promise<ExtractionTaskRow | null> {
  return await getTaskOfKind(id, 'scenario_extraction');
}

export function scenarioExtractionTaskView(row: ExtractionTaskRow) {
  const progress = (safeParse(row.progress_json) as ScenarioExtractionTaskProgress | null) || EMPTY_SCENARIO_PROGRESS;
  const failures = safeParse(row.failures_json);
  return {
    task_id: row.id,
    requirement_id: row.requirement_id,
    status: row.status,
    progress,
    scenarios: row.status === 'succeeded' ? (safeParse(row.result_json) || []) : [],
    failures: Array.isArray(failures) ? failures : [],
    error: row.error,
    consumed: Boolean(row.consumed_at),
    created_at: row.created_at,
    finished_at: row.finished_at,
  };
}

/** 当前用户在某需求文档下可恢复的提取任务：运行中优先，其次最近一次未消费的成功结果。 */
export async function getLatestScenarioExtractionTask(projectId: number, userId: number | null, requirementId: number): Promise<ExtractionTaskRow | null> {
  return await getLatestOpenTaskOfKind('scenario_extraction', projectId, userId, requirementId);
}
