/**
 * 版本域数据访问：版本读取/列表统计、轮次与用例计数、成员与用例分配、用例集对比、风险登记。
 * 只包含 SQL 与行映射，不含业务规则与 HTTP 语义；每个函数最后参数可注入连接，
 * 便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface VersionRow {
  id: number;
  project_id: number;
  name: string;
  code: string | null;
  owner: string | null;
  description: string | null;
  plan_start: string | null;
  plan_end: string | null;
  status: string;
  created_by_user_id: number | null;
  created_at: string;
}

/** 版本列表主行：附带最近一轮与版本累计口径的聚合列。 */
export interface VersionListRow extends VersionRow {
  case_count: number;
  latest_round_id: number | null;
  latest_round_name: string | null;
  latest_round_status: string | null;
  latest_round_case_count: number | null;
  exec_count: number | null;
  pass_count: number | null;
  fail_count: number | null;
  skip_count: number | null;
  blocked_count: number | null;
  open_fail_count: number;
  round_count: number;
}

export interface RoundSummaryRow {
  id: number;
  version_id: number;
  name: string;
  status: string;
  created_at: string;
  closed_at: string | null;
}

export interface CumulativeExecRow {
  version_id: number;
  cum_exec_count: number;
  cum_pass_count: number | null;
  cum_fail_count: number | null;
  cum_skip_count: number | null;
  cum_blocked_count: number | null;
}

export interface VersionActivityRow {
  version_id: number;
  last_activity_at: string | null;
}

export interface VersionCaseRow {
  id: number;
  title: string;
  module_name: string | null;
  module1_name: string | null;
  module2_name: string | null;
  module3_name: string | null;
  assignee_user_id: number | null;
  assignee_name: string | null;
  added_at: string;
  [key: string]: unknown;
}

export interface RoundWithCountsRow {
  id: number;
  version_id: number;
  name: string;
  status: string;
  created_by: string | null;
  created_at: string;
  case_count: number;
  exec_count: number;
  pass_count: number;
  fail_count: number;
  blocked_count: number;
  skipped_count: number;
  [key: string]: unknown;
}

export interface ExecRecordRow {
  id: number;
  case_id: number;
  round_id: number | null;
  endpoint_id: number | null;
  executor: string | null;
  executed_at: string;
  result: string;
}

export interface VersionAssignmentRow {
  version_id: number;
  case_id: number;
  assignee_user_id: number;
  assigned_by_user_id: number | null;
  assigned_at: string;
  display_name: string;
  username: string;
  [key: string]: unknown;
}

export interface VersionFailedCaseRow {
  case_id: number;
  title: string;
  external_id: string | null;
  priority: string | null;
  module_name: string | null;
  round_id: number;
  round_name: string;
  executor: string | null;
  executed_at: string;
  note: string | null;
}

export interface VersionMemberRow {
  user_id: number;
  username: string;
  display_name: string;
  role: string;
}

export interface MemberCandidateRow {
  user_id: number;
  username: string;
  display_name: string;
  role: string;
}

export interface CaseSummaryRow {
  id: number;
  title: string;
  priority: string | null;
  status: string | null;
  module_name: string | null;
}

const RECORD_FIELDS = 'er.id, er.case_id, er.round_id, er.endpoint_id, er.executor, er.executed_at, er.result';

