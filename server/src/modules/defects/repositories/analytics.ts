/** 缺陷仓储 · 概览/看板/视图/分析。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';
import { sqlLiterals, inClause } from './sql.js';
import type { DefectRow, DefectAnalyticsFilters } from './types.js';

export async function listDefectStatusCounts(projectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT status, COUNT(*) AS count FROM defects WHERE project_id = ? AND deleted_at IS NULL GROUP BY status`,
    [projectId],
  );
}

export async function getDefectOverviewCounts(
  projectId: number,
  userId: number,
  openStatuses: string[],
  activeStatuses: string[],
  database: AsyncQueryable = asyncDb,
): Promise<DefectRow> {
  const open = inClause('status', openStatuses);
  const active = inClause('status', activeStatuses);
  const row = await database.get<DefectRow>(
    `SELECT
      COALESCE(SUM(CASE WHEN ${open} THEN 1 ELSE 0 END), 0) AS open,
      COALESCE(SUM(CASE WHEN ${open} AND assignee_user_id IS NULL THEN 1 ELSE 0 END), 0) AS unassigned,
      COALESCE(SUM(CASE WHEN ${active} AND target_fix_date IS NOT NULL AND date(target_fix_date) < date('now','localtime') THEN 1 ELSE 0 END), 0) AS overdue,
      COALESCE(SUM(CASE WHEN ${active} AND target_fix_date BETWEEN date('now','localtime') AND date('now','localtime','+3 day') THEN 1 ELSE 0 END), 0) AS due_soon,
      COALESCE(SUM(CASE WHEN ${open} AND (assignee_user_id = ? OR verifier_user_id = ?) THEN 1 ELSE 0 END), 0) AS mine,
      COALESCE(SUM(CASE WHEN status = 'pending_confirmation' THEN 1 ELSE 0 END), 0) AS pending_confirmation,
      COALESCE(SUM(CASE WHEN status = 'pending_verification' THEN 1 ELSE 0 END), 0) AS pending_verification,
      COALESCE(SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END), 0) AS closed
     FROM defects WHERE project_id = ? AND deleted_at IS NULL`,
    [...openStatuses, ...openStatuses, ...activeStatuses, ...activeStatuses, ...openStatuses, userId, userId, projectId],
  );
  return row || {};
}

export async function countDeletedDefects(projectId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ count?: number }>(
    `SELECT COUNT(*) AS count FROM defects WHERE project_id = ? AND deleted_at IS NOT NULL`,
    [projectId],
  );
  return Number(row?.count || 0);
}

export async function listDefectBoardRows(input: {
  projectId: number;
  view?: string;
  keyword?: string;
  userId: number;
  openStatuses: string[];
}, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  const filters: string[] = ['d.project_id = ?', 'd.deleted_at IS NULL'];
  const params: SqlParam[] = [input.projectId];
  if (input.view === 'mine') {
    filters.push('(d.assignee_user_id = ? OR d.verifier_user_id = ?)');
    params.push(input.userId, input.userId);
  }
  if (input.view === 'unassigned') {
    filters.push(`d.assignee_user_id IS NULL AND ${inClause('d.status', input.openStatuses)}`);
    params.push(...input.openStatuses);
  }
  if (input.view === 'long_open') {
    filters.push(`${inClause('d.status', input.openStatuses)} AND julianday('now','localtime') - julianday(d.created_at) > 14`);
    params.push(...input.openStatuses);
  }
  if (input.keyword) {
    const q = `%${input.keyword}%`;
    filters.push('(d.defect_no LIKE ? OR d.title LIKE ?)');
    params.push(q, q);
  }
  return database.all<DefectRow>(
    `SELECT d.id, d.defect_no, d.title, d.status, d.priority, d.severity, d.assignee_user_id, au.display_name AS assignee_name,
      d.verifier_user_id, vu.display_name AS verifier_name, d.target_fix_date, d.updated_at
     FROM defects d LEFT JOIN users au ON au.id = d.assignee_user_id LEFT JOIN users vu ON vu.id = d.verifier_user_id
     WHERE ${filters.join(' AND ')}
     ORDER BY CASE WHEN d.status = 'closed' THEN 2 WHEN d.status IN ('resolved', 'pending_verification') THEN 1 ELSE 0 END,
       CASE d.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END,
       d.target_fix_date IS NULL, d.target_fix_date ASC, d.id DESC LIMIT 500`,
    params,
  );
}

export async function listFilterViews(projectId: number, userId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT * FROM filter_views WHERE project_id = ? AND entity = 'defects' AND (scope = 'shared' OR owner_user_id = ?) ORDER BY id DESC`,
    [projectId, userId],
  );
}

export async function findFilterView(id: number, projectId: number, userId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(
    `SELECT filters FROM filter_views WHERE id = ? AND project_id = ? AND entity = 'defects' AND (scope = 'shared' OR owner_user_id = ?)`,
    [id, projectId, userId],
  );
}

export async function insertFilterView(input: {
  projectId: number;
  ownerUserId: number;
  name: string;
  filters: string;
  scope: string;
  createdBy: string;
}, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `INSERT INTO filter_views (project_id, entity, owner_user_id, name, filters, scope, created_by) VALUES (?, 'defects', ?, ?, ?, ?, ?)`,
    [input.projectId, input.ownerUserId, input.name, input.filters, input.scope, input.createdBy],
  );
  return result.lastInsertRowid;
}

export async function updateFilterView(input: {
  id: number;
  ownerUserId: number;
  name: string | null;
  filters: string | null;
  scope: string;
}, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `UPDATE filter_views SET name = COALESCE(?, name), filters = COALESCE(?, filters), scope = ? WHERE id = ? AND entity = 'defects' AND owner_user_id = ?`,
    [input.name, input.filters, input.scope, input.id, input.ownerUserId],
  );
  return result.changes;
}

export async function deleteFilterView(id: number, userId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `DELETE FROM filter_views WHERE id = ? AND entity = 'defects' AND owner_user_id = ?`,
    [id, userId],
  );
  return result.changes;
}

/* ---------------- 分析 ---------------- */

