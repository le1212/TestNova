/**
 * AI 后台任务数据访问：requirement_extraction_tasks 与生成断点表。
 * 所有函数接收 AsyncQueryable；调用方在 asyncDb.tx 内可复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export type ExtractionTaskStatus = 'running' | 'succeeded' | 'failed' | 'canceled';
export type ExtractionTaskKind =
  | 'points'
  | 'import_structure'
  | 'proto_points'
  | 'proto_doc'
  | 'case_generation'
  | 'scenario_e2e_generation'
  | 'scenario_extraction'
  | 'api_case_generation';

export interface ExtractionTaskRow {
  id: number;
  project_id: number;
  requirement_id: number;
  created_by_user_id: number | null;
  status: ExtractionTaskStatus;
  kind: ExtractionTaskKind;
  scope_json: string | null;
  preview_json: string | null;
  progress_json: string | null;
  result_json: string | null;
  failures_json: string | null;
  error: string | null;
  consumed_at: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  request_key?: string | null;
  origin?: string | null;
  model?: string | null;
  prompt_version?: string | null;
}

const COLUMN_SELECT = 'id, project_id, requirement_id, created_by_user_id, status, kind, scope_json, preview_json, progress_json, result_json, failures_json, error, consumed_at, created_at, updated_at, finished_at, request_key, origin, model, prompt_version';

export interface InsertExtractionTaskInput {
  projectId: number;
  requirementId: number;
  createdByUserId: number | null;
  kind?: ExtractionTaskKind;
  scopeJson?: string | null;
  previewJson?: string | null;
  progressJson?: string | null;
  requestKey?: string | null;
  origin?: string | null;
  model?: string | null;
  promptVersion?: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function insertExtractionTask(
  input: InsertExtractionTaskInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const columns: string[] = ['project_id', 'requirement_id', 'created_by_user_id', 'status'];
  const values: Array<string | number | null> = [input.projectId, input.requirementId, input.createdByUserId, 'running'];
  const optional: Array<[string, string | number | null | undefined]> = [
    ['kind', input.kind],
    ['scope_json', input.scopeJson],
    ['preview_json', input.previewJson],
    ['progress_json', input.progressJson],
    ['request_key', input.requestKey],
    ['origin', input.origin],
    ['model', input.model],
    ['prompt_version', input.promptVersion],
    ['created_at', input.createdAt],
    ['updated_at', input.updatedAt],
  ];
  for (const [column, value] of optional) {
    if (value === undefined) continue;
    columns.push(column);
    values.push(value);
  }
  const placeholders = columns.map(() => '?').join(', ');
  const info = await database.run(
    `INSERT INTO requirement_extraction_tasks (${columns.join(', ')}) VALUES (${placeholders})`,
    values,
  );
  return Number(info.lastInsertRowid);
}

export async function findExtractionTaskById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionTaskRow | undefined> {
  return database.get<ExtractionTaskRow>(
    `SELECT ${COLUMN_SELECT} FROM requirement_extraction_tasks WHERE id = ?`,
    [id],
  );
}

/** 仅 running 行可被终态更新，避免取消与完成竞争覆盖。 */
export async function finishRunningExtractionTask(
  id: number,
  status: ExtractionTaskStatus,
  patch: { resultJson?: string; failuresJson?: string | null; error?: string; updatedAt: string; finishedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  const info = await database.run(
    `UPDATE requirement_extraction_tasks SET status = ?, result_json = COALESCE(?, result_json), failures_json = ?, error = ?, updated_at = ?, finished_at = ? WHERE id = ? AND status = 'running'`,
    [status, patch.resultJson ?? null, patch.failuresJson ?? null, patch.error ?? null, patch.updatedAt, patch.finishedAt, id],
  );
  return Number(info.changes) > 0;
}

/** 运行心跳：updated_at 供 stale 兜底判断。 */
export async function touchExtractionTask(id: number, updatedAt: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE requirement_extraction_tasks SET updated_at = ? WHERE id = ? AND status = 'running'`, [updatedAt, id]);
}

export async function updateExtractionTaskProgress(
  id: number,
  progressJson: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE requirement_extraction_tasks SET progress_json = ?, updated_at = ? WHERE id = ? AND status = 'running'`,
    [progressJson, updatedAt, id],
  );
}

