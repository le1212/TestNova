/**
 * 自动化测试域数据访问：场景与版本、用例软链接、环境、项目自动化设置与登录态资产。
 * 运行/运行项/定时任务/执行引擎在 automationRuns.ts，避免单文件超限。
 * 只包含 SQL 与行映射，不含业务规则与 HTTP 语义；每个函数最后一个参数可注入连接，
 * 便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import { findEnvironmentByName, type EnvironmentSnapshotRow } from './environments.js';
export { findEnvironmentByName };
export type { EnvironmentSnapshotRow };
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';

export type ScenarioFormat = 'steps' | 'script' | 'api';
export type ScheduleKind = 'daily' | 'weekly' | 'monthly' | 'cron';

export interface ScenarioRow {
  id: number;
  project_id: number;
  name: string;
  description: string;
  format: ScenarioFormat;
  status: string;
  owner_user_id: number | null;
  timeout_ms: number;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

/** 场景列表行：附带最新版本号、负责人、挂接用例数与最近一次执行结果。 */
export interface ScenarioListRow extends ScenarioRow {
  revision_no: number | null;
  owner_name: string | null;
  case_count: number;
  last_result: string | null;
  last_run_at: string | null;
}

export interface ScenarioRevisionRow {
  id: number;
  version_no: number;
  source: string;
  checksum: string;
  created_by_user_id: number | null;
  created_at: string;
}

export interface ScenarioRevisionSummaryRow {
  id: number;
  version_no: number;
  checksum: string;
  created_at: string;
  author_name: string | null;
}

export interface ScenarioRevisionDetailRow {
  id: number;
  version_no: number;
  source: string;
  created_at: string;
}

export interface ScenarioCaseRow {
  case_id: number;
  title: string;
  priority: string;
  status: string;
  created_at: string;
}

export interface CaseScenarioRow {
  id: number;
  name: string;
  format: ScenarioFormat;
  status: string;
  revision_no: number | null;
  last_result: string | null;
}

