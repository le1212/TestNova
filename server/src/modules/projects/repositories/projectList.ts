/**
 * 项目列表读模型：聚合前先收窄可见项目，管理员全量、普通用户仅项目成员范围。
 * 每张表最多扫描可见项目相关的数据，响应字段形状保持不变。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type { ProjectListRow } from './projects.js';
import { projectMemberVisibilitySql } from './projectVisibility.js';

/** 项目列表：系统管理员看全部，普通用户只看自己所属项目；附带用例/版本/模块计数与我的角色。 */
export async function listProjectSummaries(
  userId: number,
  isSysAdmin: boolean,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectListRow[]> {
  const visibilityFilter = isSysAdmin ? '' : `AND ${projectMemberVisibilitySql}`;
  const visibilityParams = isSysAdmin ? [] : [userId];
  // 子查询先限可见项目，再聚合；避免为了返回少量项目而 GROUP BY 全库数据。
  return database.all<ProjectListRow>(`WITH visible_projects AS (
         SELECT * FROM projects p WHERE 1 = 1 ${visibilityFilter}
       ), case_counts AS (
         SELECT c.project_id, COUNT(*) AS n FROM cases c
         JOIN visible_projects p ON p.id = c.project_id
         WHERE c.deleted_at IS NULL GROUP BY c.project_id
       ),
       version_counts AS (
         SELECT v.project_id, COUNT(*) AS n FROM versions v
         JOIN visible_projects p ON p.id = v.project_id GROUP BY v.project_id
       ),
       module_counts AS (
         SELECT m.project_id, COUNT(*) AS n FROM modules m
         JOIN visible_projects p ON p.id = m.project_id GROUP BY m.project_id
       ),
       last_exec AS (
         SELECT c.project_id, MAX(er.executed_at) AS last_executed_at
         FROM exec_records er JOIN cases c ON c.id = er.case_id
         JOIN visible_projects p ON p.id = c.project_id
         GROUP BY c.project_id
       ),
       my_roles AS (
         SELECT pm.project_id, GROUP_CONCAT(r.code) AS codes
         FROM project_members pm JOIN roles r ON r.id = pm.role_id
         WHERE pm.user_id = ? GROUP BY pm.project_id
       ),
       my_permissions AS (
         SELECT pm.project_id, GROUP_CONCAT(p.code) AS codes
         FROM project_members pm
         JOIN role_permissions rp ON rp.role_id = pm.role_id
         JOIN permissions p ON p.id = rp.permission_id
         JOIN roles r ON r.id = pm.role_id AND r.enabled = 1
         WHERE pm.user_id = ? GROUP BY pm.project_id
       )
       SELECT p.*,
         COALESCE(cc.n, 0) AS case_count,
         COALESCE(vc.n, 0) AS version_count,
         COALESCE(mc.n, 0) AS module_count,
         le.last_executed_at,
         mr.codes AS my_role_codes,
         mp.codes AS my_permissions
       FROM visible_projects p
       LEFT JOIN case_counts cc ON cc.project_id = p.id
       LEFT JOIN version_counts vc ON vc.project_id = p.id
       LEFT JOIN module_counts mc ON mc.project_id = p.id
       LEFT JOIN last_exec le ON le.project_id = p.id
       LEFT JOIN my_roles mr ON mr.project_id = p.id
       LEFT JOIN my_permissions mp ON mp.project_id = p.id
       ORDER BY p.status = 'active' DESC, p.created_at DESC`, [userId, userId, ...visibilityParams]);
}
