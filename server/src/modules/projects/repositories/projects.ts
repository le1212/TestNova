import { DELETE_PROJECT_MEMBER_SQL } from './projectMembers.js';
import type { ProjectRow } from './projectCrud.js';
import type { LatestVersionRow, RoundRow, VersionSummaryRow } from './projectTypes.js';

export type { LatestVersionRow, RoundRow, VersionSummaryRow } from './projectTypes.js';

export {
  type ProjectRow,
  deleteProjectById,
  findProjectById,
  updateProjectEndpoint,
  updateProjectInfo,
  updateProjectStatus,
} from './projectCrud.js';
export {
  type AssignableUserRow,
  deleteProjectMember,
  listAssignableUsers,
  listProjectMemberRoles,
  listProjectScopeRoles,
  type ProjectMemberRoleRow,
  type ProjectScopeRoleRow,
} from './projectMembers.js';
export {
  emptyLatestRoundStats,
  findLatestVersionWithRound,
  getLatestRoundPanel,
  type LatestRoundPanelRow,
  type LatestRoundStats,
  type LatestVersionWithRoundRow,
  splitLatestVersionRound,
} from './projectOverview.js';
export {
  type BusinessDomainRow,
  deleteProjectEndpoint,
  detachDomainsFromEndpoint,
  type EndpointRefRow,
  type EndpointReferenceSource,
  findEndpointReferenceLabels,
  findProjectEndpointById,
  insertBusinessDomain,
  insertProjectEndpoint,
  listBusinessDomains,
  listProjectEndpoints,
  listRoundsWithEndpointScopes,
  type ProjectEndpointRow,
  updateRoundScopeEndpoints,
} from './projectEndpoints.js';

/**
 * 项目域数据访问：项目列表/详情/概览聚合、端与业务域、成员、模块与统计。
 * 只包含 SQL 与行映射，不含业务规则与 HTTP 语义；每个函数最后一个参数可注入连接，
 * 便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ProjectListRow extends ProjectRow {
  case_count: number;
  version_count: number;
  module_count: number;
  last_executed_at: string | null;
  my_role_codes: string | null;
  /** 当前用户在该项目的权限码集合（逗号分隔），供前端 can() 判断；系统管理员由前端直通。 */
  my_permissions: string | null;
}

export interface ModuleRow {
  id: number;
  project_id: number;
  name: string;
  code: string | null;
  sort: number;
  parent_id: number | null;
  [_key: string]: unknown;
}

export interface RecentVersionRow extends VersionSummaryRow {
  case_count: number;
  exec_count: number;
}

export interface LatestRoundStatsRow {
  total: number;
  executed: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
}

export interface UnexecutedCaseRow {
  id: number;
  external_id: string | null;
  title: string;
  priority: string;
  module_name: string | null;
}

export interface RiskCaseRow {
  id: number;
  external_id: string | null;
  title: string;
  priority: string;
  result: string;
  executed_at: string;
  version_name: string;
  round_name: string;
}

export interface RequirementWorkRow {
  id: number;
  title: string;
  priority: string | null;
  status: string;
  requirement_id: number;
  requirement_name: string;
}

export interface ModuleStatsRow {
  module_id: number | null;
  module_name: string;
  total: number;
  executed: number;
  passed: number;
  failed: number;
}

export interface RecentActivityRow {
  id: number;
  round_id: number | null;
  executed_at: string;
  result: string;
  executor: string | null;
  execution_mode: string | null;
  case_id: number;
  external_id: string | null;
  title: string;
  version_name: string | null;
  round_name: string | null;
}

export interface BurndownRow {
  id: number;
  round_name: string;
  total: number;
  executed: number;
}

export interface DefectTrendRow {
  date: string;
  created: number;
  resolved: number;
}

export interface DefectSeverityRow {
  severity: string;
  count: number;
}

export interface TopDefectModuleRow {
  module_name: string;
  module_id: number | null;
  defect_count: number;
}

/** 项目范围内可分配角色：内置项目角色 + 启用中的自定义项目角色。 */
export async function listModulesByProjectId(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ModuleRow[]> {
  return database.all<ModuleRow>(`SELECT * FROM modules WHERE project_id = ? ORDER BY sort, id`, [projectId]);
}

export async function deleteModuleById(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM modules WHERE id = ?`, [id]);
  return result.changes;
}

export async function countProjectCases(projectId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM cases WHERE project_id = ? AND deleted_at IS NULL`,
    [projectId],
  );
  return Number(row?.n || 0);
}

export async function countProjectVersions(projectId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM versions WHERE project_id = ?`,
    [projectId],
  );
  return Number(row?.n || 0);
}

export async function countProjectModules(projectId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM modules WHERE project_id = ?`,
    [projectId],
  );
  return Number(row?.n || 0);
}