export async function markExtractionTaskConsumed(id: number, at: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `UPDATE requirement_extraction_tasks SET consumed_at = ?, updated_at = ? WHERE id = ? AND consumed_at IS NULL`,
    [at, at, id],
  );
}

/** 消费幂等（导入/生成共用）：保留首次 consumed_at，刷新 updated_at。 */
export async function markExtractionTaskConsumedCoalesce(
  id: number,
  at: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE requirement_extraction_tasks SET consumed_at = COALESCE(consumed_at, ?), updated_at = ? WHERE id = ?`,
    [at, at, id],
  );
}

export async function findLatestOpenTaskOfKind(
  kind: ExtractionTaskKind,
  projectId: number,
  userId: number,
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionTaskRow | undefined> {
  return database.get<ExtractionTaskRow>(
    `SELECT ${COLUMN_SELECT} FROM requirement_extraction_tasks
     WHERE kind = ? AND project_id = ? AND requirement_id = ? AND created_by_user_id = ?
       AND (status = 'running' OR (status = 'succeeded' AND consumed_at IS NULL))
     ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, id DESC LIMIT 1`,
    [kind, projectId, requirementId, userId],
  );
}

export async function findLatestExtractionTask(
  requirementId: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionTaskRow | undefined> {
  return database.get<ExtractionTaskRow>(
    `SELECT ${COLUMN_SELECT} FROM requirement_extraction_tasks
     WHERE requirement_id = ? AND created_by_user_id = ? AND kind IN ('points', 'proto_points')
       AND (status = 'running' OR (status = 'succeeded' AND consumed_at IS NULL))
     ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, id DESC LIMIT 1`,
    [requirementId, userId],
  );
}

export async function findLatestImportStructureTask(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionTaskRow | undefined> {
  return database.get<ExtractionTaskRow>(
    `SELECT ${COLUMN_SELECT} FROM requirement_extraction_tasks WHERE kind = 'import_structure' AND created_by_user_id = ? ORDER BY id DESC LIMIT 1`,
    [userId],
  );
}

export async function findLatestProtoDocTask(
  userId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionTaskRow | undefined> {
  return database.get<ExtractionTaskRow>(
    `SELECT ${COLUMN_SELECT} FROM requirement_extraction_tasks
     WHERE kind = 'proto_doc' AND created_by_user_id = ? AND project_id = ?
     ORDER BY id DESC LIMIT 1`,
    [userId, projectId],
  );
}

export async function findExtractionTaskByRequestKey(
  requestKey: string,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionTaskRow | undefined> {
  return database.get<ExtractionTaskRow>(
    `SELECT ${COLUMN_SELECT} FROM requirement_extraction_tasks WHERE request_key = ?`,
    [requestKey],
  );
}

export interface ExtractionTaskBatchRow {
  mode: string;
  doc_key: number | null;
  point_indexes: string;
  target: number;
  cases_json: string | null;
}

export async function listSucceededExtractionTaskBatches(
  taskId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionTaskBatchRow[]> {
  return database.all<ExtractionTaskBatchRow>(
    `SELECT mode, doc_key, point_indexes, target, cases_json
     FROM requirement_extraction_task_batches
     WHERE task_id = ? AND status = 'succeeded'
     ORDER BY id ASC`,
    [taskId],
  );
}

export async function upsertExtractionTaskBatch(
  input: {
    taskId: number;
    batchKey: string;
    mode: string;
    docKey: number | null;
    pointIndexes: string;
    target: number;
    casesJson: string;
    createdAt: string;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO requirement_extraction_task_batches
      (task_id, batch_key, mode, doc_key, point_indexes, target, status, cases_json, error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'succeeded', ?, NULL, ?, ?)
      ON CONFLICT(task_id, batch_key) DO UPDATE SET
        mode = excluded.mode,
        doc_key = excluded.doc_key,
        point_indexes = excluded.point_indexes,
        target = excluded.target,
        status = 'succeeded',
        cases_json = excluded.cases_json,
        error = NULL,
        updated_at = excluded.updated_at`,
    [
      input.taskId,
      input.batchKey,
      input.mode,
      input.docKey,
      input.pointIndexes,
      input.target,
      input.casesJson,
      input.createdAt,
      input.updatedAt,
    ],
  );
}

