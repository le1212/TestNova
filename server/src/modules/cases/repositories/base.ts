/** 用例仓储 · 项目/作者/标签/视图/建单/转移/嵌入/回收站/评论。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type { CaseRow, CaseProjectRow, IdRow, CaseTagRow, CaseAuthorRow, CaseAuthorBriefRow, FilterViewRow, CaseInsertInput, TransferCaseRow, CaseEndpointKeyRow, CaseCommentRow, CaseActionRow, DuplicateTitleGroupRow, DuplicateCaseRow, CaseContentRow } from './types.js';
import { placeholders } from './sql.js';

export async function findCaseProjectId(
  caseId: number | string,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return database.get<{ project_id: number }>(`SELECT project_id FROM cases WHERE id = ?`, [caseId]);
}

export async function findCaseProjectsByIds(
  ids: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<CaseProjectRow[]> {
  if (!ids.length) return [];
  return database.all<CaseProjectRow>(
    `SELECT id, project_id FROM cases WHERE id IN (${placeholders(ids)})`,
    [...ids],
  );
}

export async function findCaseAuthor(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseAuthorRow | undefined> {
  return database.get<CaseAuthorRow>(`SELECT author FROM cases WHERE id = ?`, [caseId]);
}

/** 留言通知的接收人来源：系统管理员角色（历史字段）与 system_admin 授权。 */
export async function listAdminUserIds(database: AsyncQueryable = asyncDb): Promise<IdRow[]> {
  return database.all<IdRow>(`SELECT id FROM users WHERE role = 'admin'`);
}

export async function listSystemAdminUserIds(database: AsyncQueryable = asyncDb): Promise<IdRow[]> {
  return database.all<IdRow>(
    `SELECT ura.user_id AS id FROM user_role_assignments ura
     JOIN roles r ON r.id = ura.role_id
     WHERE ura.scope_type = 'system' AND r.code = 'system_admin' AND r.enabled = 1`,
  );
}

export async function listUserIdsByDisplayName(
  displayName: string,
  database: AsyncQueryable = asyncDb,
): Promise<IdRow[]> {
  return database.all<IdRow>(`SELECT id FROM users WHERE display_name = ?`, [displayName]);
}

