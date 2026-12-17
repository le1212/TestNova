/**
 * 系统设置域数据访问：用户资料/密码、账号与角色、项目成员、系统设置 KV、
 * 审计日志查询、备份恢复的 SQL 与行映射。
 * 只包含 SQL 与行映射，不含业务规则与 HTTP 语义；每个函数最后一个参数可注入连接，
 * 便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import Database from 'better-sqlite3';
import { db, asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';
import { findUserStatus } from '../../organizations/public.js';

/* ---------- 行类型 ---------- */

export interface UserProfileRow {
  username: string;
  display_name: string | null;
  role: string;
  created_at: string;
  project_count: number;
}

export interface UserListRow {
  id: number;
  username: string;
  display_name: string | null;
  role: string;
  status: string;
  last_login_at: string | null;
  created_at: string;
  project_count: number;
}

export interface UserIdentityRow {
  id: number;
  status: string;
}

export interface UserSummaryRow {
  id: number;
  username: string;
  display_name: string | null;
  status: string;
}

export interface UserPasswordRow {
  password_hash: string;
}

export interface RoleRow {
  id: number;
  name: string;
  code: string;
  description: string;
  scope: string;
  is_builtin: number;
  enabled: number;
  [key: string]: unknown;
}

export interface RoleListRow extends RoleRow {
  assignment_count: number;
}

export interface PermissionRow {
  id?: number;
  code: string;
  resource: string;
  action: string;
  description: string;
  scope: string;
}

export interface PermissionIdRow {
  id: number;
}

export interface ProjectMemberRoleRow {
  user_id: number;
  username: string;
  display_name: string | null;
  status: string;
  role_id: number;
  role_name: string;
  role_code: string;
}

export interface EnabledProjectRoleRow {
  id: number;
  code: string;
}

export interface UserFootprintRow {
  label: string;
  n: number;
}

export interface AuditLogQuery {
  action?: string;
  user?: string;
}

export interface AuditLogRow {
  id: number;
  [key: string]: unknown;
}

export interface BackupTableRow {
  [column: string]: unknown;
}

/* ---------- settings KV ---------- */

/** 单键读写由本模块 repositories/settingsStore 统一提供（调度器经 public 契约复用）。 */
export { findSettingValue, upsertSettingValue } from './settingsStore.js';

export async function findSettingValues(
  keys: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<Map<string, string | null>> {
  const values = new Map<string, string | null>();
  if (!keys.length) return values;
  const placeholders = keys.map(() => '?').join(', ');
  const rows = await database.all<{ key: string; value: string | null }>(
    `SELECT \`key\`, value FROM settings WHERE \`key\` IN (${placeholders})`,
    [...keys],
  );
  for (const row of rows) values.set(row.key, row.value);
  return values;
}

/* ---------- 用户资料 / 密码 / 账号 ---------- */

export async function findUserProfile(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<UserProfileRow | undefined> {
  return database.get<UserProfileRow>(
    `SELECT u.username, u.display_name, u.role, u.created_at,
       (SELECT COUNT(*) FROM project_members pm WHERE pm.user_id = u.id) AS project_count
     FROM users u WHERE u.id = ?`,
    [userId],
  );
}

export async function updateUserDisplayName(
  userId: number,
  displayName: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE users SET display_name = ? WHERE id = ?`, [displayName, userId]);
}

export async function findUserPasswordHash(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<UserPasswordRow | undefined> {
  return database.get<UserPasswordRow>(`SELECT password_hash FROM users WHERE id = ?`, [userId]);
}

/** 修改密码：bumpSession 用于管理员重置时立即失效既有会话。 */
export async function updateUserPasswordHash(
  userId: number,
  passwordHash: string,
  bumpSession: boolean,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  const sessionSql = bumpSession ? `, session_version = session_version + 1` : '';
  await database.run(`UPDATE users SET password_hash = ?${sessionSql} WHERE id = ?`, [passwordHash, userId]);
}

export async function listUsers(database: AsyncQueryable = asyncDb): Promise<UserListRow[]> {
  return database.all<UserListRow>(
    `SELECT u.id, u.username, u.display_name, u.role, u.status, u.last_login_at, u.created_at,
       (SELECT COUNT(*) FROM project_members pm WHERE pm.user_id = u.id) AS project_count
     FROM users u ORDER BY u.id`,
  );
}

export async function findUserIdentity(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<UserIdentityRow | undefined> {
  return findUserStatus(userId, database);
}

export async function findUserSummary(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<UserSummaryRow | undefined> {
  return database.get<UserSummaryRow>(`SELECT id, username, display_name, status FROM users WHERE id = ?`, [userId]);
}

export async function findUserUsername(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ username: string } | undefined> {
  return database.get<{ username: string }>(`SELECT username FROM users WHERE id = ?`, [userId]);
}

export async function findUserIdByUsername(
  username: string,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  const row = await database.get<{ id: number }>(`SELECT id FROM users WHERE username = ?`, [username]);
  return row ? row.id : null;
}

export async function insertUser(
  input: {
    username: string;
    passwordHash: string;
    displayName: string;
    legacyRole: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)`,
    [input.username, input.passwordHash, input.displayName, input.legacyRole],
  );
  return result.lastInsertRowid;
}

export async function updateUserStatus(
  userId: number,
  status: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE users SET status = ?, session_version = session_version + 1 WHERE id = ?`, [status, userId]);
}

export async function deleteUserById(userId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM users WHERE id = ?`, [userId]);
}

