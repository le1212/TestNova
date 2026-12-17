/** 性能测试数据访问：场景与运行记录的 SQL 与行映射。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { cutoffFromSqliteModifier } from '../db/time.js';

export interface PerformanceScenarioRow {
  id: number;
  project_id: number;
  name: string;
  script: string;
  options_json: string;
  description: string;
  status: string;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface PerformanceRunRow {
  id: number;
  scenario_id: number | null;
  scenario_name?: string | null;
  project_id: number;
  status: string;
  exit_code: number | null;
  duration_ms: number | null;
  summary_json: string;
  series_json: string;
  thresholds_ok: number | null;
  error: string | null;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
}

const SCENARIO_SELECT = 'id, project_id, name, script, options_json, description, status, created_by_user_id, created_at, updated_at';

export async function findScenarioById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<PerformanceScenarioRow | undefined> {
  return database.get<PerformanceScenarioRow>(`SELECT ${SCENARIO_SELECT} FROM performance_scenarios WHERE id = ?`, [id]);
}

export async function listActiveScenarios(
  projectId: number,
  keyword?: string,
  database: AsyncQueryable = asyncDb,
): Promise<PerformanceScenarioRow[]> {
  return keyword
    ? database.all<PerformanceScenarioRow>(
      `SELECT ${SCENARIO_SELECT} FROM performance_scenarios WHERE project_id = ? AND status = 'active' AND name LIKE ? ORDER BY updated_at DESC`,
      [projectId, `%${keyword}%`],
    )
    : database.all<PerformanceScenarioRow>(
      `SELECT ${SCENARIO_SELECT} FROM performance_scenarios WHERE project_id = ? AND status = 'active' ORDER BY updated_at DESC`,
      [projectId],
    );
}

export async function findActiveScenarioByName(
  projectId: number,
  name: string,
  excludeId?: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return excludeId
    ? database.get<{ id: number }>(
      `SELECT id FROM performance_scenarios WHERE project_id = ? AND name = ? AND status = 'active' AND id != ?`,
      [projectId, name, excludeId],
    )
    : database.get<{ id: number }>(
      `SELECT id FROM performance_scenarios WHERE project_id = ? AND name = ? AND status = 'active'`,
      [projectId, name],
    );
}

export async function insertScenario(
  input: { projectId: number; name: string; script: string; optionsJson: string; description: string; userId: number },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO performance_scenarios(project_id, name, script, options_json, description, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?)`,
    [input.projectId, input.name, input.script, input.optionsJson, input.description, input.userId],
  );
  return result.lastInsertRowid;
}

export async function updateScenario(
  id: number,
  input: { name: string; script: string; optionsJson: string; description: string; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE performance_scenarios SET name = ?, script = ?, options_json = ?, description = ?, updated_at = ? WHERE id = ?`,
    [input.name, input.script, input.optionsJson, input.description, input.updatedAt, id],
  );
}

export async function retireScenario(id: number, updatedAt: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE performance_scenarios SET status = 'retired', updated_at = ? WHERE id = ?`, [updatedAt, id]);
}

export async function insertRun(
  scenarioId: number,
  projectId: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO performance_runs(scenario_id, project_id, created_by_user_id) VALUES (?, ?, ?)`,
    [scenarioId, projectId, userId],
  );
  return result.lastInsertRowid;
}

export async function findRunById(id: number, database: AsyncQueryable = asyncDb): Promise<PerformanceRunRow | undefined> {
  return database.get<PerformanceRunRow>(
    `SELECT r.id, r.scenario_id, s.name AS scenario_name, r.project_id, r.status, r.exit_code, r.duration_ms,
            r.summary_json, r.series_json, r.thresholds_ok, r.error, r.created_by_user_id, r.created_at, r.updated_at
     FROM performance_runs r LEFT JOIN performance_scenarios s ON s.id = r.scenario_id WHERE r.id = ?`,
    [id],
  );
}

export async function listRuns(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT r.id, r.scenario_id, r.project_id, r.status, r.exit_code, r.duration_ms, r.thresholds_ok, r.error, r.created_by_user_id, r.created_at, r.updated_at, s.name AS scenario_name
     FROM performance_runs r LEFT JOIN performance_scenarios s ON s.id = r.scenario_id
     WHERE r.project_id = ? ORDER BY r.created_at DESC LIMIT ?`,
    [projectId, limit],
  );
}

export interface PerformanceRunStats {
  /** 项目全量运行数（不是列表窗口条数） */
  total: number;
  running: number;
  /** 异常/未达标：失败、异常终止，或非运行中/已取消但阈值判定为 0 */
  failed: number;
}