/** 标签候选：只扫描未删除用例，且由覆盖索引支撑（idx_cases_project_deleted_tags）。 */
export async function listCaseTags(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseTagRow[]> {
  return database.all<CaseTagRow>(
    `SELECT DISTINCT tags FROM cases WHERE project_id = ? AND deleted_at IS NULL AND tags IS NOT NULL`,
    [projectId],
  );
}

export async function listCaseAuthors(database: AsyncQueryable = asyncDb): Promise<CaseAuthorBriefRow[]> {
  return database.all<CaseAuthorBriefRow>(
    `SELECT id, username, display_name FROM users WHERE role IN ('admin', 'member') ORDER BY display_name, username`,
  );
}

/* ---------- 筛选视图 ---------- */

export async function listFilterViews(
  projectId: number,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<FilterViewRow[]> {
  return database.all<FilterViewRow>(
    `SELECT * FROM filter_views WHERE project_id = ? AND (scope = 'shared' OR owner_user_id = ?) ORDER BY id DESC`,
    [projectId, ownerUserId],
  );
}

export async function findFilterViewProjectId(
  viewId: number | string,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return database.get<{ project_id: number }>(`SELECT project_id FROM filter_views WHERE id=?`, [viewId]);
}

export async function insertFilterView(
  input: { projectId: number; ownerUserId: number; name: string; filters: string; createdBy: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO filter_views (project_id, owner_user_id, name, filters, scope, created_by) VALUES (?, ?, ?, ?, 'private', ?)`,
    [input.projectId, input.ownerUserId, input.name, input.filters, input.createdBy],
  );
  return Number(result.lastInsertRowid);
}

export async function updateFilterView(
  viewId: number | string,
  ownerUserId: number,
  name: string,
  filters: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE filter_views SET name = ?, filters = ? WHERE id = ? AND owner_user_id = ?`,
    [name, filters, viewId, ownerUserId],
  );
  return Number(result.changes);
}

export async function deleteFilterView(
  viewId: number | string,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM filter_views WHERE id = ? AND owner_user_id = ?`,
    [viewId, ownerUserId],
  );
  return Number(result.changes);
}

/* ---------- 用例写入 ---------- */

export async function insertCase(
  input: CaseInsertInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO cases (external_id, project_id, module_id, requirement_point_id, endpoint_id, business_domain_id, title, priority, type, tags, precondition, steps, expected, author, author_user_id, status, custom)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.external_id,
      input.project_id,
      input.module_id,
      input.requirement_point_id,
      input.endpoint_id,
      input.business_domain_id,
      input.title,
      input.priority,
      input.type,
      input.tags,
      input.precondition,
      input.steps,
      input.expected,
      input.author,
      input.author_user_id,
      input.status,
      input.custom,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function findProjectById(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<IdRow | undefined> {
  return database.get<IdRow>(`SELECT id FROM projects WHERE id = ?`, [projectId]);
}

export { findModuleInProject } from '../../modtree/public.js';

/* ---------- 用例复制/移动 ---------- */

export async function listCasesForTransfer(
  ids: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<TransferCaseRow[]> {
  if (!ids.length) return [];
  return database.all<TransferCaseRow>(
    `SELECT * FROM cases WHERE id IN (${placeholders(ids)}) AND deleted_at IS NULL`,
    [...ids],
  );
}

export async function insertTransferCase(
  source: TransferCaseRow,
  targetProjectId: number,
  targetModuleId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO cases (external_id, project_id, module_id, title, priority, type, tags, precondition, steps, expected, author, status, custom)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      null,
      targetProjectId,
      targetModuleId,
      source.title,
      source.priority,
      source.type,
      source.tags,
      source.precondition,
      source.steps,
      source.expected,
      source.author,
      source.status,
      source.custom,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function listCaseEndpointKeys(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseEndpointKeyRow[]> {
  return database.all<CaseEndpointKeyRow>(
    `SELECT src.endpoint_key AS k FROM case_endpoints ce JOIN project_endpoints src ON src.id = ce.endpoint_id WHERE ce.case_id = ?`,
    [caseId],
  );
}

export async function insertCaseEndpointMappings(
  caseId: number,
  targetProjectId: number,
  endpointKeys: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!endpointKeys.length) return 0;
  const result = await database.run(
    `INSERT OR IGNORE INTO case_endpoints (case_id, endpoint_id)
     SELECT ?, t.id FROM project_endpoints t
     WHERE t.project_id = ? AND t.endpoint_key IN (${placeholders(endpointKeys)})`,
    [caseId, targetProjectId, ...endpointKeys],
  );
  return Number(result.changes);
}

/* ---------- 回收站 ---------- */

export async function clearDeletedCases(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM cases WHERE project_id = ? AND deleted_at IS NOT NULL`, [projectId]);
  return Number(result.changes);
}

export async function softDeleteCase(
  caseId: number | string,
  deletedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE cases SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`,
    [deletedAt, caseId],
  );
  return Number(result.changes);
}

export async function softDeleteCasesByIds(
  ids: readonly number[],
  deletedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!ids.length) return 0;
  const result = await database.run(
    `UPDATE cases SET deleted_at = ? WHERE id IN (${placeholders(ids)}) AND deleted_at IS NULL`,
    [deletedAt, ...ids],
  );
  return Number(result.changes);
}

export async function moveCasesToTrash(
  ids: readonly number[],
  deletedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!ids.length) return 0;
  const result = await database.run(
    `UPDATE cases SET deleted_at = ?, updated_at = ? WHERE id IN (${placeholders(ids)})`,
    [deletedAt, deletedAt, ...ids],
  );
  return Number(result.changes);
}

export async function restoreCase(caseId: number | string, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`UPDATE cases SET deleted_at = NULL WHERE id = ?`, [caseId]);
  return Number(result.changes);
}

export async function deleteCasePermanently(
  caseId: number | string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM cases WHERE id = ?`, [caseId]);
  return Number(result.changes);
}

