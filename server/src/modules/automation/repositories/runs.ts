/**
 * 自动化执行域数据访问：场景页签运行记录、运行中心、运行项/尝试、定时任务与调度、运行发起与执行引擎。
 * 场景/环境/项目设置保留在 automation.ts；本文件只包含 SQL 与行映射。
 * 每个函数最后一个参数可注入连接，便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type { ScenarioFormat } from './scenarios.js';

export interface ScenarioRunsTabRow {
  id: number;
  run_id: number;
  status: string;
  result: string | null;
  duration_ms: number;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
  revision_no: number | null;
  trigger_type: string;
  schedule_id: number | null;
  run_created_at: string;
  creator_name: string | null;
}

export interface ScenarioRunListRow {
  id: number;
  trigger_type: string;
  status: string;
  continue_on_failure: number;
  environment_name: string;
  schedule_id: number | null;
  total_count: number;
  passed_count: number;
  failed_count: number;
  error_count: number;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  creator_name: string | null;
}

export interface ScenarioRunItemDetailRow {
  id: number;
  scenario_id: number | null;
  revision_id: number | null;
  format: string | null;
  status: string;
  result: string | null;
  duration_ms: number;
  error_message: string | null;
  log_text: string;
  started_at: string | null;
  finished_at: string | null;
  scenario_name: string | null;
  revision_no: number | null;
  [key: string]: unknown;
}

export interface ScenarioAttemptRow {
  id: number;
  run_item_id: number;
  attempt_no: number;
  status: string;
  result: string | null;
  duration_ms: number;
  error_message: string | null;
  log_text: string;
  finished_at: string | null;
  artifacts: string;
  [key: string]: unknown;
}

export interface RetrySourceRow {
  status: string;
  project_id: number;
  continue_on_failure: number;
  environment_name: string;
}

export interface FailedRunItemRow {
  scenario_id: number;
  revision_id: number | null;
  format: string;
  source_snapshot: string;
}

export interface RunStatusSummaryRow {
  status: string;
  passed_count: number;
  failed_count: number;
  error_count: number;
}

/* ---------- 场景页签：运行记录 ---------- */

