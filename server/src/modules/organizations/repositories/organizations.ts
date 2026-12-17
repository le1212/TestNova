/**
 * 组织协作层数据访问：只允许出现 SQL 与行映射，不含业务规则与 HTTP 语义。
 * 所有函数接收可选 AsyncQueryable，便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface OrganizationRow {
  id: number;
  name: string;
  code: string | null;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface OrganizationListRow extends OrganizationRow {
  project_count: number;
  member_count: number;
}

export interface OrganizationProjectRow {
  id: number;
  name: string;
  code: string | null;
  status: string;
  member_count: number;
}

export interface OrganizationMemberRow {
  user_id: number;
  username: string;
  display_name: string;
  status: string;
  role_names: string;
  role_codes: string;
}

export interface OrganizationRoleRow {
  id: number;
  name: string;
  code: string;
  description: string;
}

export interface UserOptionRow {
  id: number;
  username: string;
  display_name: string;
  status: string;
}

export interface ActiveUserRow {
  id: number;
  username: string;
  display_name: string;
}

export interface OrgPermissionRow {
  code: string;
}

export interface ProjectRefRow {
  id: number;
  name: string;
  org_id: number | null;
}

const ORG_COLUMNS = 'id, name, code, description, created_at, updated_at';

/** 系统管理员传 null 看全部；普通用户只返回自己所属组织。 */
export async function listOrganizations(
  visibleUserId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<OrganizationListRow[]> {
  const scoped = visibleUserId === null
    ? ''
    : 'WHERE EXISTS (SELECT 1 FROM org_members om WHERE om.org_id = o.id AND om.user_id = ?)';
  const params = visibleUserId === null ? [] : [visibleUserId];
  return database.all<OrganizationListRow>(`SELECT o.id, o.name, o.code, o.description, o.created_at, o.updated_at,
       (SELECT COUNT(*) FROM projects p WHERE p.org_id = o.id AND p.status = 'active') AS project_count,
       (SELECT COUNT(DISTINCT om2.user_id) FROM org_members om2 WHERE om2.org_id = o.id) AS member_count
     FROM organizations o ${scoped} ORDER BY o.created_at`, params);
}

export async function findOrganizationById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<OrganizationRow | undefined> {
  return database.get<OrganizationRow>(`SELECT ${ORG_COLUMNS} FROM organizations WHERE id = ?`, [id]);
}

export async function listProjectsByOrganizationId(
  orgId: number,
  database: AsyncQueryable = asyncDb,
): Promise<OrganizationProjectRow[]> {
  return database.all<OrganizationProjectRow>(`SELECT id, name, code, status,
       (SELECT COUNT(DISTINCT pm.user_id) FROM project_members pm WHERE pm.project_id = projects.id) AS member_count
     FROM projects WHERE org_id = ? ORDER BY status, name`, [orgId]);
}

export async function findOrganizationByCode(
  code: string,
  excludeId?: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return excludeId
    ? database.get<{ id: number }>(`SELECT id FROM organizations WHERE code = ? AND id != ?`, [code, excludeId])
    : database.get<{ id: number }>(`SELECT id FROM organizations WHERE code = ?`, [code]);
}

export async function insertOrganization(
  input: { name: string; code: string | null; description: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO organizations(name, code, description) VALUES (?, ?, ?)`,
    [input.name, input.code, input.description],
  );
  return result.lastInsertRowid;
}

export async function updateOrganization(
  id: number,
  input: { name: string; code: string | null; description: string; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE organizations SET name = ?, code = ?, description = ?, updated_at = ? WHERE id = ?`,
    [input.name, input.code, input.description, input.updatedAt, id],
  );
  return result.changes;
}

export async function deleteOrganization(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM organizations WHERE id = ?`, [id]);
  return result.changes;
}

export async function countActiveProjects(orgId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM projects WHERE org_id = ? AND status = 'active'`,
    [orgId],
  );
  return Number(row?.n || 0);
}

