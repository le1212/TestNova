/**
 * 自动化定时任务数据访问：任务 CRUD 与调度时钟（领取到期任务、推进下次运行、防堆积）。
 * 运行发起与执行引擎在 automationRuns.ts，场景/环境在 automation.ts。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type { ScheduleKind } from './scenarios.js';

export interface ScheduleRow {
  id: number;
  project_id: number;
  name: string;
  scenario_ids: string;
  environment_name: string;
  continue_on_failure: number;
  enabled: number;
  schedule_kind: ScheduleKind;
  schedule_config: string;
  next_run_at: number | null;
  last_run_at: string | null;
  last_run_id: number | null;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface ScheduleListRow {
  id: number;
  project_id: number;
  name: string;
  scenario_ids: string;
  environment_name: string;
  continue_on_failure: number;
  enabled: number;
  schedule_kind: ScheduleKind;
  schedule_config: string;
  next_run_at: number | null;
  last_run_at: string | null;
  last_run_id: number | null;
  created_at: string;
  updated_at: string;
  creator_name: string | null;
  [key: string]: unknown;
}

/* ---------- 定时任务 ---------- */

export async function listSchedules(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScheduleListRow[]> {
  return database.all<ScheduleListRow>(`
    SELECT s.id, s.project_id, s.name, s.scenario_ids, s.environment_name, s.continue_on_failure, s.enabled,
           s.schedule_kind, s.schedule_config, s.next_run_at, s.last_run_at, s.last_run_id, s.created_at, s.updated_at,
           u.display_name AS creator_name
    FROM automation_schedules s
    LEFT JOIN users u ON u.id=s.created_by_user_id
    WHERE s.project_id=? ORDER BY s.id DESC
  `, [projectId]);
}

/** 列表水合场景名：一次取全项目场景，避免前端按 id 逐个查。 */
export async function listScenarioNames(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; name: string }>> {
  return database.all<{ id: number; name: string }>(
    `SELECT id, name FROM automation_scenarios WHERE project_id=?`,
    [projectId],
  );
}

export async function findScheduleById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScheduleRow | undefined> {
  return database.get<ScheduleRow>(`SELECT * FROM automation_schedules WHERE id=?`, [id]);
}

export async function findScheduleByName(
  projectId: number,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ hit: number } | undefined> {
  return database.get<{ hit: number }>(
    `SELECT 1 AS hit FROM automation_schedules WHERE project_id=? AND name=?`,
    [projectId, name],
  );
}

export async function findScheduleByNameExcludingId(
  projectId: number,
  name: string,
  excludeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM automation_schedules WHERE project_id=? AND name=? AND id<>?`,
    [projectId, name, excludeId],
  );
}

export async function insertSchedule(
  input: {
    projectId: number;
    name: string;
    scenarioIds: string;
    environmentName: string;
    continueOnFailure: number;
    kind: ScheduleKind;
    config: string;
    nextRunAt: number;
    createdByUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT INTO automation_schedules (project_id, name, scenario_ids, environment_name, continue_on_failure, enabled, schedule_kind, schedule_config, next_run_at, created_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    input.projectId, input.name, input.scenarioIds, input.environmentName,
    input.continueOnFailure, 1, input.kind, input.config, input.nextRunAt, input.createdByUserId,
  ]);
  return result.lastInsertRowid;
}

export async function updateSchedule(
  id: number,
  input: {
    name: string;
    scenarioIds: string;
    environmentName: string;
    continueOnFailure: number;
    kind: ScheduleKind;
    config: string;
    nextRunAt: number | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    UPDATE automation_schedules
    SET name=?, scenario_ids=?, environment_name=?, continue_on_failure=?, schedule_kind=?, schedule_config=?, next_run_at=?, updated_at=?
    WHERE id=?
  `, [
    input.name, input.scenarioIds, input.environmentName, input.continueOnFailure,
    input.kind, input.config, input.nextRunAt, input.updatedAt, id,
  ]);
  return result.changes;
}

export async function setScheduleEnabled(
  id: number,
  enabled: number,
  nextRunAt: number | null,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE automation_schedules SET enabled=?, next_run_at=?, updated_at=? WHERE id=?`,
    [enabled, nextRunAt, updatedAt, id],
  );
  return result.changes;
}

export async function deleteSchedule(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM automation_schedules WHERE id=?`, [id]);
  return result.changes;
}


/* ---------- 定时任务调度 ---------- */

export interface DueScheduleRow {
  id: number;
  project_id: number;
  name: string;
  scenario_ids: string;
  environment_name: string;
  continue_on_failure: number;
  schedule_kind: ScheduleKind;
  schedule_config: string;
  next_run_at: number | null;
  last_run_at: string | null;
  created_by_user_id: number | null;
}

export async function listDueSchedules(
  atMs: number,
  database: AsyncQueryable = asyncDb,
): Promise<DueScheduleRow[]> {
  return database.all<DueScheduleRow>(
    `SELECT id, project_id, name, scenario_ids, environment_name, continue_on_failure, schedule_kind, schedule_config, next_run_at, last_run_at, created_by_user_id
     FROM automation_schedules
     WHERE enabled=1 AND next_run_at IS NOT NULL AND next_run_at <= ?
     ORDER BY next_run_at`,
    [atMs],
  );
}

/** 先记账再执行：推进下次执行时刻与上次执行时刻。 */
export async function advanceScheduleClock(
  input: { id: number; nextRunAt: number; lastRunAt: string; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE automation_schedules SET next_run_at=?, last_run_at=?, updated_at=? WHERE id=?`,
    [input.nextRunAt, input.lastRunAt, input.updatedAt, input.id],
  );
}

/** 调度防堆积：同一任务已有 queued/running 运行则本拍跳过。 */
export async function findPendingScheduleRun(
  scheduleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM automation_scenario_runs WHERE schedule_id=? AND status IN ('queued','running') LIMIT 1`,
    [scheduleId],
  );
}

export async function setScheduleLastRun(
  scheduleId: number,
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE automation_schedules SET last_run_id=? WHERE id=?`, [runId, scheduleId]);
}

