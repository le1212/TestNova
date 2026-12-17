/** 缺陷仓储 · 列表分页/评论/解链/软删除/详情读模型。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';
import { OPEN_DEFECT_STATUSES } from '../../../defectStatuses.js';
import { placeholders, inClause, defectOrder } from './sql.js';
import type { DefectRow, DefectListFilters } from './types.js';

export function defectListWhere(
  filters: DefectListFilters,
  openStatuses: string[],
  activeStatuses: string[],
): { where: string; params: SqlParam[] } {
  const conditions = ['d.project_id = ?'];
  const params: SqlParam[] = [filters.projectId];
  conditions.push(filters.deleted ? 'd.deleted_at IS NOT NULL' : 'd.deleted_at IS NULL');
  if (filters.defectId) {
    conditions.push('d.id = ?');
    params.push(filters.defectId);
  }
  if (filters.keyword) {
    const q = `%${filters.keyword}%`;
    conditions.push('(d.defect_no LIKE ? OR d.title LIKE ? OR d.description LIKE ?)');
    params.push(q, q, q);
  }
  const addIn = (column: string, values?: string[]) => {
    if (!values?.length) return;
    conditions.push(`${column} IN (${placeholders(values)})`);
    params.push(...values);
  };
  addIn('d.status', filters.statuses);
  addIn('d.severity', filters.severities);
  addIn('d.priority', filters.priorities);
  addIn('d.defect_type', filters.defectTypes);
  addIn('d.source', filters.sources);
  addIn('d.resolution_type', filters.resolutionTypes);
  if (filters.reporterUserId) {
    conditions.push('d.reporter_user_id = ?');
    params.push(filters.reporterUserId);
  }
  if (filters.verifierUserId) {
    conditions.push('d.verifier_user_id = ?');
    params.push(filters.verifierUserId);
  }
  if (filters.versionId) {
    conditions.push('(d.found_in_version_id = ? OR d.fixed_in_version_id = ? OR EXISTS (SELECT 1 FROM defect_versions dv WHERE dv.defect_id = d.id AND dv.version_id = ?))');
    params.push(filters.versionId, filters.versionId, filters.versionId);
  }
  if (filters.label) {
    conditions.push('d.labels LIKE ?');
    params.push(`%${filters.label}%`);
  }
  if (filters.createdFrom) {
    conditions.push('date(d.created_at) >= date(?)');
    params.push(filters.createdFrom);
  }
  if (filters.createdTo) {
    conditions.push('date(d.created_at) <= date(?)');
    params.push(filters.createdTo);
  }
  if (filters.due === 'overdue') {
    conditions.push(`${inClause('d.status', activeStatuses)} AND d.target_fix_date IS NOT NULL AND date(d.target_fix_date) < date('now','localtime')`);
    params.push(...activeStatuses);
  }
  if (filters.due === 'due_soon') {
    conditions.push(`${inClause('d.status', activeStatuses)} AND d.target_fix_date BETWEEN date('now','localtime') AND date('now','localtime','+3 day')`);
    params.push(...activeStatuses);
  }
  if (filters.view === 'mine') {
    conditions.push(`(d.assignee_user_id = ? OR d.verifier_user_id = ?) AND ${inClause('d.status', openStatuses)}`);
    params.push(filters.userId!, filters.userId!, ...openStatuses);
  }
  if (filters.view === 'unassigned') {
    conditions.push(`d.assignee_user_id IS NULL AND ${inClause('d.status', openStatuses)}`);
    params.push(...openStatuses);
  }
  return { where: conditions.join(' AND '), params };
}

export async function queryDefectPage(
  filters: DefectListFilters,
  openStatuses: string[],
  activeStatuses: string[],
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; rows: DefectRow[] }> {
  const { where, params } = defectListWhere(filters, openStatuses, activeStatuses);
  // COUNT 与分页是两次独立扫描：并发发出，让 MySQL 的连接池/网络等待重叠，
  // 同时避免为省一次往返让 COUNT 成为分页的串行前置瓶颈。
  const order = defectOrder(filters.sortBy || 'default', filters.sortOrder || 'DESC', openStatuses);
  const [countRow, rows] = await Promise.all([
    database.get<{ count?: number }>(`SELECT COUNT(*) AS count FROM defects d WHERE ${where}`, params),
    database.all<DefectRow>(
      `SELECT d.*, ru.display_name AS reporter_name, au.display_name AS assignee_name, vu.display_name AS verifier_name,
        CASE WHEN d.status IN ('resolved', 'pending_verification') THEN d.verifier_user_id ELSE d.assignee_user_id END AS current_node_assignee_id,
        CASE WHEN d.status IN ('resolved', 'pending_verification') THEN vu.display_name ELSE au.display_name END AS current_node_assignee_name,
        fv.name AS found_version_name, fxv.name AS fixed_version_name,
        CASE WHEN d.target_fix_date IS NULL THEN 'none' WHEN date(d.target_fix_date) < date('now','localtime') THEN 'overdue'
          WHEN date(d.target_fix_date) <= date('now','localtime','+3 day') THEN 'due_soon' ELSE 'on_track' END AS due_state,
        (SELECT COUNT(*) FROM defect_cases dc WHERE dc.defect_id = d.id) AS case_count,
        (SELECT COUNT(*) FROM defect_exec_records de WHERE de.defect_id = d.id) AS execution_count,
        (SELECT COUNT(*) FROM defect_requirements dr WHERE dr.defect_id = d.id) AS requirement_count,
        (SELECT COUNT(*) FROM defect_versions dv WHERE dv.defect_id = d.id) AS version_count,
        CAST((julianday('now','localtime') - julianday(d.created_at)) AS INTEGER) AS age_days
       FROM defects d
       LEFT JOIN users ru ON ru.id = d.reporter_user_id
       LEFT JOIN users au ON au.id = d.assignee_user_id
       LEFT JOIN users vu ON vu.id = d.verifier_user_id
       LEFT JOIN versions fv ON fv.id = d.found_in_version_id
       LEFT JOIN versions fxv ON fxv.id = d.fixed_in_version_id
       WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...params, filters.pageSize || 50, filters.offset || 0],
    ),
  ]);
  return { total: Number(countRow?.count || 0), rows };
}

/* ---------------- 队列相邻缺陷 ---------------- */