export async function listRecentVersions(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<RecentVersionRow[]> {
  return database.all<RecentVersionRow>(`SELECT v.*, (SELECT COUNT(*) FROM version_cases vc WHERE vc.version_id = v.id) AS case_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id IN (SELECT id FROM rounds WHERE version_id = v.id)) AS exec_count
       FROM versions v WHERE v.project_id = ? ORDER BY v.created_at DESC LIMIT ?`, [projectId, limit]);
}

export async function findLatestVersion(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<LatestVersionRow | undefined> {
  return database.get<LatestVersionRow>(`SELECT v.*,
      (SELECT COUNT(*) FROM version_cases vc JOIN cases cx ON cx.id = vc.case_id WHERE vc.version_id = v.id AND cx.deleted_at IS NULL) AS case_count,
      (SELECT r.id FROM rounds r WHERE r.version_id = v.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS latest_round_id,
      (SELECT r.name FROM rounds r WHERE r.version_id = v.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS latest_round_name
     FROM versions v WHERE v.project_id = ? ORDER BY v.created_at DESC, v.id DESC LIMIT 1`, [projectId]);
}

export async function findRoundById(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RoundRow | undefined> {
  return database.get<RoundRow>(`SELECT * FROM rounds WHERE id = ?`, [roundId]);
}

/** 本轮统计：同一个用例可重复执行，按用例取最新一条记录。 */
export async function getLatestRoundStats(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<LatestRoundStatsRow> {
  const row = await database.get<LatestRoundStatsRow>(`WITH latest_records AS (
         SELECT er.* FROM exec_records er
         JOIN (
           SELECT case_id, MAX(id) AS id
           FROM exec_records WHERE round_id = ? GROUP BY case_id
         ) newest ON newest.id = er.id
       )
       SELECT
         COUNT(rc.case_id) AS total,
         COUNT(lr.case_id) AS executed,
         COALESCE(SUM(CASE WHEN lr.result = 'passed' THEN 1 ELSE 0 END), 0) AS passed,
         COALESCE(SUM(CASE WHEN lr.result = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
         COALESCE(SUM(CASE WHEN lr.result = 'blocked' THEN 1 ELSE 0 END), 0) AS blocked,
         COALESCE(SUM(CASE WHEN lr.result = 'skipped' THEN 1 ELSE 0 END), 0) AS skipped
       FROM round_cases rc
       LEFT JOIN latest_records lr ON lr.case_id = rc.case_id
       WHERE rc.round_id = ?`, [roundId, roundId]);
  return row || { total: 0, executed: 0, passed: 0, failed: 0, blocked: 0, skipped: 0 };
}

export async function listUnexecutedCases(
  roundId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<UnexecutedCaseRow[]> {
  return database.all<UnexecutedCaseRow>(`SELECT c.id, c.external_id, c.title, c.priority, m.name AS module_name
       FROM round_cases rc JOIN cases c ON c.id = rc.case_id
       LEFT JOIN modules m ON m.id = c.module_id
       WHERE rc.round_id = ? AND c.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM exec_records er WHERE er.round_id = rc.round_id AND er.case_id = rc.case_id)
       ORDER BY CASE c.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END, c.id
       LIMIT ?`, [roundId, limit]);
}

export async function listRiskCases(
  projectId: number,
  roundId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<RiskCaseRow[]> {
  return database.all<RiskCaseRow>(`WITH latest_records AS (
         SELECT er.* FROM exec_records er
         JOIN (SELECT case_id, MAX(id) AS id FROM exec_records WHERE round_id = ? GROUP BY case_id) newest ON newest.id = er.id
       )
       SELECT c.id, c.external_id, c.title, c.priority, lr.result, lr.executed_at, v.name AS version_name, r.name AS round_name
       FROM latest_records lr JOIN cases c ON c.id = lr.case_id
       JOIN rounds r ON r.id = lr.round_id JOIN versions v ON v.id = r.version_id
       WHERE c.project_id = ? AND c.deleted_at IS NULL AND lr.result IN ('failed', 'blocked') AND c.priority IN ('P0', 'P1')
       ORDER BY CASE c.priority WHEN 'P0' THEN 0 ELSE 1 END, lr.executed_at DESC LIMIT ?`, [roundId, projectId, limit]);
}

export async function listPendingRequirementPoints(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementWorkRow[]> {
  return database.all<RequirementWorkRow>(`SELECT p.id, p.title, p.priority, p.status, p.requirement_id, r.name AS requirement_name
     FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
     WHERE r.project_id = ? AND p.status IN ('open', 'clarifying')
     ORDER BY CASE p.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, p.updated_at DESC LIMIT ?`, [projectId, limit]);
}

/**
 * 零覆盖需求点：无点级专项用例挂接。
 * 口径与 services/pointCoverage.ts 的 pointCaseExistsSql 一致（E2E 用例不计入点级覆盖）；
 * 该谓词是 SQL 片段，按分层规则留在数据访问层。
 */
export async function listUncoveredRequirementPoints(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementWorkRow[]> {
  return database.all<RequirementWorkRow>(`SELECT p.id, p.title, p.priority, p.status, p.requirement_id, r.name AS requirement_name
     FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
     WHERE r.project_id = ?
       AND NOT EXISTS (SELECT 1 FROM cases c WHERE c.requirement_point_id = p.id AND c.deleted_at IS NULL AND c.scenario_id IS NULL)
     ORDER BY CASE p.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, p.updated_at DESC LIMIT ?`, [projectId, limit]);
}

export async function listModuleExecutionStats(
  roundId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<ModuleStatsRow[]> {
  return database.all<ModuleStatsRow>(`WITH latest_records AS (
         SELECT er.* FROM exec_records er
         JOIN (SELECT case_id, MAX(id) AS id FROM exec_records WHERE round_id = ? GROUP BY case_id) newest ON newest.id = er.id
       )
       SELECT c.module_id, COALESCE(m.name, '未分类') AS module_name,
         COUNT(rc.case_id) AS total, COUNT(lr.case_id) AS executed,
         COALESCE(SUM(CASE WHEN lr.result = 'passed' THEN 1 ELSE 0 END), 0) AS passed,
         COALESCE(SUM(CASE WHEN lr.result = 'failed' THEN 1 ELSE 0 END), 0) AS failed
       FROM round_cases rc JOIN cases c ON c.id = rc.case_id
       LEFT JOIN modules m ON m.id = c.module_id LEFT JOIN latest_records lr ON lr.case_id = rc.case_id
       WHERE rc.round_id = ? AND c.deleted_at IS NULL
       GROUP BY c.module_id, COALESCE(m.name, '未分类') ORDER BY failed DESC, total DESC LIMIT ?`, [roundId, roundId, limit]);
}

export async function listRecentActivity(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<RecentActivityRow[]> {
  return database.all<RecentActivityRow>(`SELECT er.id, er.round_id, er.executed_at, er.result, er.executor, er.execution_mode, c.id AS case_id, c.external_id, c.title,
       v.name AS version_name, r.name AS round_name
     FROM exec_records er JOIN cases c ON c.id = er.case_id
     LEFT JOIN versions v ON v.id = er.version_id LEFT JOIN rounds r ON r.id = er.round_id
     WHERE c.project_id = ? AND c.deleted_at IS NULL
     ORDER BY er.executed_at DESC, er.id DESC LIMIT ?`, [projectId, limit]);
}

export async function listVersionBurndown(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<BurndownRow[]> {
  return database.all<BurndownRow>(`SELECT r.id, r.name AS round_name,
        (SELECT COUNT(*) FROM round_cases WHERE round_id = r.id) AS total,
        (SELECT COUNT(DISTINCT case_id) FROM exec_records WHERE round_id = r.id) AS executed
       FROM rounds r
       WHERE r.version_id = ?
       ORDER BY r.created_at, r.id`, [versionId]);
}

export async function listDefectTrend(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DefectTrendRow[]> {
  return database.all<DefectTrendRow>(`WITH RECURSIVE dates(date) AS (
       SELECT date('now', '-13 days')
       UNION ALL
       SELECT date(date, '+1 day') FROM dates WHERE date < date('now')
     )
     SELECT d.date,
       COALESCE(created.count, 0) AS created,
       COALESCE(resolved.count, 0) AS resolved
     FROM dates d
     LEFT JOIN (
       SELECT date(created_at) AS date, COUNT(*) AS count
       FROM defects
       WHERE project_id = ? AND created_at >= date('now', '-13 days')
       GROUP BY date(created_at)
     ) created ON created.date = d.date
     LEFT JOIN (
       SELECT date(resolved_at) AS date, COUNT(*) AS count
       FROM defects
       WHERE project_id = ? AND resolved_at >= date('now', '-13 days') AND resolved_at IS NOT NULL
       GROUP BY date(resolved_at)
     ) resolved ON resolved.date = d.date
     ORDER BY d.date`, [projectId, projectId]);
}

export async function listDefectSeverityCounts(
  projectId: number,
  statuses: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<DefectSeverityRow[]> {
  const openList = statuses.map(() => '?').join(',');
  return database.all<DefectSeverityRow>(`SELECT severity, COUNT(*) AS count
     FROM defects
     WHERE project_id = ? AND status IN (${openList})
     GROUP BY severity`, [projectId, ...statuses]);
}

export async function listTopDefectModules(
  projectId: number,
  statuses: readonly string[],
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<TopDefectModuleRow[]> {
  const openList = statuses.map(() => '?').join(',');
  return database.all<TopDefectModuleRow>(`SELECT COALESCE(m.name, '未分类') AS module_name, c.module_id AS module_id, COUNT(DISTINCT d.id) AS defect_count
     FROM defects d
     JOIN defect_cases dc ON dc.defect_id = d.id
     JOIN cases c ON c.id = dc.case_id AND c.deleted_at IS NULL
     LEFT JOIN modules m ON m.id = c.module_id
     WHERE d.project_id = ? AND d.status IN (${openList})
     GROUP BY c.module_id, COALESCE(m.name, '未分类')
     ORDER BY defect_count DESC
     LIMIT ?`, [projectId, ...statuses, limit]);
}

export async function averageDefectResolutionHours(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ avg_hours: number | null }>(`SELECT AVG((julianday(resolved_at) - julianday(created_at)) * 24) AS avg_hours
     FROM defects
     WHERE project_id = ? AND resolved_at IS NOT NULL AND status NOT IN ('invalid', 'duplicate')`, [projectId]);
  return row?.avg_hours ? Math.round(Number(row.avg_hours) * 10) / 10 : 0;
}

/* ---------- 项目创建/成员 ---------- */

export interface ProjectNameRow {
  name: string;
}

export interface UserStatusRow {
  id: number;
  status: string;
}

export interface RoleIdCodeRow {
  id: number;
  code: string;
}

export async function insertProject(
  input: { name: string; code: string; description: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO projects (name, code, description) VALUES (?, ?, ?)`,
    [input.name, input.code, input.description],
  );
  return Number(result.lastInsertRowid);
}

export async function insertProjectEndpointWithSort(
  projectId: number,
  endpointKey: string,
  name: string,
  sort: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO project_endpoints (project_id, endpoint_key, name, sort) VALUES (?, ?, ?, ?)`,
    [projectId, endpointKey, name, sort],
  );
}

export async function insertDefaultBusinessDomain(
  input: { projectId: number; name: string; code: string; sort: number; endpointKey: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO business_domains (project_id, name, code, endpoint_id, sort)
     SELECT ?, ?, ?, id, ? FROM project_endpoints WHERE project_id = ? AND endpoint_key = ?`,
    [input.projectId, input.name, input.code, input.sort, input.projectId, input.endpointKey],
  );
}

export async function findProjectAdminRoleId(
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(`SELECT id FROM roles WHERE code = 'project_admin'`);
}

export async function insertProjectMemberRole(
  projectId: number,
  userId: number,
  roleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO project_members (project_id, user_id, role_id) VALUES (?, ?, ?)`,
    [projectId, userId, roleId],
  );
}

export async function findProjectMemberExists(
  projectId: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ one: number } | undefined> {
  return database.get<{ one: number }>(
    `SELECT 1 AS one FROM project_members WHERE project_id = ? AND user_id = ?`,
    [projectId, userId],
  );
}

export async function listEnabledProjectRoles(
  database: AsyncQueryable = asyncDb,
): Promise<RoleIdCodeRow[]> {
  return database.all<RoleIdCodeRow>(`SELECT id, code FROM roles WHERE scope = 'project' AND enabled = 1`);
}

/** 用户担任组织管理员的组织 id（组织表缺失时由调用方兜底）。 */
export async function listOrgAdminOrgIds(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ org_id: number }>(
    `SELECT om.org_id FROM org_members om JOIN roles r ON r.id = om.role_id WHERE om.user_id = ? AND r.code = 'org_admin' AND r.enabled = 1`,
    [userId],
  );
  return rows.map((row) => Number(row.org_id));
}

/** 项目作用域全部权限码（前端 can() 与后端 hasPermissionAsync 对齐用）。 */
export async function listProjectScopePermissionCodes(database: AsyncQueryable = asyncDb): Promise<string[]> {
  const rows = await database.all<{ code: string }>(`SELECT code FROM permissions WHERE scope = 'project'`);
  return rows.map((row) => row.code);
}

export async function deleteProjectMemberRoles(
  projectId: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(DELETE_PROJECT_MEMBER_SQL, [projectId, userId]);
}

export async function findProjectName(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectNameRow | undefined> {
  return database.get<ProjectNameRow>(`SELECT name FROM projects WHERE id = ?`, [projectId]);
}

export { findUserDisplayName, findUserStatus } from '../../organizations/public.js';

/** 批量校验项目存在性：通知通道（飞书/企微）共用。 */
export async function findProjectsByIds(
  ids: number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number }>> {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  return database.all<{ id: number }>(`SELECT id FROM projects WHERE id IN (${placeholders})`, ids);
}