function analyticsWhere(filters: DefectAnalyticsFilters): { where: string; params: SqlParam[] } {
  const conditions = ['d.project_id = ?', 'd.deleted_at IS NULL'];
  const params: SqlParam[] = [filters.projectId];
  if (filters.dateFrom) {
    conditions.push('date(d.created_at) >= date(?)');
    params.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    conditions.push('date(d.created_at) <= date(?)');
    params.push(filters.dateTo);
  }
  if (filters.versionId) {
    conditions.push('(d.found_in_version_id = ? OR d.fixed_in_version_id = ? OR EXISTS (SELECT 1 FROM defect_versions dv WHERE dv.defect_id = d.id AND dv.version_id = ?))');
    params.push(filters.versionId, filters.versionId, filters.versionId);
  }
  return { where: conditions.join(' AND '), params };
}

export async function countDefectsGroupedBy(
  filters: DefectAnalyticsFilters,
  field: 'status' | 'severity' | 'priority',
  database: AsyncQueryable = asyncDb,
): Promise<DefectRow[]> {
  const columns: Record<string, string> = { status: 'd.status', severity: 'd.severity', priority: 'd.priority' };
  const column = columns[field];
  if (!column) return [];
  const { where, params } = analyticsWhere(filters);
  return database.all<DefectRow>(
    `SELECT ${column} AS value, COUNT(*) AS count FROM defects d WHERE ${where} GROUP BY ${column} ORDER BY count DESC`,
    params,
  );
}

export async function getDefectTrend(filters: DefectAnalyticsFilters, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  const { where, params } = analyticsWhere(filters);
  return database.all<DefectRow>(
    `SELECT date(d.created_at) AS date, COUNT(*) AS created,
      SUM(CASE WHEN d.resolved_at IS NOT NULL AND date(d.resolved_at) = date(d.created_at) THEN 1 ELSE 0 END) AS resolved,
      SUM(CASE WHEN d.verified_at IS NOT NULL AND date(d.verified_at) = date(d.created_at) THEN 1 ELSE 0 END) AS closed
     FROM defects d WHERE ${where} GROUP BY date(d.created_at) ORDER BY date`,
    params,
  );
}

