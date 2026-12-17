/** 项目成员与项目角色读取/移除。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ProjectScopeRoleRow {
  code: string;
  name: string;
  description: string;
}

export interface ProjectMemberRoleRow {
  user_id: number;
  username: string;
  display_name: string;
  status: string;
  role_code: string;
  role_name: string;
}

export interface AssignableUserRow {
  id: number;
  username: string;
  display_name: string;
  status: string;
}

export async function listProjectScopeRoles(database: AsyncQueryable = asyncDb): Promise<ProjectScopeRoleRow[]> {
  return database.all<ProjectScopeRoleRow>(
    `SELECT code, name, description FROM roles WHERE scope = 'project' AND enabled = 1 ORDER BY is_builtin DESC, id`,
  );
}

export async function listProjectMemberRoles(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectMemberRoleRow[]> {
  return database.all<ProjectMemberRoleRow>(`SELECT pm.user_id, u.username, u.display_name, u.status, r.code AS role_code, r.name AS role_name
     FROM project_members pm
     JOIN users u ON u.id = pm.user_id
     JOIN roles r ON r.id = pm.role_id
     WHERE pm.project_id = ? ORDER BY u.id, r.id`, [projectId]);
}

export async function listAssignableUsers(database: AsyncQueryable = asyncDb): Promise<AssignableUserRow[]> {
  return database.all<AssignableUserRow>(
    `SELECT id, username, display_name, status FROM users WHERE status = 'active' ORDER BY id`,
  );
}


export const DELETE_PROJECT_MEMBER_SQL = `DELETE FROM project_members WHERE project_id = ? AND user_id = ?`;

export async function deleteProjectMember(
  projectId: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(DELETE_PROJECT_MEMBER_SQL, [projectId, userId]);
  return result.changes;
}