/** 项目运行聚合：KPI 用全量口径，避免只统计最近 50 条窗口。 */
export async function getRunStats(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PerformanceRunStats> {
  const row = await database.get<Record<string, unknown>>(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running,
            SUM(CASE WHEN status IN ('failed', 'error')
                       OR (status NOT IN ('running', 'canceled') AND thresholds_ok = 0)
                     THEN 1 ELSE 0 END) AS failed
     FROM performance_runs WHERE project_id = ?`,
    [projectId],
  );
  return {
    total: Number(row?.total || 0),
    running: Number(row?.running || 0),
    failed: Number(row?.failed || 0),
  };
}

/** 每个场景的最近一次运行：场景卡片不受列表窗口限制（超过 50 条历史也不误判为空）。 */
export async function listLatestRunsByScenario(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT r.id, r.scenario_id, r.project_id, r.status, r.exit_code, r.duration_ms, r.thresholds_ok, r.error, r.created_by_user_id, r.created_at, r.updated_at, s.name AS scenario_name
     FROM performance_runs r
     JOIN (
       SELECT scenario_id, MAX(id) AS latest_id
       FROM performance_runs
       WHERE project_id = ? AND scenario_id IS NOT NULL
       GROUP BY scenario_id
     ) latest ON latest.latest_id = r.id
     LEFT JOIN performance_scenarios s ON s.id = r.scenario_id`,
    [projectId],
  );
}

export async function findPreviousRun(
  scenarioId: number,
  beforeCreatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; created_at: string; summary_json: string } | undefined> {
  return database.get<{ id: number; created_at: string; summary_json: string }>(
    `SELECT id, created_at, summary_json FROM performance_runs
     WHERE scenario_id = ? AND status IN ('passed', 'failed') AND created_at < ? ORDER BY created_at DESC LIMIT 1`,
    [scenarioId, beforeCreatedAt],
  );
}

export async function listRunHistory(
  scenarioId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; created_at: string; summary_json: string }>> {
  return database.all<{ id: number; created_at: string; summary_json: string }>(
    `SELECT id, created_at, summary_json FROM performance_runs
     WHERE scenario_id = ? AND status IN ('passed', 'failed') ORDER BY created_at DESC LIMIT ?`,
    [scenarioId, limit],
  );
}

export interface RunSettlement {
  runId: number;
  status: string;
  exitCode?: number | null;
  durationMs?: number | null;
  summaryJson?: string | null;
  seriesJson?: string | null;
  thresholdsOk?: number | null;
  error?: string | null;
  updatedAt: string;
}

/** 仅 running 行可被终态更新（对齐 finishRow 竞争守卫）。返回受影响行数。 */
export async function settleRunningRun(
  input: RunSettlement,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE performance_runs SET status = ?, exit_code = COALESCE(?, exit_code), duration_ms = COALESCE(?, duration_ms), summary_json = COALESCE(?, summary_json), series_json = COALESCE(?, series_json), thresholds_ok = COALESCE(?, thresholds_ok), error = ?, updated_at = ? WHERE id = ? AND status = 'running'`,
    [
      input.status,
      input.exitCode ?? null,
      input.durationMs ?? null,
      input.summaryJson ?? null,
      input.seriesJson ?? null,
      input.thresholdsOk ?? null,
      input.error ?? null,
      input.updatedAt,
      input.runId,
    ],
  );
  return Number(result.changes);
}

/** 心跳续期：只更新仍处于 running 的行。 */
export async function updateRunHeartbeat(
  runId: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE performance_runs SET updated_at = ? WHERE id = ? AND status = 'running'`, [updatedAt, runId]);
}

/** 服务重启后的 stale 收敛候选：running 且心跳早于 N 分钟前。 */
export async function listStaleRunningRunIds(
  staleMinutes: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number }>> {
  return database.all<{ id: number }>(
    `SELECT id FROM performance_runs WHERE status = 'running' AND updated_at < ?`,
    [cutoffFromSqliteModifier(`-${staleMinutes} minutes`)],
  );
}