export async function listScenarioRunHistory(
  scenarioId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRunsTabRow[]> {
  return database.all<ScenarioRunsTabRow>(`
    SELECT i.id, i.run_id, i.status, i.result, i.duration_ms, i.error_message,
           i.started_at, i.finished_at, r.version_no AS revision_no, run.trigger_type, run.schedule_id, run.created_at AS run_created_at,
           u.display_name AS creator_name
    FROM automation_scenario_run_items i
    JOIN automation_scenario_runs run ON run.id=i.run_id
    LEFT JOIN automation_scenario_revisions r ON r.id=i.revision_id
    LEFT JOIN users u ON u.id=run.created_by_user_id
    WHERE i.scenario_id=?
    ORDER BY i.id DESC LIMIT ?
  `, [scenarioId, limit]);
}

export async function listRecentScenarioResults(
  scenarioId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ result: string }>> {
  return database.all<{ result: string }>(
    `SELECT result FROM automation_scenario_run_items WHERE scenario_id=? AND result IS NOT NULL ORDER BY id DESC LIMIT ?`,
    [scenarioId, limit],
  );
}

/* ---------- 运行中心 ---------- */

export async function listScenarioRuns(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRunListRow[]> {
  return database.all<ScenarioRunListRow>(`
    SELECT run.id, run.trigger_type, run.status, run.continue_on_failure, run.environment_name,
           run.schedule_id,
           run.total_count, run.passed_count, run.failed_count, run.error_count,
           run.started_at, run.finished_at, run.created_at, u.display_name AS creator_name
    FROM automation_scenario_runs run
    LEFT JOIN users u ON u.id=run.created_by_user_id
    WHERE run.project_id=? ORDER BY run.id DESC LIMIT ?
  `, [projectId, limit]);
}

export async function findRunProjectId(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return database.get<{ project_id: number }>(
    `SELECT project_id FROM automation_scenario_runs WHERE id=?`,
    [runId],
  );
}

export async function findScenarioRunWithCreator(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, unknown> | undefined> {
  return database.get<Record<string, unknown>>(`
    SELECT run.*, u.display_name AS creator_name
    FROM automation_scenario_runs run LEFT JOIN users u ON u.id=run.created_by_user_id
    WHERE run.id=?`, [runId]);
}

export async function listRunItems(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRunItemDetailRow[]> {
  return database.all<ScenarioRunItemDetailRow>(`
    SELECT i.id, i.scenario_id, i.revision_id, i.format, i.status, i.result, i.duration_ms,
           i.error_message, i.log_text, i.started_at, i.finished_at,
           s.name AS scenario_name, r.version_no AS revision_no
    FROM automation_scenario_run_items i
    LEFT JOIN automation_scenarios s ON s.id=i.scenario_id
    LEFT JOIN automation_scenario_revisions r ON r.id=i.revision_id
    WHERE i.run_id=? ORDER BY i.id
  `, [runId]);
}

export async function listRunAttempts(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioAttemptRow[]> {
  return database.all<ScenarioAttemptRow>(`
    SELECT a.id, a.run_item_id, a.attempt_no, a.status, a.result, a.duration_ms, a.error_message, a.log_text, a.finished_at,
      (SELECT json_group_array(json_object('kind', ar.kind, 'stored_name', ar.stored_name, 'filename', ar.filename, 'mime', ar.mime)) FROM automation_scenario_artifacts ar WHERE ar.attempt_id=a.id) AS artifacts
    FROM automation_scenario_attempts a
    JOIN automation_scenario_run_items i ON i.id=a.run_item_id
    WHERE i.run_id=? ORDER BY a.run_item_id, a.attempt_no
  `, [runId]);
}

export async function cancelScenarioRun(
  runId: number,
  finishedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE automation_scenario_runs SET status='cancelled', finished_at=? WHERE id=? AND status IN ('queued','running')`,
    [finishedAt, runId],
  );
  return result.changes;
}

/** 已排队未开始的项直接落为 skipped，避免运行中心长时间显示「等待中」。 */
export async function skipQueuedRunItems(
  runId: number,
  finishedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE automation_scenario_run_items SET status='skipped', finished_at=? WHERE run_id=? AND status='queued'`,
    [finishedAt, runId],
  );
  return result.changes;
}

export async function findRunForRetry(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RetrySourceRow | undefined> {
  return database.get<RetrySourceRow>(`SELECT * FROM automation_scenario_runs WHERE id=?`, [runId]);
}

export async function listFailedRunItems(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<FailedRunItemRow[]> {
  return database.all<FailedRunItemRow>(
    `SELECT scenario_id, revision_id, format, source_snapshot FROM automation_scenario_run_items WHERE run_id=? AND (result='failed' OR status='error') ORDER BY id`,
    [runId],
  );
}

const INSERT_SCENARIO_RUN_SQL =
  `INSERT INTO automation_scenario_runs (project_id, trigger_type, continue_on_failure, environment_name, total_count, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?)`;

export async function insertScenarioRun(
  input: {
    projectId: number;
    triggerType: 'single' | 'batch';
    continueOnFailure: number;
    environmentName: string;
    totalCount: number;
    createdByUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    INSERT_SCENARIO_RUN_SQL,
    [input.projectId, input.triggerType, input.continueOnFailure, input.environmentName, input.totalCount, input.createdByUserId],
  );
  return result.lastInsertRowid;
}

/** 定时任务发起运行：带 schedule_id，运行中心据此显示「定时」标签。 */
export async function insertScenarioRunWithSchedule(
  input: {
    projectId: number;
    triggerType: 'single' | 'batch';
    continueOnFailure: number;
    environmentName: string;
    totalCount: number;
    createdByUserId: number | null;
    scheduleId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO automation_scenario_runs (project_id, trigger_type, continue_on_failure, environment_name, total_count, created_by_user_id, schedule_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [input.projectId, input.triggerType, input.continueOnFailure, input.environmentName, input.totalCount, input.createdByUserId, input.scheduleId],
  );
  return result.lastInsertRowid;
}

export async function insertScenarioRunItem(
  input: { runId: number; scenarioId: number; revisionId: number | null; format: string; sourceSnapshot: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO automation_scenario_run_items (run_id, scenario_id, revision_id, format, source_snapshot) VALUES (?, ?, ?, ?, ?)`,
    [input.runId, input.scenarioId, input.revisionId, input.format, input.sourceSnapshot],
  );
  return result.lastInsertRowid;
}

export async function findRunStatusSummary(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RunStatusSummaryRow | undefined> {
  return database.get<RunStatusSummaryRow>(
    `SELECT status, passed_count, failed_count, error_count FROM automation_scenario_runs WHERE id=?`,
    [runId],
  );
}

/* ---------- 运行执行引擎 ---------- */

export interface RunExecutionRow {
  id: number;
  project_id: number;
  status: string;
  continue_on_failure: number;
  environment_name: string;
}

export interface RunExecutionItemRow {
  id: number;
  scenario_id: number | null;
  revision_id: number | null;
  format: ScenarioFormat;
  source_snapshot: string;
  status: string;
}

export interface RunItemCounts {
  passed: number;
  failed: number;
  errors: number;
}

export interface RunNotificationRow {
  project_id: number;
  total_count: number;
  passed_count: number;
  failed_count: number;
  error_count: number;
  created_by_user_id: number | null;
}

export async function findRunForExecution(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RunExecutionRow | undefined> {
  return database.get<RunExecutionRow>(
    `SELECT id, project_id, status, continue_on_failure, environment_name FROM automation_scenario_runs WHERE id = ?`,
    [runId],
  );
}

export async function markRunRunning(
  runId: number,
  startedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE automation_scenario_runs SET status='running', started_at=? WHERE id=?`,
    [startedAt, runId],
  );
}

export async function listRunExecutionItems(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RunExecutionItemRow[]> {
  return database.all<RunExecutionItemRow>(
    `SELECT id, scenario_id, revision_id, format, source_snapshot FROM automation_scenario_run_items WHERE run_id = ? ORDER BY id`,
    [runId],
  );
}

export async function findRunStatus(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ status: string } | undefined> {
  return database.get<{ status: string }>(`SELECT status FROM automation_scenario_runs WHERE id=?`, [runId]);
}

/** 计数以落库结果为准（并行/重试/跳过后本地计数不再可靠）。 */
export async function countRunItemResults(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RunItemCounts> {
  const row = await database.get<{ passed: number; failed: number; errors: number }>(
    `SELECT COALESCE(SUM(result='passed'),0) AS passed, COALESCE(SUM(result='failed'),0) AS failed, COALESCE(SUM(status='error'),0) AS errors FROM automation_scenario_run_items WHERE run_id=?`,
    [runId],
  );
  return { passed: Number(row?.passed || 0), failed: Number(row?.failed || 0), errors: Number(row?.errors || 0) };
}

/** 终态守卫：仅 queued/running 可被结算，用户已取消时 changes=0。 */
export async function settleRun(
  input: {
    runId: number;
    status: 'completed' | 'failed';
    passedCount: number;
    failedCount: number;
    errorCount: number;
    finishedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE automation_scenario_runs SET status=?, passed_count=?, failed_count=?, error_count=?, finished_at=? WHERE id=? AND status IN ('queued','running')`,
    [input.status, input.passedCount, input.failedCount, input.errorCount, input.finishedAt, input.runId],
  );
  return result.changes;
}

/** 中断收敛：未完成项标 error，返回受影响项数。 */
export async function failQueuedRunItems(
  runId: number,
  reason: string,
  finishedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE automation_scenario_run_items SET status='error', error_message=?, finished_at=? WHERE run_id=? AND status IN ('queued','running')`,
    [reason, finishedAt, runId],
  );
  return result.changes;
}

export async function markRunFailed(
  runId: number,
  errorCount: number,
  finishedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE automation_scenario_runs SET status='failed', error_count=?, finished_at=? WHERE id=?`,
    [errorCount, finishedAt, runId],
  );
}

export async function listActiveRunIds(database: AsyncQueryable = asyncDb): Promise<Array<{ id: number }>> {
  return database.all<{ id: number }>(`SELECT id FROM automation_scenario_runs WHERE status IN ('queued','running')`);
}

export async function findRunNotificationSummary(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RunNotificationRow | undefined> {
  return database.get<RunNotificationRow>(
    `SELECT project_id, total_count, passed_count, failed_count, error_count, created_by_user_id FROM automation_scenario_runs WHERE id = ?`,
    [runId],
  );
}

export async function insertScenarioArtifact(
  input: { attemptId: number; kind: 'screenshot' | 'trace'; storedName: string; filename: string; mime: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO automation_scenario_artifacts (attempt_id, kind, stored_name, filename, mime) VALUES (?, ?, ?, ?, ?)`,
    [input.attemptId, input.kind, input.storedName, input.filename, input.mime],
  );
}

export async function markRunItemRunning(
  itemId: number,
  startedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE automation_scenario_run_items SET status='running', started_at=? WHERE id=?`,
    [startedAt, itemId],
  );
}

export async function insertScenarioAttempt(
  input: { runItemId: number; attemptNo: number; startedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO automation_scenario_attempts (run_item_id, attempt_no, started_at) VALUES (?, ?, ?)`,
    [input.runItemId, input.attemptNo, input.startedAt],
  );
  return result.lastInsertRowid;
}

export async function completeScenarioAttempt(
  input: { attemptId: number; durationMs: number; logText: string; finishedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE automation_scenario_attempts SET status='completed', result='passed', duration_ms=?, log_text=?, finished_at=? WHERE id=?`,
    [input.durationMs, input.logText, input.finishedAt, input.attemptId],
  );
}

export async function failScenarioAttempt(
  input: {
    attemptId: number;
    status: 'completed' | 'error';
    result: 'failed' | null;
    durationMs: number;
    errorMessage: string;
    logText: string;
    finishedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE automation_scenario_attempts SET status=?, result=?, duration_ms=?, error_message=?, log_text=?, finished_at=? WHERE id=?`,
    [input.status, input.result, input.durationMs, input.errorMessage, input.logText, input.finishedAt, input.attemptId],
  );
}

export async function completeRunItem(
  input: { itemId: number; durationMs: number; logText: string; artifacts: string; finishedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE automation_scenario_run_items SET status='completed', result='passed', duration_ms=?, log_text=?, artifacts=?, finished_at=? WHERE id=?`,
    [input.durationMs, input.logText, input.artifacts, input.finishedAt, input.itemId],
  );
}

export async function failRunItem(
  input: {
    itemId: number;
    status: 'completed' | 'error';
    result: 'failed' | null;
    durationMs: number;
    errorMessage: string;
    artifacts: string;
    finishedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE automation_scenario_run_items SET status=?, result=?, duration_ms=?, error_message=?, artifacts=?, finished_at=? WHERE id=?`,
    [input.status, input.result, input.durationMs, input.errorMessage, input.artifacts, input.finishedAt, input.itemId],
  );
}