/**
 * 队列相邻缺陷：与缺陷队列默认排序（列表不传 sort_by 时的口径）严格一致——
 * 复用同一个 defectOrder 表达式并在窗口函数里取序号相邻行，而不是按 id 猜相邻
 * （默认排序按 开放状态→优先级→逾期→计划日期，id 只是最后 tiebreaker）。
 * 上一条 = 列表里更靠上的一条。
 */
export async function findDefectNeighbors(projectId: number, defectId: number, database: AsyncQueryable = asyncDb): Promise<{
  prev: { id: number; defect_no: string; title: string } | null;
  next: { id: number; defect_no: string; title: string } | null;
}> {
  const order = defectOrder('default', 'DESC', [...OPEN_DEFECT_STATUSES]);
  const rows = await database.all<{ dir: 'prev' | 'next'; id: number; defect_no: string; title: string }>(
    `WITH ordered AS (
       SELECT d.id, d.defect_no, d.title, ROW_NUMBER() OVER (ORDER BY ${order}) AS rn
       FROM defects d
       WHERE d.project_id = ? AND d.deleted_at IS NULL
     )
     SELECT 'prev' AS dir, o.id, o.defect_no, o.title
     FROM ordered o, (SELECT rn FROM ordered WHERE id = ?) cur
     WHERE o.rn = cur.rn - 1
     UNION ALL
     SELECT 'next' AS dir, o.id, o.defect_no, o.title
     FROM ordered o, (SELECT rn FROM ordered WHERE id = ?) cur
     WHERE o.rn = cur.rn + 1`,
    [projectId, defectId, defectId],
  );
  return { prev: rows.find((row) => row.dir === 'prev') || null, next: rows.find((row) => row.dir === 'next') || null };
}

/* ---------------- 评论 ---------------- */

export async function listDefectComments(defectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT dc.*, u.display_name AS user_name, u.username
     FROM defect_comments dc LEFT JOIN users u ON u.id = dc.user_id
     WHERE dc.defect_id = ? ORDER BY dc.id`,
    [defectId],
  );
}

/* ---------------- 链接 ---------------- */

export async function deleteDefectLink(kind: string, defectId: number, targetId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  if (kind === 'case') {
    await database.run(`DELETE FROM defect_cases WHERE defect_id = ? AND case_id = ?`, [defectId, targetId]);
    return true;
  }
  if (kind === 'execution') {
    await database.run(`DELETE FROM defect_exec_records WHERE defect_id = ? AND exec_record_id = ?`, [defectId, targetId]);
    return true;
  }
  if (kind === 'version') {
    await database.run(`DELETE FROM defect_versions WHERE defect_id = ? AND version_id = ?`, [defectId, targetId]);
    return true;
  }
  if (kind === 'requirement') {
    await database.run(`DELETE FROM defect_requirements WHERE defect_id = ? AND requirement_id = ?`, [defectId, targetId]);
    return true;
  }
  if (kind === 'requirement_point') {
    await database.run(`DELETE FROM defect_requirements WHERE defect_id = ? AND requirement_point_id = ?`, [defectId, targetId]);
    return true;
  }
  return false;
}

export async function insertRequirementPointLink(defectId: number, pointId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO defect_requirements (defect_id, requirement_id, requirement_point_id) SELECT ?, requirement_id, id FROM requirement_points WHERE id = ?`,
    [defectId, pointId],
  );
}

/* ---------------- 软删除 ---------------- */