export async function countActiveAdmins(database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM user_role_assignments ura
     JOIN users u ON u.id = ura.user_id
     JOIN roles r ON r.id = ura.role_id
     WHERE r.code = 'system_admin' AND r.enabled = 1 AND u.status = 'active'`,
  );
  return Number(row?.n || 0);
}

/** 强足迹（团队资产归属）计数：存在任一非零项即拒绝删除账号。 */
export async function listUserFootprintCounts(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<UserFootprintRow[]> {
  return database.all<UserFootprintRow>(
    `SELECT '缺陷' AS label, COUNT(*) AS n
       FROM defects WHERE reporter_user_id = ? OR assignee_user_id = ? OR resolver_user_id = ?
     UNION ALL
     SELECT '执行记录', COUNT(*) FROM round_case_execution WHERE executor_user_id = ?
     UNION ALL
     SELECT '版本用例指派', COUNT(*) FROM version_case_assignments WHERE assignee_user_id = ?
     UNION ALL
     SELECT '自动化场景', COUNT(*) FROM automation_scenarios WHERE owner_user_id = ?
     UNION ALL
     SELECT '导入批次',
       (SELECT COUNT(*) FROM import_sessions WHERE created_by = ?) +
       (SELECT COUNT(*) FROM import_batches WHERE created_by = ?)
     UNION ALL
     SELECT '版本风险', COUNT(*) FROM version_risks WHERE created_by_user_id = ?`,
    [userId, userId, userId, userId, userId, userId, userId, userId, userId],
  );
}

export async function listUserAttachmentStorageKeys(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string[]> {
  const rows = await database.all<{ storage_key: string }>(
    `SELECT storage_key FROM ai_attachments WHERE owner_user_id = ?`,
    [userId],
  );
  return rows.map((row) => row.storage_key);
}

/* ---------- 角色 / 权限 ---------- */

export async function listRolesWithAssignmentCounts(
  database: AsyncQueryable = asyncDb,
): Promise<RoleListRow[]> {
  return database.all<RoleListRow>(
    `SELECT r.id, r.name, r.code, r.description, r.scope, r.is_builtin, r.enabled,
       COUNT(DISTINCT ura.user_id) AS assignment_count
     FROM roles r LEFT JOIN user_role_assignments ura ON ura.role_id = r.id
     GROUP BY r.id ORDER BY r.is_builtin DESC, r.name`,
  );
}

export async function listPermissions(database: AsyncQueryable = asyncDb): Promise<PermissionRow[]> {
  return database.all<PermissionRow>(
    `SELECT p.code, p.resource, p.action, p.description, p.scope FROM permissions p ORDER BY p.resource, p.action`,
  );
}

export async function listPermissionCodes(
  codes: readonly string[],
  scope: string,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ code: string }>> {
  if (!codes.length) return [];
  const placeholders = codes.map(() => '?').join(',');
  return database.all<{ code: string }>(
    `SELECT code FROM permissions WHERE code IN (${placeholders}) AND scope = ?`,
    [...codes, scope],
  );
}

export async function listPermissionIdsByCodes(
  codes: readonly string[],
  scope: string,
  database: AsyncQueryable = asyncDb,
): Promise<PermissionIdRow[]> {
  if (!codes.length) return [];
  const placeholders = codes.map(() => '?').join(',');
  return database.all<PermissionIdRow>(
    `SELECT id FROM permissions WHERE code IN (${placeholders}) AND scope = ?`,
    [...codes, scope],
  );
}

export async function findPermissionIdByCode(
  code: string,
  database: AsyncQueryable = asyncDb,
): Promise<PermissionIdRow | undefined> {
  return database.get<PermissionIdRow>(`SELECT id FROM permissions WHERE code = ?`, [code]);
}

export async function findRoleById(
  roleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RoleRow | undefined> {
  return database.get<RoleRow>(`SELECT * FROM roles WHERE id = ?`, [roleId]);
}

export async function findRoleIdByCode(
  code: string,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  const row = await database.get<{ id: number }>(`SELECT id FROM roles WHERE code = ?`, [code]);
  return row ? row.id : null;
}

export async function insertRole(
  input: { name: string; code: string; description: string; scope: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO roles(name, code, description, scope, is_builtin) VALUES (?, ?, ?, ?, 0)`,
    [input.name, input.code, input.description, input.scope],
  );
  return result.lastInsertRowid;
}