export async function listOrganizationMembers(
  orgId: number,
  database: AsyncQueryable = asyncDb,
): Promise<OrganizationMemberRow[]> {
  return database.all<OrganizationMemberRow>(`SELECT DISTINCT om.user_id, u.username, u.display_name, u.status,
       GROUP_CONCAT(r.name) AS role_names,
       GROUP_CONCAT(r.code) AS role_codes
     FROM org_members om
     JOIN users u ON u.id = om.user_id
     JOIN roles r ON r.id = om.role_id
     WHERE om.org_id = ?
     GROUP BY om.user_id ORDER BY u.username`, [orgId]);
}

export async function listAssignableUsers(database: AsyncQueryable = asyncDb): Promise<UserOptionRow[]> {
  return database.all<UserOptionRow>(`SELECT id, username, display_name, status FROM users WHERE status = 'active' ORDER BY username`);
}

export async function listOrganizationRoles(database: AsyncQueryable = asyncDb): Promise<OrganizationRoleRow[]> {
  return database.all<OrganizationRoleRow>(`SELECT id, name, code, description FROM roles WHERE scope = 'org' AND enabled = 1 ORDER BY is_builtin DESC, name`);
}

export async function listEnabledOrganizationRoles(database: AsyncQueryable = asyncDb): Promise<Array<{ id: number; code: string }>> {
  return database.all<{ id: number; code: string }>(`SELECT id, code FROM roles WHERE scope = 'org' AND enabled = 1`);
}

export async function findEnabledOrganizationRoleByCode(
  code: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; code: string; name: string } | undefined> {
  return database.get<{ id: number; code: string; name: string }>(
    `SELECT id, code, name FROM roles WHERE scope = 'org' AND enabled = 1 AND code = ?`,
    [code],
  );
}

export async function findActiveUserById(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ActiveUserRow | undefined> {
  return database.get<ActiveUserRow>(`SELECT id, username, display_name FROM users WHERE id = ? AND status = 'active'`, [userId]);
}

export async function findActiveUsersByIds(
  userIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<ActiveUserRow[]> {
  if (!userIds.length) return [];
  const placeholders = userIds.map(() => '?').join(',');
  return database.all<ActiveUserRow>(
    `SELECT id, username, display_name FROM users WHERE id IN (${placeholders}) AND status = 'active'`,
    userIds,
  );
}

const USER_STATUS_BY_ID_SQL = `SELECT id, status FROM users WHERE id = ?`;

export async function findUserStatus(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; status: string } | undefined> {
  return database.get<{ id: number; status: string }>(USER_STATUS_BY_ID_SQL, [userId]);
}

export async function deleteOrganizationMember(
  orgId: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM org_members WHERE org_id = ? AND user_id = ?`, [orgId, userId]);
  return result.changes;
}

export async function insertOrganizationMember(
  orgId: number,
  userId: number,
  roleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT INTO org_members(org_id, user_id, role_id) VALUES (?, ?, ?)`, [orgId, userId, roleId]);
}

export async function insertOrganizationMemberIgnore(
  orgId: number,
  userId: number,
  roleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO org_members(org_id, user_id, role_id) VALUES (?, ?, ?) ON CONFLICT(org_id, user_id, role_id) DO NOTHING`,
    [orgId, userId, roleId],
  );
  return result.changes;
}

export async function listMemberPermissionCodes(
  userId: number,
  orgId: number,
  database: AsyncQueryable = asyncDb,
): Promise<OrgPermissionRow[]> {
  return database.all<OrgPermissionRow>(`SELECT p.code FROM org_members om
     JOIN roles r ON r.id = om.role_id AND r.enabled = 1
     JOIN role_permissions rp ON rp.role_id = r.id
     JOIN permissions p ON p.id = rp.permission_id
     WHERE om.user_id = ? AND om.org_id = ?`, [userId, orgId]);
}

export async function findProjectRef(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectRefRow | undefined> {
  return database.get<ProjectRefRow>(`SELECT id, name, org_id FROM projects WHERE id = ?`, [projectId]);
}

export async function updateProjectOrganization(
  projectId: number,
  orgId: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE projects SET org_id = ?, updated_at = ? WHERE id = ?`, [orgId, updatedAt, projectId]);
}

export async function findUserDisplayName(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ name: string } | undefined> {
  return database.get<{ name: string }>(`SELECT COALESCE(display_name, username) AS name FROM users WHERE id = ?`, [userId]);
}