export async function getDefectTiming(filters: DefectAnalyticsFilters, database: AsyncQueryable = asyncDb): Promise<DefectRow> {
  const { where, params } = analyticsWhere(filters);
  return (await database.get<DefectRow>(
    `SELECT AVG(CASE WHEN d.first_response_at IS NOT NULL THEN (julianday(d.first_response_at) - julianday(d.created_at)) * 86400 END) AS avg_first_response_seconds,
      AVG(CASE WHEN d.resolved_at IS NOT NULL THEN (julianday(d.resolved_at) - julianday(d.created_at) - COALESCE(d.sla_paused_seconds, 0) / 86400.0) * 86400 END) AS avg_resolution_seconds,
      AVG(CASE WHEN d.verified_at IS NOT NULL AND d.resolved_at IS NOT NULL THEN (julianday(d.verified_at) - julianday(d.resolved_at)) * 86400 END) AS avg_verification_seconds
     FROM defects d WHERE ${where}`,
    params,
  )) || {};
}

export async function getDefectCounters(
  filters: DefectAnalyticsFilters,
  activeStatuses: string[],
  database: AsyncQueryable = asyncDb,
): Promise<DefectRow> {
  const { where, params } = analyticsWhere(filters);
  const active = sqlLiterals(activeStatuses);
  return (await database.get<DefectRow>(
    `SELECT COUNT(*) AS total,
      SUM(CASE WHEN d.assignee_user_id IS NULL THEN 1 ELSE 0 END) AS unassigned,
      SUM(CASE WHEN d.status IN (${active}) AND d.target_fix_date IS NOT NULL AND date(d.target_fix_date) < date('now','localtime') THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN d.status IN (${active}) AND d.target_fix_date BETWEEN date('now','localtime') AND date('now','localtime','+3 day') THEN 1 ELSE 0 END) AS due_soon,
      SUM(CASE WHEN d.status = 'reopened' THEN 1 ELSE 0 END) AS reopened,
      SUM(CASE WHEN d.status IN ('resolved','closed') AND d.resolution_type = 'duplicate' THEN 1 ELSE 0 END) AS duplicate,
      SUM(CASE WHEN d.status IN (${active}) AND julianday('now','localtime') - julianday(d.created_at) > 14 THEN 1 ELSE 0 END) AS long_open
     FROM defects d WHERE ${where}`,
    params,
  )) || {};
}

export async function listDefectCountsByVersion(projectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT v.id, v.name, COUNT(d.id) AS count
     FROM versions v LEFT JOIN defects d ON d.project_id = v.project_id AND d.deleted_at IS NULL
       AND (d.found_in_version_id = v.id OR d.fixed_in_version_id = v.id OR EXISTS (SELECT 1 FROM defect_versions dv WHERE dv.defect_id = d.id AND dv.version_id = v.id))
     WHERE v.project_id = ? GROUP BY v.id ORDER BY count DESC, v.id DESC`,
    [projectId],
  );
}

export async function listReporterResolverMatrix(filters: DefectAnalyticsFilters, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  const { where, params } = analyticsWhere(filters);
  return database.all<DefectRow>(
    `SELECT ru.display_name AS reporter_name, ru.id AS reporter_id,
      CASE WHEN d.resolver_user_id IS NOT NULL THEN res.display_name ELSE COALESCE(asg.display_name, '未指派') END AS resolver_name,
      COUNT(*) AS count
     FROM defects d
     LEFT JOIN users ru ON ru.id = d.reporter_user_id
     LEFT JOIN users res ON res.id = d.resolver_user_id
     LEFT JOIN users asg ON asg.id = d.assignee_user_id
     WHERE ${where}
     GROUP BY reporter_id, resolver_name ORDER BY count DESC`,
    params,
  );
}

export async function listDuplicateCandidates(
  projectId: number,
  excludeId: number,
  keyword: string,
  database: AsyncQueryable = asyncDb,
): Promise<DefectRow[]> {
  const q = `%${keyword}%`;
  return database.all<DefectRow>(
    `SELECT id, defect_no, title, status, severity FROM defects
     WHERE project_id = ? AND id != ? AND deleted_at IS NULL AND (title LIKE ? OR description LIKE ?)
     ORDER BY updated_at DESC LIMIT 8`,
    [projectId, excludeId, q, q],
  );
}

/* ---------------- 列表分页 ---------------- */