export async function softDeleteDefect(id: number, deletedAt: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE defects SET deleted_at = ? WHERE id = ?`, [deletedAt, id]);
}

export async function restoreDefect(id: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE defects SET deleted_at = NULL WHERE id = ?`, [id]);
}

/* ---------------- 事件 ---------------- */

export async function insertDefectEvent(
  defectId: number,
  userId: number | null,
  action: string,
  beforeJson: string,
  afterJson: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO defect_events (defect_id, user_id, action, before_json, after_json) VALUES (?, ?, ?, ?, ?)`,
    [defectId, userId, action, beforeJson, afterJson],
  );
}

/* ---------------- 缺陷详情读模型 ---------------- */

export async function findDefectDetailBase(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(`
    SELECT d.*, p.name AS project_name, p.code AS project_code,
      ru.display_name AS reporter_name, au.display_name AS assignee_name, vu.display_name AS verifier_name,
      su.display_name AS resolver_name, fv.name AS found_version_name, fxv.name AS fixed_version_name,
      master.defect_no AS duplicate_of_defect_no, master.title AS duplicate_of_title
    FROM defects d
    JOIN projects p ON p.id = d.project_id
    LEFT JOIN users ru ON ru.id = d.reporter_user_id
    LEFT JOIN users au ON au.id = d.assignee_user_id
    LEFT JOIN users vu ON vu.id = d.verifier_user_id
    LEFT JOIN users su ON su.id = d.resolver_user_id
    LEFT JOIN versions fv ON fv.id = d.found_in_version_id
    LEFT JOIN versions fxv ON fxv.id = d.fixed_in_version_id
    LEFT JOIN defects master ON master.id = d.duplicate_of_defect_id
    WHERE d.id = ? AND d.deleted_at IS NULL`, [id]);
}

export async function listDefectDetailCases(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT c.id, c.external_id, c.title, dc.relation_type FROM defect_cases dc JOIN cases c ON c.id = dc.case_id WHERE dc.defect_id = ? ORDER BY c.id`,
    [id],
  );
}

export async function listDefectDetailExecutions(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(`
    SELECT er.id, er.case_id, er.round_id, er.version_id, er.result, er.executor, er.executed_at, er.note, er.snapshot, er.attachments,
      c.title AS case_title, v.name AS version_name, r.name AS round_name, e.name AS endpoint_name
    FROM defect_exec_records der JOIN exec_records er ON er.id = der.exec_record_id
    LEFT JOIN cases c ON c.id = er.case_id LEFT JOIN versions v ON v.id = er.version_id LEFT JOIN rounds r ON r.id = er.round_id
    LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
    WHERE der.defect_id = ? ORDER BY er.id DESC`, [id]);
}

export async function listDefectDetailRequirements(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(`
    SELECT dr.requirement_id, dr.requirement_point_id,
      rq.name AS requirement_name, rq.version AS requirement_version, rq.description AS requirement_description,
      rp.title AS requirement_point_title, rp.description AS requirement_point_description,
      rp.priority AS requirement_point_priority, rp.category AS requirement_point_category, rp.status AS requirement_point_status
    FROM defect_requirements dr LEFT JOIN requirements rq ON rq.id = dr.requirement_id
    LEFT JOIN requirement_points rp ON rp.id = dr.requirement_point_id WHERE dr.defect_id = ? ORDER BY dr.requirement_id, dr.requirement_point_id`, [id]);
}

export async function listDefectDetailVersions(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT v.id, v.name, v.code FROM defect_versions dv JOIN versions v ON v.id = dv.version_id WHERE dv.defect_id = ? ORDER BY v.id DESC`,
    [id],
  );
}

/** 详情动态流：保留原始 user_name（未命中用户时为 null，不替换为「系统」）。 */
export async function listDefectDetailEvents(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT de.*, u.display_name AS user_name, u.username FROM defect_events de LEFT JOIN users u ON u.id = de.user_id WHERE de.defect_id = ? ORDER BY de.id DESC LIMIT 100`,
    [id],
  );
}

/** 详情关注人：按显示名/用户名排序（与列表页口径不同，勿与 listDefectWatchers 合并）。 */
export async function listDefectDetailWatchers(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT u.id, u.username, u.display_name FROM defect_watchers dw JOIN users u ON u.id = dw.user_id WHERE dw.defect_id = ? ORDER BY u.display_name, u.username`,
    [id],
  );
}

export async function listDefectDetailAttachments(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT id, storage_key, filename, mime, size, uploaded_by_user_id, created_at FROM defect_attachments WHERE defect_id = ? ORDER BY id`,
    [id],
  );
}

export async function listDefectAiSuggestions(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT * FROM defect_ai_suggestions WHERE defect_id = ? ORDER BY id DESC LIMIT 20`,
    [id],
  );
}

/* ---------------- 缺陷导入（同步遗留 API 专用） ---------------- */