export async function updateRoleFields(
  input: { id: number; name: string; description: string; enabled: number },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE roles SET name = ?, description = ?, enabled = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
    [input.name, input.description, input.enabled, input.id],
  );
}

export async function deleteRolePermissions(roleId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM role_permissions WHERE role_id = ?`, [roleId]);
}

export async function insertRolePermission(
  roleId: number,
  permissionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT INTO role_permissions(role_id, permission_id) VALUES (?, ?)`, [roleId, permissionId]);
}

export async function insertUserRoleAssignment(
  userId: number,
  roleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO user_role_assignments(user_id, role_id, scope_type, scope_id) VALUES (?, ?, 'system', NULL)`,
    [userId, roleId],
  );
}

/* ---------- 项目成员 ---------- */

export async function listProjectMemberRoleRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectMemberRoleRow[]> {
  return database.all<ProjectMemberRoleRow>(
    `SELECT u.id AS user_id, u.username, u.display_name, u.status,
       r.id AS role_id, r.name AS role_name, r.code AS role_code
     FROM project_members pm
     JOIN users u ON u.id = pm.user_id
     JOIN roles r ON r.id = pm.role_id
     WHERE pm.project_id = ? ORDER BY u.id, r.name`,
    [projectId],
  );
}

export async function listEnabledProjectRolesByCodes(
  codes: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<EnabledProjectRoleRow[]> {
  if (!codes.length) return [];
  const placeholders = codes.map(() => '?').join(',');
  return database.all<EnabledProjectRoleRow>(
    `SELECT id, code FROM roles WHERE code IN (${placeholders}) AND scope = 'project' AND enabled = 1`,
    [...codes],
  );
}

export { deleteProjectMember } from '../../projects/index.js';

export async function insertProjectMember(
  projectId: number,
  userId: number,
  roleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO project_members(project_id, user_id, role_id) VALUES (?, ?, ?)`,
    [projectId, userId, roleId],
  );
}

/* ---------- 审计日志 ---------- */

function auditLogFilter(query: AuditLogQuery): { where: string; params: Array<string | number> } {
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (query.action) {
    conditions.push('action LIKE ?');
    params.push(`%${query.action}%`);
  }
  if (query.user) {
    conditions.push('user LIKE ?');
    params.push(`%${query.user}%`);
  }
  return { where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

export async function countAuditLogs(
  query: AuditLogQuery,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const filter = auditLogFilter(query);
  const row = await database.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_logs ${filter.where}`, filter.params);
  return Number(row?.n || 0);
}

export async function listAuditLogs(
  query: AuditLogQuery,
  pageSize: number,
  offset: number,
  database: AsyncQueryable = asyncDb,
): Promise<AuditLogRow[]> {
  const filter = auditLogFilter(query);
  return database.all<AuditLogRow>(
    `SELECT * FROM audit_logs ${filter.where} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...filter.params, pageSize, offset],
  );
}

/* ---------- 备份 / 恢复 ---------- */

/** 备份导出用只读连接：WAL 下开启读事务后得到开始读取那一刻的一致快照。 */
export function openReadOnlySnapshot(source: Database.Database = db): Database.Database | null {
  if (!source.name || source.name === ':memory:') return null;
  const snapshot = new Database(source.name, { readonly: true });
  try {
    snapshot.exec('BEGIN');
    return snapshot;
  } catch (error) {
    snapshot.close();
    throw error;
  }
}

/** 恢复单表：先清空再逐行写回；列名白名单化，跳过非对象行。 */
export async function replaceTableRows(
  table: string,
  rows: readonly BackupTableRow[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error(`非法备份表名：${table}`);
  await database.run(`DELETE FROM ${table}`);
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const columns = Object.keys(row).filter((column) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(column));
    if (!columns.length) continue;
    const placeholders = columns.map(() => '?').join(', ');
    await database.run(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`,
      columns.map((column) => row[column] as SqlParam),
    );
  }
}

export async function countForeignKeyViolations(database: AsyncQueryable = asyncDb): Promise<number> {
  const rows = await database.all<unknown>(`PRAGMA foreign_key_check`);
  return rows.length;
}

/** 恢复后需要重建向量索引的分块所属项目。 */
export async function listProjectsWithPendingEmbeddings(
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ project_id: number }>(
    `SELECT DISTINCT project_id FROM ai_chunks
     WHERE embedding_status = 'pending' AND embedding_vec IS NULL AND embedding IS NULL`,
  );
  return rows.map((row) => row.project_id);
}