export interface EnvironmentRow {
  id: number;
  project_id: number;
  name: string;
  base_url: string;
  variables: string;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface EnvironmentDetailRow {
  id: number;
  project_id: number;
  name: string;
  base_url: string;
  variables: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface ProjectAutomationSettingsRow {
  retry_count: number;
  parallel_workers: number;
  session_name: string | null;
  updated_at: string;
  [key: string]: unknown;
}

export interface ProjectAutomationSettingsInputRow {
  retry_count: number;
  parallel_workers: number;
  session_name: string | null;
}

export interface AutomationSessionRow {
  name: string;
  origins_count: number;
  created_at: string;
  updated_at: string;
}

/* ---------- 场景与版本 ---------- */

export async function findScenarioById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRow | undefined> {
  return database.get<ScenarioRow>(
    `SELECT id, project_id, name, description, format, status, owner_user_id, timeout_ms, created_at, updated_at FROM automation_scenarios WHERE id=?`,
    [id],
  );
}

/** 场景列表：状态/格式/关键字过滤 + 最新版本、负责人、挂接用例数与最近执行结果。 */
export async function listScenarios(
  input: { projectId: number; status: string; format?: string; keyword?: string },
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioListRow[]> {
  const clauses = ['s.project_id=?', 's.status=?'];
  const params: SqlParam[] = [input.projectId, input.status];
  if (input.format === 'steps' || input.format === 'script' || input.format === 'api') {
    clauses.push('s.format=?');
    params.push(input.format);
  }
  if (input.keyword) {
    clauses.push('s.name LIKE ?');
    params.push(`%${input.keyword}%`);
  }
  return database.all<ScenarioListRow>(`
    SELECT s.*, r.version_no AS revision_no,
      u.display_name AS owner_name,
      (SELECT COUNT(*) FROM automation_case_links l JOIN cases c ON c.id=l.case_id AND c.deleted_at IS NULL WHERE l.scenario_id=s.id) AS case_count,
      (SELECT i.result FROM automation_scenario_run_items i WHERE i.scenario_id=s.id AND i.result IS NOT NULL ORDER BY i.id DESC LIMIT 1) AS last_result,
      (SELECT i.finished_at FROM automation_scenario_run_items i WHERE i.scenario_id=s.id AND i.result IS NOT NULL ORDER BY i.id DESC LIMIT 1) AS last_run_at
    FROM automation_scenarios s
    LEFT JOIN automation_scenario_revisions r ON r.id=(SELECT id FROM automation_scenario_revisions WHERE scenario_id=s.id ORDER BY version_no DESC LIMIT 1)
    LEFT JOIN users u ON u.id=s.owner_user_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY s.updated_at DESC, s.id DESC
  `, params);
}

export async function insertScenario(
  input: {
    projectId: number;
    name: string;
    description: string;
    format: ScenarioFormat;
    ownerUserId: number | null;
    timeoutMs: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO automation_scenarios (project_id, name, description, format, owner_user_id, timeout_ms) VALUES (?, ?, ?, ?, ?, ?)`,
    [input.projectId, input.name, input.description, input.format, input.ownerUserId, input.timeoutMs],
  );
  return result.lastInsertRowid;
}

export async function updateScenario(
  id: number,
  input: { name: string; description: string; status: string; timeoutMs: number; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE automation_scenarios SET name=?, description=?, status=?, timeout_ms=?, updated_at=? WHERE id=?`,
    [input.name, input.description, input.status, input.timeoutMs, input.updatedAt, id],
  );
  return result.changes;
}

export async function retireScenario(
  id: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE automation_scenarios SET status='retired', updated_at=? WHERE id=?`,
    [updatedAt, id],
  );
  return result.changes;
}

export async function touchScenario(
  id: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE automation_scenarios SET updated_at=? WHERE id=?`,
    [updatedAt, id],
  );
  return result.changes;
}

/** 最新场景版本；异步/同步两种调用形态共用同一 SQL，避免复制式搬迁。 */
const LATEST_SCENARIO_REVISION_SQL =
  `SELECT id, version_no, source, checksum, created_by_user_id, created_at FROM automation_scenario_revisions WHERE scenario_id=? ORDER BY version_no DESC LIMIT 1`;

export async function findLatestScenarioRevision(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRevisionRow | undefined> {
  return database.get<ScenarioRevisionRow>(LATEST_SCENARIO_REVISION_SQL, [scenarioId]);
}


export async function findScenarioRevisionByVersion(
  scenarioId: number,
  versionNo: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRevisionRow | undefined> {
  return database.get<ScenarioRevisionRow>(
    `SELECT id, version_no, source, checksum, created_by_user_id, created_at FROM automation_scenario_revisions WHERE scenario_id=? AND version_no=?`,
    [scenarioId, versionNo],
  );
}

export async function insertScenarioRevision(
  input: { scenarioId: number; versionNo: number; source: string; checksum: string; createdByUserId: number | null },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO automation_scenario_revisions (scenario_id, version_no, source, checksum, created_by_user_id) VALUES (?, ?, ?, ?, ?)`,
    [input.scenarioId, input.versionNo, input.source, input.checksum, input.createdByUserId],
  );
  return result.lastInsertRowid;
}

export async function listScenarioRevisions(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRevisionSummaryRow[]> {
  return database.all<ScenarioRevisionSummaryRow>(`
    SELECT rv.id, rv.version_no, rv.checksum, rv.created_at, u.display_name AS author_name
    FROM automation_scenario_revisions rv LEFT JOIN users u ON u.id=rv.created_by_user_id
    WHERE rv.scenario_id=? ORDER BY rv.version_no DESC
  `, [scenarioId]);
}

export async function findScenarioRevisionDetail(
  scenarioId: number,
  revisionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRevisionDetailRow | undefined> {
  return database.get<ScenarioRevisionDetailRow>(
    `SELECT id, version_no, source, created_at FROM automation_scenario_revisions WHERE scenario_id=? AND id=?`,
    [scenarioId, revisionId],
  );
}

/* ---------- 用例软链接 ---------- */

export async function listScenarioCases(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioCaseRow[]> {
  return database.all<ScenarioCaseRow>(`
    SELECT l.case_id, c.title, c.priority, c.status, l.created_at
    FROM automation_case_links l
    JOIN cases c ON c.id=l.case_id AND c.deleted_at IS NULL
    WHERE l.scenario_id=? ORDER BY c.id DESC
  `, [scenarioId]);
}

export async function findCaseProjectId(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return database.get<{ project_id: number }>(
    `SELECT project_id FROM cases WHERE id=? AND deleted_at IS NULL`,
    [caseId],
  );
}

export async function insertScenarioCaseLink(
  input: { caseId: number; scenarioId: number; createdByUserId: number | null },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT OR IGNORE INTO automation_case_links (case_id, scenario_id, created_by_user_id) VALUES (?, ?, ?)`,
    [input.caseId, input.scenarioId, input.createdByUserId],
  );
  return result.changes;
}

export async function deleteScenarioCaseLink(
  scenarioId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM automation_case_links WHERE scenario_id=? AND case_id=?`,
    [scenarioId, caseId],
  );
  return result.changes;
}

/** 用例视角的关联场景列表（用例详情/编辑页使用）。 */
export async function listCaseScenarios(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseScenarioRow[]> {
  return database.all<CaseScenarioRow>(`
    SELECT s.id, s.name, s.format, s.status, r.version_no AS revision_no,
      (SELECT i.result FROM automation_scenario_run_items i WHERE i.scenario_id=s.id AND i.result IS NOT NULL ORDER BY i.id DESC LIMIT 1) AS last_result
    FROM automation_case_links l
    JOIN automation_scenarios s ON s.id=l.scenario_id
    LEFT JOIN automation_scenario_revisions r ON r.id=(SELECT id FROM automation_scenario_revisions WHERE scenario_id=s.id ORDER BY version_no DESC LIMIT 1)
    WHERE l.case_id=? ORDER BY s.name
  `, [caseId]);
}

export async function countActiveScenariosByIds(
  projectId: number,
  scenarioIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!scenarioIds.length) return 0;
  const placeholders = scenarioIds.map(() => '?').join(',');
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM automation_scenarios WHERE project_id=? AND status='active' AND id IN (${placeholders})`,
    [projectId, ...scenarioIds],
  );
  return Number(row?.n || 0);
}

/** 环境可用性：显式环境名按名匹配，缺省取项目第一个已配置基础地址的环境。 */
export async function findEnvironmentWithBaseUrl(
  projectId: number,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return name
    ? database.get<{ id: number }>(
      `SELECT id FROM automation_environments WHERE project_id=? AND name=? AND base_url<>''`,
      [projectId, name],
    )
    : database.get<{ id: number }>(
      `SELECT id FROM automation_environments WHERE project_id=? AND base_url<>'' ORDER BY id LIMIT 1`,
      [projectId],
    );
}
/* ---------- 环境 ---------- */

export async function listEnvironments(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<EnvironmentRow[]> {
  return database.all<EnvironmentRow>(
    `SELECT id, project_id, name, base_url, variables, created_at, updated_at FROM automation_environments WHERE project_id=? ORDER BY name`,
    [projectId],
  );
}

/** 按 (project_id, name) upsert：同名覆盖基础地址与变量。 */
export async function upsertEnvironment(
  input: { projectId: number; name: string; baseUrl: string; variables: string; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO automation_environments(project_id,name,base_url,variables,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(project_id,name) DO UPDATE SET base_url=excluded.base_url,variables=excluded.variables,updated_at=excluded.updated_at`,
    [input.projectId, input.name, input.baseUrl, input.variables, input.updatedAt],
  );
}

export async function findEnvironmentById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<EnvironmentRow | undefined> {
  return database.get<EnvironmentRow>(`SELECT * FROM automation_environments WHERE id=?`, [id]);
}

export async function findEnvironmentDetailById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<EnvironmentDetailRow | undefined> {
  return database.get<EnvironmentDetailRow>(
    `SELECT id,project_id,name,base_url,variables,updated_at FROM automation_environments WHERE id=?`,
    [id],
  );
}

export async function findEnvironmentSnapshotById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<EnvironmentSnapshotRow | undefined> {
  return database.get<EnvironmentSnapshotRow>(
    `SELECT id, project_id, name, base_url, variables, created_at, updated_at FROM automation_environments WHERE id=?`,
    [id],
  );
}

export async function findEnvironmentProjectId(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return database.get<{ project_id: number }>(
    `SELECT project_id FROM automation_environments WHERE id=?`,
    [id],
  );
}

export async function updateEnvironment(
  id: number,
  input: { name: string; baseUrl: string; variables: string; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE automation_environments SET name=?, base_url=?, variables=?, updated_at=? WHERE id=?`,
    [input.name, input.baseUrl, input.variables, input.updatedAt, id],
  );
  return result.changes;
}

export async function deleteEnvironment(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM automation_environments WHERE id=?`, [id]);
  return result.changes;
}

/* ---------- 项目存在性与自动化设置 ---------- */

export async function findProjectId(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(`SELECT id FROM projects WHERE id = ?`, [projectId]);
}

export async function findProjectAutomationSettings(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectAutomationSettingsRow | undefined> {
  return database.get<ProjectAutomationSettingsRow>(
    `SELECT retry_count, parallel_workers, session_name, updated_at FROM project_automation_settings WHERE project_id=?`,
    [projectId],
  );
}

export async function findProjectAutomationSettingsInputs(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectAutomationSettingsInputRow | undefined> {
  return database.get<ProjectAutomationSettingsInputRow>(
    `SELECT retry_count, parallel_workers, session_name FROM project_automation_settings WHERE project_id=?`,
    [projectId],
  );
}

export async function upsertProjectAutomationSettings(
  input: {
    projectId: number;
    retryCount: number;
    parallelWorkers: number;
    sessionName: string | null;
    updatedByUserId: number | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO project_automation_settings(project_id,retry_count,parallel_workers,session_name,updated_by_user_id,updated_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET retry_count=excluded.retry_count, parallel_workers=excluded.parallel_workers, session_name=excluded.session_name, updated_by_user_id=excluded.updated_by_user_id, updated_at=excluded.updated_at`,
    [input.projectId, input.retryCount, input.parallelWorkers, input.sessionName, input.updatedByUserId, input.updatedAt],
  );
}

/* ---------- 登录态资产 ---------- */

export async function listAutomationSessions(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AutomationSessionRow[]> {
  return database.all<AutomationSessionRow>(
    `SELECT name, origins_count, created_at, updated_at FROM automation_sessions WHERE project_id=? ORDER BY updated_at DESC`,
    [projectId],
  );
}

export async function deleteAutomationSession(
  projectId: number,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM automation_sessions WHERE project_id=? AND name=?`,
    [projectId, name],
  );
  return result.changes;
}

/** 读取项目默认登录态的加密存储值（session_name 由 project_automation_settings 指定）。 */
export async function findAutomationSessionStorageState(
  projectId: number,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ storage_state: string } | undefined> {
  return database.get<{ storage_state: string }>(
    `SELECT storage_state FROM automation_sessions WHERE project_id=? AND name=?`,
    [projectId, name],
  );
}

/** 脚本 session.save()：按 (project_id, name) upsert 登录态资产。 */
export async function upsertAutomationSession(
  input: { projectId: number | null; name: string; storageState: string; originsCount: number },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO automation_sessions (project_id, name, storage_state, origins_count) VALUES (?, ?, ?, ?)
        ON CONFLICT(project_id, name) DO UPDATE SET storage_state=excluded.storage_state, origins_count=excluded.origins_count, updated_at=datetime('now','localtime')`,
    [input.projectId, input.name, input.storageState, input.originsCount],
  );
}

