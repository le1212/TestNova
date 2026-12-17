/** 研发协作域数据访问：成员、迭代、需求导航、任务、发布与质量门禁。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';

export interface IterationRow {
  id: number;
  project_id: number;
  name: string;
  status: string;
  start_date: string | null;
  end_date: string | null;
  owner_user_id: number | null;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface DevTaskRow {
  id: number;
  project_id: number;
  title: string;
  status: string;
  priority: string;
  assignee_user_id: number | null;
  estimate_hours: number | null;
  result: string;
  requirement_id: number | null;
  requirement_point_id: number | null;
  defect_id: number | null;
  endpoint_id: number | null;
  iteration_id: number | null;
  [key: string]: unknown;
}

export interface ReleaseRow {
  id: number;
  project_id: number;
  version_id: number | null;
  name: string;
  status: string;
  rollback_plan: string;
  [key: string]: unknown;
}

export async function listCollaborationMembers(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all(
    `SELECT u.id, u.username, u.display_name,
      (SELECT GROUP_CONCAT(r.code) FROM project_members pm2 JOIN roles r ON r.id = pm2.role_id
        WHERE pm2.project_id = pm.project_id AND pm2.user_id = pm.user_id) AS role_codes
    FROM project_members pm
    JOIN users u ON u.id = pm.user_id
    WHERE pm.project_id = ? AND u.status = 'active'
    GROUP BY u.id ORDER BY u.display_name, u.id`,
    [projectId],
  );
}

export async function listIterationRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<IterationRow[]> {
  return database.all<IterationRow>(
    `SELECT i.*, u.display_name AS owner_name FROM iterations i LEFT JOIN users u ON u.id=i.owner_user_id WHERE i.project_id=? ORDER BY i.id DESC`,
    [projectId],
  );
}

export async function findIterationById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<IterationRow | undefined> {
  return database.get<IterationRow>(`SELECT * FROM iterations WHERE id=?`, [id]);
}

export async function insertIterationRow(
  input: {
    projectId: number;
    name: string;
    status: string;
    startDate: string | null;
    endDate: string | null;
    ownerUserId: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO iterations(project_id,name,status,start_date,end_date,owner_user_id) VALUES(?,?,?,?,?,?)`,
    [input.projectId, input.name, input.status, input.startDate, input.endDate, input.ownerUserId],
  );
  return Number(result.lastInsertRowid);
}

export async function updateIterationRow(
  input: {
    id: number;
    name: string;
    status: string;
    startDate: string | null;
    endDate: string | null;
    ownerUserId: number | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE iterations SET name=?, status=?, start_date=?, end_date=?, owner_user_id=?, updated_at=? WHERE id=?`,
    [input.name, input.status, input.startDate, input.endDate, input.ownerUserId, input.updatedAt, input.id],
  );
}

export async function countIterationTasks(
  iterationId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(`SELECT COUNT(*) AS n FROM dev_tasks WHERE iteration_id=?`, [iterationId]);
  return Number(row?.n || 0);
}

export async function deleteIterationRow(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM iterations WHERE id=?`, [id]);
}

export async function listRequirementTreeDocs(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all(
    `SELECT r.id, r.name, r.endpoint_id, e.name AS endpoint_name, COUNT(p.id) AS point_total
    FROM requirements r LEFT JOIN project_endpoints e ON e.id = r.endpoint_id
    LEFT JOIN requirement_points p ON p.requirement_id = r.id
    WHERE r.project_id = ? GROUP BY r.id ORDER BY r.id DESC`,
    [projectId],
  );
}

export async function listRequirementTreeCategories(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ requirement_id: number; category: string; point_total: number }>> {
  return database.all(
    `SELECT p.requirement_id, IFNULL(NULLIF(TRIM(p.category), ''), '未分类') AS category, COUNT(*) AS point_total
    FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
    WHERE r.project_id = ? GROUP BY p.requirement_id, category ORDER BY MIN(p.sort), category`,
    [projectId],
  );
}

const POINT_ENDPOINT_SQL = `p.endpoint_id AS explicit_endpoint_id,
      (SELECT GROUP_CONCAT(DISTINCT cep.endpoint_id) FROM cases c
        JOIN case_endpoints cep ON cep.case_id = c.id
        WHERE c.requirement_point_id = p.id AND c.deleted_at IS NULL) AS derived_endpoint_ids,
      COALESCE(pe.name, (SELECT GROUP_CONCAT(DISTINCT ce.name) FROM cases c
        JOIN case_endpoints cep ON cep.case_id = c.id JOIN project_endpoints ce ON ce.id = cep.endpoint_id
        WHERE c.requirement_point_id = p.id AND c.deleted_at IS NULL)) AS endpoint_names`;

const POINT_JOINS = `LEFT JOIN project_endpoints pe ON pe.id = p.endpoint_id`;

export interface RequirementPointFilter {
  projectId: number;
  requirementId: number | null;
  category: string;
  keyword: string;
  endpointId: number | null;
  limit: number;
}

export async function listCollaborationRequirementPoints(
  filter: RequirementPointFilter,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  const conditions = ['r.project_id = ?'];
  const params: Array<string | number> = [filter.projectId];
  if (filter.requirementId) { conditions.push('p.requirement_id = ?'); params.push(filter.requirementId); }
  if (filter.category) { conditions.push(`IFNULL(NULLIF(TRIM(p.category), ''), '未分类') = ?`); params.push(filter.category); }
  if (filter.keyword) {
    conditions.push('(p.title LIKE ? OR p.description LIKE ? OR r.name LIKE ?)');
    params.push(`%${filter.keyword}%`, `%${filter.keyword}%`, `%${filter.keyword}%`);
  }
  if (filter.endpointId) {
    conditions.push(`(p.endpoint_id = ? OR EXISTS (SELECT 1 FROM cases c JOIN case_endpoints cep ON cep.case_id = c.id
      WHERE c.requirement_point_id = p.id AND c.deleted_at IS NULL AND cep.endpoint_id = ?))`);
    params.push(filter.endpointId, filter.endpointId);
  }
  params.push(filter.limit);
  return database.all(
    `SELECT p.id, p.title, p.priority, p.status, p.requirement_id, r.name AS requirement_name,
      IFNULL(NULLIF(TRIM(p.category), ''), '未分类') AS category, ${POINT_ENDPOINT_SQL},
      (SELECT COUNT(*) FROM cases c WHERE c.requirement_point_id = p.id AND c.deleted_at IS NULL) AS case_count
    FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id ${POINT_JOINS}
    WHERE ${conditions.join(' AND ')} ORDER BY r.id DESC, p.sort, p.id LIMIT ?`,
    params,
  );
}

export async function findCollaborationRequirementPoint(
  pointId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; requirement_id: number } | undefined> {
  return database.get(
    `SELECT p.id, p.requirement_id FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id WHERE p.id = ? AND r.project_id = ?`,
    [pointId, projectId],
  );
}

export async function isActiveProjectMember(
  projectId: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return Boolean(await database.get(
    `SELECT 1 FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE pm.project_id=? AND pm.user_id=? AND u.status='active'`,
    [projectId, userId],
  ));
}

export async function defectExistsInProject(
  defectId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return Boolean(await database.get(
    `SELECT 1 FROM defects WHERE id = ? AND project_id = ? AND deleted_at IS NULL`,
    [defectId, projectId],
  ));
}

export async function endpointExistsInProject(
  endpointId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return Boolean(await database.get(
    `SELECT 1 FROM project_endpoints WHERE id = ? AND project_id = ?`,
    [endpointId, projectId],
  ));
}

export async function listDevTaskRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all(
    `SELECT t.*, u.display_name AS assignee_name, i.name AS iteration_name,
      d.defect_no AS defect_no, d.title AS defect_title,
      rq.name AS requirement_name, rp.title AS requirement_point_title,
      IFNULL(NULLIF(TRIM(rp.category), ''), '') AS requirement_point_category,
      ep.name AS endpoint_name
    FROM dev_tasks t
    LEFT JOIN users u ON u.id=t.assignee_user_id
    LEFT JOIN iterations i ON i.id=t.iteration_id
    LEFT JOIN defects d ON d.id=t.defect_id
    LEFT JOIN requirements rq ON rq.id=t.requirement_id
    LEFT JOIN requirement_points rp ON rp.id=t.requirement_point_id
    LEFT JOIN project_endpoints ep ON ep.id=t.endpoint_id
    WHERE t.project_id=? ORDER BY t.updated_at DESC, t.id DESC`,
    [projectId],
  );
}

export async function findDevTaskById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<DevTaskRow | undefined> {
  return database.get<DevTaskRow>(`SELECT * FROM dev_tasks WHERE id=?`, [id]);
}

export async function insertDevTaskRow(
  input: {
    projectId: number;
    iterationId: number | null;
    requirementId: number | null;
    requirementPointId: number | null;
    defectId: number | null;
    endpointId: number | null;
    title: string;
    taskType: string;
    priority: string;
    status: string;
    assigneeUserId: number | null;
    estimateHours: SqlParam;
    result: string;
    createdByUserId: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO dev_tasks(project_id,iteration_id,requirement_id,requirement_point_id,defect_id,endpoint_id,title,task_type,priority,status,assignee_user_id,estimate_hours,result,created_by_user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      input.projectId, input.iterationId, input.requirementId, input.requirementPointId, input.defectId,
      input.endpointId, input.title, input.taskType, input.priority, input.status, input.assigneeUserId,
      input.estimateHours, input.result, input.createdByUserId,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function updateDevTaskRow(
  input: {
    id: number;
    title: string;
    status: string;
    priority: string;
    assigneeUserId: number | null;
    estimateHours: SqlParam;
    result: string;
    requirementId: number | null;
    requirementPointId: number | null;
    defectId: number | null;
    endpointId: number | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE dev_tasks SET title=?, status=?, priority=?, assignee_user_id=?, estimate_hours=?, result=?, requirement_id=?, requirement_point_id=?, defect_id=?, endpoint_id=?, updated_at=? WHERE id=?`,
    [
      input.title, input.status, input.priority, input.assigneeUserId, input.estimateHours, input.result,
      input.requirementId, input.requirementPointId, input.defectId, input.endpointId, input.updatedAt, input.id,
    ],
  );
}

export async function deleteDevTaskRow(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM dev_tasks WHERE id=?`, [id]);
}

export async function listReleaseRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all(
    `SELECT r.*, v.name AS version_name, u.display_name AS approver_name FROM releases r LEFT JOIN versions v ON v.id=r.version_id LEFT JOIN users u ON u.id=r.approved_by_user_id WHERE r.project_id=? ORDER BY r.id DESC`,
    [projectId],
  );
}

export async function insertReleaseRow(
  input: { projectId: number; versionId: number | null; name: string; status: string; rollbackPlan: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO releases(project_id,version_id,name,status,rollback_plan) VALUES(?,?,?,?,?)`,
    [input.projectId, input.versionId, input.name, input.status, input.rollbackPlan],
  );
  return Number(result.lastInsertRowid);
}

export async function findReleaseById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<ReleaseRow | undefined> {
  return database.get<ReleaseRow>(`SELECT * FROM releases WHERE id=?`, [id]);
}

export async function countReleaseGateBlockers(
  release: { project_id: number; version_id: number | null },
  openStatuses: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, number>> {
  const open = `status IN (${openStatuses.map((status) => `'${status}'`).join(',')})`;
  const live = 'deleted_at IS NULL';
  const [p0, overdue, pending, blocked, unexecuted] = await Promise.all([
    database.get<{ n: number }>(`SELECT COUNT(*) AS n FROM defects WHERE project_id=? AND ${live} AND priority IN ('P0','P1') AND ${open}`, [release.project_id]),
    database.get<{ n: number }>(`SELECT COUNT(*) AS n FROM defects WHERE project_id=? AND ${live} AND ${open} AND target_fix_date IS NOT NULL AND date(target_fix_date) < date('now','localtime')`, [release.project_id]),
    database.get<{ n: number }>(`SELECT COUNT(*) AS n FROM defects WHERE project_id=? AND ${live} AND status IN ('resolved','pending_verification')`, [release.project_id]),
    // 被阻塞缺陷（P1.5 关联类型挂接）：通过阻塞关系指向「未闭环缺陷」的阻塞者计数
    database.get<{ n: number }>(`
      SELECT COUNT(DISTINCT dc.defect_id) AS n
      FROM defect_cases dc
      JOIN defect_cases dc2 ON dc2.case_id = dc.case_id AND dc2.defect_id != dc.defect_id AND dc2.relation_type = 'blocks'
      JOIN defects blocker ON blocker.id = dc2.defect_id AND blocker.deleted_at IS NULL AND blocker.status IN (${openStatuses.map((status) => `'${status}'`).join(',')})
      JOIN defects blocked ON blocked.id = dc.defect_id AND blocked.deleted_at IS NULL AND blocked.status IN (${openStatuses.map((status) => `'${status}'`).join(',')})
      WHERE dc.relation_type IN ('blocks','found_by','relates','duplicates') AND blocked.project_id = ?
    `, [release.project_id]),
    release.version_id
      ? database.get<{ n: number }>(`SELECT COUNT(*) AS n FROM version_cases vc WHERE vc.version_id=? AND NOT EXISTS (SELECT 1 FROM exec_records er WHERE er.case_id=vc.case_id AND er.version_id=? AND er.result != 'unexecuted')`, [release.version_id, release.version_id])
      : Promise.resolve({ n: 0 }),
  ]);
  return {
    p0_p1: Number(p0?.n || 0),
    overdue: Number(overdue?.n || 0),
    pending_verification: Number(pending?.n || 0),
    blocked: Number(blocked?.n || 0),
    unexecuted: Number(unexecuted?.n || 0),
  };
}

export async function approveReleaseRow(
  input: {
    id: number;
    gateSnapshot: string;
    approvedByUserId: number;
    approvedAt: string;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE releases SET status='approved', gate_snapshot=?, approved_by_user_id=?, approved_at=?, updated_at=? WHERE id=?`,
    [input.gateSnapshot, input.approvedByUserId, input.approvedAt, input.updatedAt, input.id],
  );
}