export async function deleteExtractionTaskBatches(taskId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM requirement_extraction_task_batches WHERE task_id = ?`, [taskId]);
}

export async function resetExtractionTaskGeneration(
  taskId: number,
  model: string,
  promptVersion: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE requirement_extraction_tasks SET model = ?, prompt_version = ?, updated_at = ?
     WHERE id = ? AND status = 'running'`,
    [model, promptVersion, updatedAt, taskId],
  );
}

export async function listRunningCaseGenerationTasks(database: AsyncQueryable = asyncDb): Promise<ExtractionTaskRow[]> {
  return database.all<ExtractionTaskRow>(
    `SELECT ${COLUMN_SELECT} FROM requirement_extraction_tasks
     WHERE kind = 'case_generation' AND status = 'running'
     ORDER BY id ASC`,
  );
}

export async function findLatestCaseGenerationTask(
  projectId: number,
  userId: number,
  requirementId: number,
  origin: string | undefined,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionTaskRow | undefined> {
  const originClause = origin === 'point_workbench' || origin === 'ai_panel'
    ? 'AND (origin = ? OR origin IS NULL)'
    : origin
      ? 'AND origin = ?'
      : '';
  const requirementClause = origin === 'requirements_batch' ? '' : 'AND requirement_id = ?';
  const params: Array<number | string> = [projectId, userId];
  if (origin !== 'requirements_batch') params.push(requirementId);
  if (origin) params.push(origin);
  return database.get<ExtractionTaskRow>(
    `SELECT ${COLUMN_SELECT} FROM requirement_extraction_tasks
     WHERE kind = 'case_generation' AND project_id = ? AND created_by_user_id = ?
       ${requirementClause}
       ${originClause}
       AND (status = 'running' OR (status = 'succeeded' AND consumed_at IS NULL))
     ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, id DESC LIMIT 1`,
    params,
  );
}

export interface ScenarioE2eCandidateRow {
  id: number;
  name: string;
  linked_count: number;
  e2e_count: number;
}

export async function listScenarioE2eCandidates(
  scenarioIds: readonly number[],
  requirementId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioE2eCandidateRow[]> {
  if (!scenarioIds.length) return [];
  const placeholders = scenarioIds.map(() => '?').join(',');
  return database.all<ScenarioE2eCandidateRow>(
    `SELECT s.id, s.name,
      COUNT(DISTINCT i.requirement_point_id) AS linked_count,
      (SELECT COUNT(*) FROM cases c WHERE c.scenario_id = s.id AND c.deleted_at IS NULL) AS e2e_count
     FROM requirement_scenarios s
     JOIN requirements r ON r.id = s.requirement_id
     LEFT JOIN requirement_scenario_items i ON i.scenario_id = s.id
     WHERE s.id IN (${placeholders}) AND s.requirement_id = ? AND r.project_id = ?
     GROUP BY s.id`,
    [...scenarioIds, requirementId, projectId],
  );
}

export async function findRunningScenarioExtractionTask(
  projectId: number,
  requirementId: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionTaskRow | undefined> {
  return database.get<ExtractionTaskRow>(
    `SELECT ${COLUMN_SELECT} FROM requirement_extraction_tasks
     WHERE kind = 'scenario_extraction' AND project_id = ? AND requirement_id = ? AND created_by_user_id = ? AND status = 'running'
     ORDER BY id DESC LIMIT 1`,
    [projectId, requirementId, userId],
  );
}

export interface ExtractionRequirementDocRow {
  id: number;
  project_id: number;
  name: string;
  version?: string;
  description?: string;
  raw_content?: string;
}

export async function findRequirementDoc(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionRequirementDocRow | undefined> {
  return database.get<ExtractionRequirementDocRow>(`SELECT * FROM requirements WHERE id = ?`, [requirementId]);
}

export interface RequirementPointExtractionRow {
  id: number;
  title: string;
  description: string;
  priority: string;
  category: string;
}

export async function listRequirementPointsForExtraction(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointExtractionRow[]> {
  return database.all<RequirementPointExtractionRow>(
    `SELECT id, title, description, priority, category FROM requirement_points WHERE requirement_id = ? ORDER BY sort, id`,
    [requirementId],
  );
}