export async function findVersionByIdSync(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionRow | undefined> {
  return database.get<VersionRow>(`SELECT * FROM versions WHERE id = ?`, [versionId]);
}

/** 守卫专用轻量读取：只取项目归属，避免每个版本子路由加载完整行。 */
export async function findVersionProjectId(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return database.get<{ project_id: number }>(`SELECT project_id FROM versions WHERE id = ?`, [versionId]);
}

export async function listVersionListRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionListRow[]> {
  return database.all<VersionListRow>(`WITH eff AS (
        SELECT v2.id AS version_id,
          COALESCE(
            (SELECT r.id FROM rounds r WHERE r.version_id = v2.id AND COALESCE(r.scope_source, 'version') = 'version' AND EXISTS (SELECT 1 FROM exec_records er WHERE er.round_id = r.id) ORDER BY r.id DESC LIMIT 1),
            (SELECT r.id FROM rounds r WHERE r.version_id = v2.id AND COALESCE(r.scope_source, 'version') = 'version' ORDER BY r.id DESC LIMIT 1)
          ) AS rid
        FROM versions v2 WHERE v2.project_id = ?
      )
      SELECT v.*,
        (SELECT COUNT(*) FROM version_cases vc WHERE vc.version_id = v.id) AS case_count,
        eff.rid AS latest_round_id,
        lr.name AS latest_round_name,
        lr.status AS latest_round_status,
        (SELECT COUNT(*) FROM round_cases rc WHERE rc.round_id = eff.rid) AS latest_round_case_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = eff.rid
          AND er.result != 'unexecuted' AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS exec_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = eff.rid
          AND er.result = 'passed' AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS pass_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = eff.rid
          AND er.result = 'failed' AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS fail_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = eff.rid
          AND er.result = 'skipped' AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS skip_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = eff.rid
          AND er.result = 'blocked' AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS blocked_count,
        (SELECT COUNT(DISTINCT er.case_id) FROM exec_records er
          JOIN rounds r2 ON r2.id = er.round_id
          WHERE r2.version_id = v.id AND er.result = 'failed'
            AND er.id = (SELECT MAX(n.id) FROM exec_records n WHERE n.version_id = er.version_id AND n.case_id = er.case_id)) AS open_fail_count,
        (SELECT COUNT(*) FROM rounds r WHERE r.version_id = v.id) AS round_count
       FROM versions v
       LEFT JOIN eff ON eff.version_id = v.id
       LEFT JOIN rounds lr ON lr.id = eff.rid
       WHERE v.project_id = ? ORDER BY v.created_at DESC`, [projectId, projectId]);
}

/** 轮次摘要一次性按版本分组取回，替代列表逐行关联子查询。 */
export async function listRoundSummariesByProjectId(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RoundSummaryRow[]> {
  return database.all<RoundSummaryRow>(`SELECT id, version_id, name, status, created_at, closed_at FROM rounds
       WHERE version_id IN (SELECT id FROM versions WHERE project_id = ?) ORDER BY version_id, id DESC`, [projectId]);
}

export async function listOpenDefectCountsByProjectId(
  projectId: number,
  statuses: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ version_id: number; n: number }>> {
  return database.all<{ version_id: number; n: number }>(`SELECT v.id AS version_id, COUNT(DISTINCT d.id) AS n
       FROM versions v
       JOIN defects d ON d.project_id = v.project_id AND d.deleted_at IS NULL
         AND (d.found_in_version_id = v.id OR d.fixed_in_version_id = v.id
           OR EXISTS (SELECT 1 FROM defect_versions dv WHERE dv.defect_id = d.id AND dv.version_id = v.id))
       WHERE v.project_id = ? AND d.status IN (${statuses.map(() => '?').join(',')})
       GROUP BY v.id`, [projectId, ...statuses]);
}

/** 版本累计口径：每个用例取全轮次最新一条执行结果，避免最近一轮子集掩盖历史失败/跳过。 */
export async function listCumulativeExecStatsByProjectId(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CumulativeExecRow[]> {
  return database.all<CumulativeExecRow>(`SELECT er.version_id,
        COUNT(*) AS cum_exec_count,
        SUM(CASE WHEN er.result = 'passed' THEN 1 ELSE 0 END) AS cum_pass_count,
        SUM(CASE WHEN er.result = 'failed' THEN 1 ELSE 0 END) AS cum_fail_count,
        SUM(CASE WHEN er.result = 'skipped' THEN 1 ELSE 0 END) AS cum_skip_count,
        SUM(CASE WHEN er.result = 'blocked' THEN 1 ELSE 0 END) AS cum_blocked_count
       FROM exec_records er
       JOIN version_cases vc ON vc.version_id = er.version_id AND vc.case_id = er.case_id
       WHERE er.version_id IN (SELECT id FROM versions WHERE project_id = ?)
         AND er.result != 'unexecuted'
         AND er.id = (SELECT MAX(n.id) FROM exec_records n WHERE n.version_id = er.version_id AND n.case_id = er.case_id)
       GROUP BY er.version_id`, [projectId]);
}

export async function listVersionActivityByProjectId(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionActivityRow[]> {
  return database.all<VersionActivityRow>(`SELECT version_id, MAX(ts) AS last_activity_at FROM (
         SELECT id AS version_id, created_at AS ts FROM versions WHERE project_id = ?
         UNION ALL SELECT version_id, created_at FROM rounds WHERE version_id IN (SELECT id FROM versions WHERE project_id = ?)
         UNION ALL SELECT version_id, closed_at FROM rounds WHERE version_id IN (SELECT id FROM versions WHERE project_id = ?) AND closed_at IS NOT NULL
         UNION ALL SELECT version_id, executed_at FROM exec_records WHERE version_id IN (SELECT id FROM versions WHERE project_id = ?)
       ) AS activity GROUP BY version_id`, [projectId, projectId, projectId, projectId]);
}

export async function updateVersionStatus(
  versionId: number,
  status: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`UPDATE versions SET status = ? WHERE id = ?`, [status, versionId]);
  return result.changes;
}

export async function deleteVersionById(versionId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM versions WHERE id = ?`, [versionId]);
  return result.changes;
}

export async function listVersionCases(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionCaseRow[]> {
  return database.all<VersionCaseRow>(`SELECT c.*, m1.name AS module_name,
        COALESCE(m3.name, m2.name, m1.name) AS module1_name,
        CASE WHEN m3.name IS NOT NULL THEN m2.name
             WHEN m2.name IS NOT NULL THEN m1.name
             ELSE NULL END AS module2_name,
        CASE WHEN m3.name IS NOT NULL THEN m1.name ELSE NULL END AS module3_name,
        vca.assignee_user_id,
        u.display_name AS assignee_name,
        vc.added_at AS added_at
       FROM version_cases vc
       JOIN cases c ON c.id = vc.case_id
       LEFT JOIN modules m1 ON m1.id = c.module_id
       LEFT JOIN modules m2 ON m2.id = m1.parent_id
       LEFT JOIN modules m3 ON m3.id = m2.parent_id
       LEFT JOIN version_case_assignments vca ON vca.version_id = vc.version_id AND vca.case_id = vc.case_id
       LEFT JOIN users u ON u.id = vca.assignee_user_id
       WHERE vc.version_id = ? AND c.deleted_at IS NULL
       ORDER BY vc.id`, [versionId]);
}

export async function listRoundsWithCountsByVersionId(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RoundWithCountsRow[]> {
  return database.all<RoundWithCountsRow>(`SELECT r.*, 
        (SELECT COUNT(*) FROM round_cases rc WHERE rc.round_id = r.id) AS case_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = r.id AND er.result != 'unexecuted'
          AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS exec_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = r.id AND er.result = 'passed'
          AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS pass_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = r.id AND er.result = 'failed'
          AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS fail_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = r.id AND er.result = 'blocked'
          AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS blocked_count,
        (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = r.id AND er.result = 'skipped'
          AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS skipped_count
       FROM rounds r WHERE r.version_id = ? ORDER BY r.id DESC`, [versionId]);
}

/** 最新一轮（版本范围口径）：优先取有执行记录的版本轮次，回归批次轮次不参与版本进度。 */
export async function findLatestExecutedVersionRoundId(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  const row = await database.get<{ id: number }>(
    `SELECT r.id FROM rounds r WHERE r.version_id = ? AND COALESCE(r.scope_source, 'version') = 'version' AND EXISTS (SELECT 1 FROM exec_records er WHERE er.round_id = r.id) ORDER BY r.id DESC LIMIT 1`,
    [versionId],
  );
  return row?.id ?? null;
}

/** 无已执行轮次时的兜底：版本范围内最新一个轮次。 */
export async function findLatestVersionRoundId(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  const row = await database.get<{ id: number }>(
    `SELECT id FROM rounds WHERE version_id = ? AND COALESCE(scope_source, 'version') = 'version' ORDER BY id DESC LIMIT 1`,
    [versionId],
  );
  return row?.id ?? null;
}

export async function listLatestRoundRecords(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExecRecordRow[]> {
  return database.all<ExecRecordRow>(`SELECT ${RECORD_FIELDS} FROM exec_records er
       WHERE er.round_id = ? AND er.id = (
         SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id
       )`, [roundId]);
}

export async function listVersionLatestRecords(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExecRecordRow[]> {
  return database.all<ExecRecordRow>(`SELECT ${RECORD_FIELDS} FROM exec_records er
     JOIN (
       SELECT case_id, MAX(id) AS id FROM exec_records
       WHERE version_id = ? AND result != 'unexecuted'
       GROUP BY case_id
     ) newest ON newest.id = er.id`, [versionId]);
}

export async function listVersionAssignments(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionAssignmentRow[]> {
  return database.all<VersionAssignmentRow>(`SELECT a.*, u.display_name, u.username FROM version_case_assignments a JOIN users u ON u.id = a.assignee_user_id WHERE a.version_id = ?`, [versionId]);
}

/** 版本内当前失败用例：按用例取该版本下最新一条执行记录，结果为 failed 才算仍失败。 */
export async function listFailedCasesByVersionId(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionFailedCaseRow[]> {
  return database.all<VersionFailedCaseRow>(`SELECT er.case_id, c.title, c.external_id, c.priority,
        m.name AS module_name,
        er.round_id, r.name AS round_name, er.executor, er.executed_at, er.note
       FROM exec_records er
       JOIN rounds r ON r.id = er.round_id
       JOIN cases c ON c.id = er.case_id
       LEFT JOIN modules m ON m.id = c.module_id
       WHERE r.version_id = ? AND er.result = 'failed'
         AND er.id = (SELECT MAX(n.id) FROM exec_records n WHERE n.version_id = er.version_id AND n.case_id = er.case_id)
       ORDER BY er.executed_at DESC, er.id DESC`, [versionId]);
}

export async function listVersionMembers(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionMemberRow[]> {
  return database.all<VersionMemberRow>(`SELECT vm.user_id, u.username, u.display_name, u.role FROM version_members vm JOIN users u ON u.id = vm.user_id WHERE vm.version_id = ? ORDER BY u.display_name, u.id`, [versionId]);
}

export async function listMemberCandidates(database: AsyncQueryable = asyncDb): Promise<MemberCandidateRow[]> {
  return database.all<MemberCandidateRow>(`SELECT id AS user_id, username, display_name, role FROM users WHERE role IN ('admin', 'member') ORDER BY display_name, id`);
}

export async function listValidMemberUserIds(
  userIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ id: number }>(
    `SELECT id FROM users WHERE role IN ('admin', 'member') AND id IN (${userIds.map(() => '?').join(',') || 'NULL'})`,
    userIds,
  );
  return rows.map((row) => row.id);
}

export async function listVersionMemberIds(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ user_id: number }>(
    `SELECT user_id FROM version_members WHERE version_id = ?`,
    [versionId],
  );
  return rows.map((row) => row.user_id);
}

export async function deleteVersionMembersExcept(
  versionId: number,
  keepUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM version_members WHERE version_id = ? AND user_id != ?`,
    [versionId, keepUserId],
  );
  return result.changes;
}

export async function insertVersionMemberIgnore(
  versionId: number,
  userId: number,
  addedByUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO version_members (version_id, user_id, added_by_user_id) VALUES (?, ?, ?)`,
    [versionId, userId, addedByUserId],
  );
}

export { findUserDisplayName } from '../../organizations/public.js';

export async function listVersionCaseIds(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ case_id: number }>(
    `SELECT case_id FROM version_cases WHERE version_id = ?`,
    [versionId],
  );
  return rows.map((row) => row.case_id);
}

export async function deleteVersionCases(
  versionId: number,
  caseIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!caseIds.length) return 0;
  const result = await database.run(
    `DELETE FROM version_cases WHERE version_id = ? AND case_id IN (${caseIds.map(() => '?').join(',')})`,
    [versionId, ...caseIds],
  );
  return result.changes;
}

export async function insertVersionCaseIgnore(
  versionId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT OR IGNORE INTO version_cases (version_id, case_id) VALUES (?, ?)`, [versionId, caseId]);
}

export async function upsertVersionCaseAssignment(
  input: { versionId: number; caseId: number; assigneeUserId: number; assignedByUserId: number },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO version_case_assignments (version_id, case_id, assignee_user_id, assigned_by_user_id) VALUES (?, ?, ?, ?) ON CONFLICT(version_id, case_id) DO UPDATE SET assignee_user_id = excluded.assignee_user_id, assigned_by_user_id = excluded.assigned_by_user_id, assigned_at = datetime('now','localtime')`,
    [input.versionId, input.caseId, input.assigneeUserId, input.assignedByUserId],
  );
}

export async function listCaseSummariesByIds(
  caseIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<CaseSummaryRow[]> {
  if (!caseIds.length) return [];
  return database.all<CaseSummaryRow>(
    `SELECT c.id, c.title, c.priority, c.status, m.name AS module_name FROM cases c LEFT JOIN modules m ON m.id = c.module_id WHERE c.id IN (${caseIds.map(() => '?').join(',')})`,
    caseIds,
  );
}

/** 版本写入服务：创建版本并返回自增 id。 */
export async function insertVersion(
  input: {
    projectId: number;
    createdByUserId: number | null;
    name: string;
    code: string;
    owner: string;
    description: string;
    planStart: string | null;
    planEnd: string | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO versions (project_id, created_by_user_id, name, code, owner, description, plan_start, plan_end)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.projectId, input.createdByUserId, input.name, input.code, input.owner, input.description, input.planStart, input.planEnd],
  );
  return Number(result.lastInsertRowid);
}

export async function insertVersionMember(
  versionId: number,
  userId: number | null,
  addedByUserId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO version_members (version_id, user_id, added_by_user_id) VALUES (?, ?, ?)`,
    [versionId, userId, addedByUserId],
  );
}

export async function updateVersionFieldsById(
  input: {
    versionId: number;
    name: string;
    code: string | null;
    owner: string | null;
    description: string | null;
    planStart: string | null;
    planEnd: string | null;
    status: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE versions SET name = ?, code = ?, owner = ?, description = ?, plan_start = ?, plan_end = ?, status = ? WHERE id = ?`,
    [input.name, input.code, input.owner, input.description, input.planStart, input.planEnd, input.status, input.versionId],
  );
}

/** 版本列表摘要（含用例数）：供 MCP 定位版本后再做创建/圈定/建轮次。 */
export async function listVersionSummaries(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT v.id, v.name, v.code, v.status, v.owner, v.description, v.plan_start, v.plan_end, v.created_at,
       v.created_by_user_id,
       (SELECT COUNT(*) FROM version_cases vc WHERE vc.version_id = v.id) AS case_count
     FROM versions v WHERE v.project_id = ? ORDER BY v.id DESC`,
    [projectId],
  );
}

/** 显式圈定用例时过滤出项目内、未删除且存在的用例 id。 */
export async function listAssignableCaseIds(
  projectId: number,
  caseIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  if (!caseIds.length) return [];
  const rows = await database.all<{ id: number }>(
    `SELECT id FROM cases WHERE project_id = ? AND deleted_at IS NULL AND id IN (${caseIds.map(() => '?').join(',')})`,
    [projectId, ...caseIds],
  );
  return rows.map((row) => Number(row.id));
}
