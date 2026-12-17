/** MCP 项目列表/搜索：管理员直通，普通用户按成员关系过滤（可见性谓词唯一事实源在 ./projectVisibility）。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { projectMemberVisibilitySql } from './projectVisibility.js';

/** 项目列表：管理员直通；普通用户按成员关系过滤，并带本人项目角色。 */
export async function listProjectsForMcp(userId: number, isAdmin: boolean, database: AsyncQueryable = asyncDb): Promise<Record<string, unknown>[]> {
  const scoped = isAdmin ? '' : `WHERE ${projectMemberVisibilitySql}`;
  const params: Array<string | number> = [];
  if (!isAdmin) params.push(userId);
  return (await database.all(`SELECT p.id, p.name, p.code, p.description, p.status, p.created_at,
      (SELECT COUNT(*) FROM cases c WHERE c.project_id = p.id AND c.deleted_at IS NULL) AS case_count,
      (SELECT COUNT(*) FROM versions v WHERE v.project_id = p.id) AS version_count,
      (SELECT GROUP_CONCAT(r.name) FROM project_members pm JOIN roles r ON r.id = pm.role_id
       WHERE pm.project_id = p.id AND pm.user_id = ?) AS my_role_names
     FROM projects p ${scoped} ORDER BY p.status = 'active' DESC, p.created_at DESC`, [...params, userId])) as Record<string, unknown>[];
}

/** 按名称/编码模糊定位可见项目（最多 10 条）。 */
export async function searchProjectsForMcp(keyword: string, userId: number, isAdmin: boolean, database: AsyncQueryable = asyncDb): Promise<Record<string, unknown>[]> {
  const scoped = isAdmin ? '' : `AND ${projectMemberVisibilitySql}`;
  const params: Array<string | number> = [];
  if (!isAdmin) params.push(userId);
  return (await database.all(`SELECT p.id, p.name, p.code, p.status,
      (SELECT GROUP_CONCAT(r.name) FROM project_members pm JOIN roles r ON r.id = pm.role_id
       WHERE pm.project_id = p.id AND pm.user_id = ?) AS my_role_names
     FROM projects p
     WHERE (p.name LIKE ? OR p.code LIKE ?) ${scoped}
     ORDER BY p.status = 'active' DESC, p.created_at DESC LIMIT 10`, [userId, keyword, keyword, ...params])) as Record<string, unknown>[];
}