export async function listDeletedCases(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseRow[]> {
  return database.all<CaseRow>(
    `SELECT c.*, m1.name AS module_name,
        COALESCE(m3.name, m2.name, m1.name) AS module1_name,
        CASE WHEN m3.name IS NOT NULL THEN m2.name
             WHEN m2.name IS NOT NULL THEN m1.name
             ELSE NULL END AS module2_name,
        CASE WHEN m3.name IS NOT NULL THEN m1.name ELSE NULL END AS module3_name
       FROM cases c
       LEFT JOIN modules m1 ON m1.id = c.module_id
       LEFT JOIN modules m2 ON m2.id = m1.parent_id
       LEFT JOIN modules m3 ON m3.id = m2.parent_id
       WHERE c.project_id = ? AND c.deleted_at IS NOT NULL
       ORDER BY c.deleted_at DESC LIMIT 500`,
    [projectId],
  );
}

export async function listDistinctProjectIdsByCaseIds(
  ids: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ project_id: number }>> {
  if (!ids.length) return [];
  return database.all<{ project_id: number }>(
    `SELECT DISTINCT project_id FROM cases WHERE id IN (${placeholders(ids)})`,
    [...ids],
  );
}

/* ---------- 评论与操作留痕 ---------- */

export async function listCaseComments(
  caseId: number | string,
  database: AsyncQueryable = asyncDb,
): Promise<CaseCommentRow[]> {
  return database.all<CaseCommentRow>(
    `SELECT id, user_id, user_name, content, created_at FROM case_comments WHERE case_id = ? ORDER BY id DESC LIMIT 200`,
    [caseId],
  );
}

export async function insertCaseComment(
  input: { caseId: number | string; userId: number | null; userName: string; content: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO case_comments (case_id, user_id, user_name, content) VALUES (?, ?, ?, ?)`,
    [input.caseId, input.userId, input.userName, input.content],
  );
  return Number(result.lastInsertRowid);
}

export async function listCaseActionLogs(
  caseId: number | string,
  database: AsyncQueryable = asyncDb,
): Promise<CaseActionRow[]> {
  return database.all<CaseActionRow>(
    `SELECT id, user_id, user_name, action, summary, changes, created_at FROM case_action_logs WHERE case_id = ? ORDER BY id DESC LIMIT 200`,
    [caseId],
  );
}

export async function insertCaseActionLog(
  input: {
    caseId: number;
    userId: number | null;
    userName: string;
    action: string;
    summary: string;
    changes: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO case_action_logs (case_id, user_id, user_name, action, summary, changes) VALUES (?, ?, ?, ?, ?, ?)`,
    [input.caseId, input.userId, input.userName, input.action, input.summary, input.changes],
  );
  return Number(result.lastInsertRowid);
}

/* ---------- 查重 ---------- */

export async function listDuplicateTitleGroups(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DuplicateTitleGroupRow[]> {
  return database.all<DuplicateTitleGroupRow>(
    `SELECT TRIM(title) AS title, COUNT(*) AS n FROM cases
     WHERE project_id = ? AND deleted_at IS NULL AND TRIM(title) != ''
     GROUP BY TRIM(title) HAVING n > 1 ORDER BY n DESC, title LIMIT 500`,
    [projectId],
  );
}

export async function listCasesByTrimmedTitle(
  projectId: number,
  title: string,
  database: AsyncQueryable = asyncDb,
): Promise<DuplicateCaseRow[]> {
  return database.all<DuplicateCaseRow>(
    `SELECT c.id, c.external_id, c.title, c.priority, c.created_at, c.updated_at, m1.name AS module_name,
        COALESCE(m3.name, m2.name, m1.name) AS module1_name,
        CASE WHEN m3.name IS NOT NULL THEN m2.name
             WHEN m2.name IS NOT NULL THEN m1.name
             ELSE NULL END AS module2_name,
        CASE WHEN m3.name IS NOT NULL THEN m1.name ELSE NULL END AS module3_name
       FROM cases c
       LEFT JOIN modules m1 ON m1.id = c.module_id
       LEFT JOIN modules m2 ON m2.id = m1.parent_id
       LEFT JOIN modules m3 ON m3.id = m2.parent_id
       WHERE c.project_id = ? AND c.deleted_at IS NULL AND TRIM(c.title) = ?
       ORDER BY c.id DESC LIMIT 100`,
    [projectId, title],
  );
}

export async function listCaseContentsByIds(
  ids: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<CaseContentRow[]> {
  if (!ids.length) return [];
  return database.all<CaseContentRow>(
    `SELECT c.id, c.precondition, c.steps, c.expected FROM cases c
     WHERE c.id IN (${placeholders(ids)}) AND c.deleted_at IS NULL`,
    [...ids],
  );
}

export async function updateCasesStatusByIds(
  ids: readonly number[],
  status: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!ids.length) return 0;
  const result = await database.run(
    `UPDATE cases SET status = ?, updated_at = ? WHERE id IN (${placeholders(ids)})`,
    [status, updatedAt, ...ids],
  );
  return Number(result.changes);
}

/* ---------- 详情 ---------- */

