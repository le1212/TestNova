/**
 * AI 查询工具专属读模型：Agent 工具使用的跨域筛选投影（用例/执行/缺陷/统计/查重等）。
 *
 * 通用单行实体读取优先复用各域仓储；这里只保留工具自身的筛选条件与返回字段投影，
 * 保证工具入参、排序与结果字段与迁移前一致。同步 Database 注入。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { defectListWhere, type DefectListFilters } from '../../defects/public.js';

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}

/* ---------- 用例查询 ---------- */

export interface AiCaseSearchFilter {
  projectId: number;
  keyword?: string;
  priority?: string;
  type?: string;
  tag?: string;
  status?: string;
  moduleIds?: number[];
  moduleId?: number;
  unclassified?: boolean;
  endpointIds?: number[];
  unspecifiedEndpoint?: boolean;
}

export async function queryAiCasePage(
  filter: AiCaseSearchFilter,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; rows: Array<Record<string, any>> }> {
  const conds: string[] = ['c.project_id = ?', 'c.deleted_at IS NULL'];
  const params: any[] = [filter.projectId];
  if (filter.keyword) {
    conds.push('c.title LIKE ?');
    params.push(`%${filter.keyword}%`);
  }
  if (filter.priority) {
    conds.push('c.priority = ?');
    params.push(filter.priority);
  }
  if (filter.type) {
    conds.push('c.type = ?');
    params.push(filter.type);
  }
  if (filter.tag) {
    conds.push(`EXISTS (SELECT 1 FROM json_each(c.tags) WHERE json_each.value = ?)`);
    params.push(String(filter.tag));
  }
  if (filter.status) {
    conds.push('c.status = ?');
    params.push(filter.status);
  }
  if (filter.moduleIds?.length) {
    conds.push(`c.module_id IN (${placeholders(filter.moduleIds)})`);
    params.push(...filter.moduleIds);
  }
  if (filter.moduleId) {
    conds.push('c.module_id = ?');
    params.push(Number(filter.moduleId));
  }
  if (filter.unclassified) conds.push('c.module_id IS NULL');
  if (filter.endpointIds?.length) {
    conds.push(`EXISTS (SELECT 1 FROM case_endpoints ce WHERE ce.case_id = c.id AND ce.endpoint_id IN (${placeholders(filter.endpointIds)}))`);
    params.push(...filter.endpointIds);
  }
  if (filter.unspecifiedEndpoint) conds.push('NOT EXISTS (SELECT 1 FROM case_endpoints ce WHERE ce.case_id = c.id)');
  const where = conds.join(' AND ');
  const total = Number(((await database.get(`SELECT COUNT(*) AS n FROM cases c WHERE ${where}`, [...params])) as any)?.n || 0);
  const rows = (await database.all(`SELECT c.id, c.title, c.priority, c.type, c.status, c.tags, m.name AS module_name
     FROM cases c LEFT JOIN modules m ON m.id = c.module_id
     WHERE ${where} ORDER BY c.id DESC LIMIT ${Number(limit)}`, [...params])) as Array<Record<string, any>>;
  return { total, rows };
}

/* ---------- 执行记录与轮次 ---------- */

export async function listAiExecRecords(
  filter: { roundId?: number; caseId?: number; result?: string },
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, any>>> {
  const conds: string[] = [];
  const params: any[] = [];
  if (filter.roundId) { conds.push('er.round_id = ?'); params.push(Number(filter.roundId)); }
  if (filter.caseId) { conds.push('er.case_id = ?'); params.push(Number(filter.caseId)); }
  if (filter.result) { conds.push('er.result = ?'); params.push(String(filter.result).toLowerCase()); }
  return (await database.all(`SELECT er.id, er.case_id, c.title AS case_title, er.round_id, er.result, er.executor,
        er.executed_at, er.duration_ms, er.note, er.defect_url
     FROM exec_records er LEFT JOIN cases c ON c.id = er.case_id
     ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY er.id DESC LIMIT ${Number(limit)}`, [...params])) as Array<Record<string, any>>;
}

export async function listAiRoundExecRows(roundId: number, database: AsyncQueryable = asyncDb): Promise<Array<Record<string, any>>> {
  return (await database.all(`SELECT er.result, er.case_id, c.title, c.steps, c.expected, er.note
     FROM exec_records er LEFT JOIN cases c ON c.id = er.case_id WHERE er.round_id = ?`, [roundId])) as Array<Record<string, any>>;
}

/** 每轮执行概况：总数、通过数、最近执行时间（list_versions_rounds 使用）。 */
export async function listAiRoundExecStats(
  roundIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ round_id: number; n: number; pass: number; last_at: string | null }>> {
  if (!roundIds.length) return [];
  return (await database.all(`SELECT round_id, COUNT(*) AS n,
        SUM(CASE WHEN result = 'passed' THEN 1 ELSE 0 END) AS pass,
        MAX(executed_at) AS last_at
     FROM exec_records WHERE round_id IN (${placeholders(roundIds)}) GROUP BY round_id`, [...roundIds])) as Array<{ round_id: number; n: number; pass: number; last_at: string | null }>;
}

/* ---------- 缺陷查询 ---------- */

export interface AiDefectSearchFilter {
  projectId: number;
  versionId?: number;
  status?: string;
  onlyOpen?: boolean;
  severity?: string;
  priority?: string;
  keyword?: string;
  assigneeId?: number;
  limit: number;
}

export async function searchAiDefects(
  filter: AiDefectSearchFilter,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; rows: Array<Record<string, any>>; byStatus: Array<Record<string, any>>; bySeverity: Array<Record<string, any>> }> {
  const filters: DefectListFilters = {
    projectId: filter.projectId,
    deleted: false,
    statuses: filter.status ? [filter.status] : undefined,
    severities: filter.severity ? [filter.severity] : undefined,
    priorities: filter.priority ? [filter.priority] : undefined,
    keyword: filter.keyword,
    versionId: filter.versionId,
  };
  const built = defectListWhere(filters, [], []);
  const conditions = [built.where];
  const params = [...built.params];
  if (filter.onlyOpen) conditions.push("d.status != 'closed'");
  if (filter.assigneeId) {
    conditions.push('d.assignee_user_id = ?');
    params.push(filter.assigneeId);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const rows = (await database.all(`SELECT d.id, d.defect_no, d.title, d.status, d.severity, d.priority, d.defect_type,
        d.resolution, d.created_at, d.updated_at, d.resolved_at,
        au.display_name AS assignee_name, ru.display_name AS reporter_name,
        fv.name AS found_version_name, fxv.name AS fixed_version_name
     FROM defects d
     LEFT JOIN users au ON au.id = d.assignee_user_id
     LEFT JOIN users ru ON ru.id = d.reporter_user_id
     LEFT JOIN versions fv ON fv.id = d.found_in_version_id
     LEFT JOIN versions fxv ON fxv.id = d.fixed_in_version_id
     ${where} ORDER BY d.id DESC LIMIT ${Number(filter.limit)}`, [...params])) as Array<Record<string, any>>;
  const total = Number(((await database.get(`SELECT COUNT(*) AS n FROM defects d ${where}`, [...params])) as any)?.n || 0);
  const byStatus = (await database.all(`SELECT d.status AS key, COUNT(*) AS n FROM defects d ${where} GROUP BY d.status`, [...params])) as Array<Record<string, any>>;
  const bySeverity = (await database.all(`SELECT d.severity AS key, COUNT(*) AS n FROM defects d ${where} GROUP BY d.severity`, [...params])) as Array<Record<string, any>>;
  return { total, rows, byStatus, bySeverity };
}

/** 缺陷详情的关联聚合（评论/流转/关联用例/版本/执行记录/关注人）。 */
export async function getAiDefectRelations(
  defectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{
  comments: Array<Record<string, any>>;
  flow: Array<Record<string, any>>;
  linkedCases: Array<Record<string, any>>;
  linkedVersions: Array<Record<string, any>>;
  linkedExec: Array<Record<string, any>>;
  watchers: Array<Record<string, any>>;
}> {
  return {
    comments: (await database.all(`SELECT dc.content, dc.created_at, u.display_name AS user_name FROM defect_comments dc LEFT JOIN users u ON u.id = dc.user_id WHERE dc.defect_id = ? ORDER BY dc.id`, [defectId])) as Array<Record<string, any>>,
    flow: (await database.all(`SELECT de.action, de.created_at, u.display_name AS user_name FROM defect_events de LEFT JOIN users u ON u.id = de.user_id WHERE de.defect_id = ? ORDER BY de.id DESC LIMIT 30`, [defectId])) as Array<Record<string, any>>,
    linkedCases: (await database.all(`SELECT dc.case_id, c.title FROM defect_cases dc LEFT JOIN cases c ON c.id = dc.case_id WHERE dc.defect_id = ?`, [defectId])) as Array<Record<string, any>>,
    linkedVersions: (await database.all(`SELECT dv.version_id, v.name AS version_name FROM defect_versions dv LEFT JOIN versions v ON v.id = dv.version_id WHERE dv.defect_id = ?`, [defectId])) as Array<Record<string, any>>,
    linkedExec: (await database.all(`SELECT exec_record_id FROM defect_exec_records WHERE defect_id = ?`, [defectId])) as Array<Record<string, any>>,
    watchers: (await database.all(`SELECT u.display_name AS user_name FROM defect_watchers dw LEFT JOIN users u ON u.id = dw.user_id WHERE dw.defect_id = ?`, [defectId])) as Array<Record<string, any>>,
  };
}

/* ---------- 需求点 / 用例评论 ---------- */

export async function listAiRequirementPoints(
  requirementId: number,
  keyword: string,
  limit: number,
  offset: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; rows: Array<Record<string, any>> }> {
  const conds = ['p.requirement_id = ?'];
  const params: any[] = [requirementId];
  if (keyword) {
    conds.push('(p.title LIKE ? OR p.description LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`);
  }
  const where = conds.join(' AND ');
  const total = Number(((await database.get(`SELECT COUNT(*) AS n FROM requirement_points p WHERE ${where}`, [...params])) as any)?.n || 0);
  const rows = (await database.all(`SELECT p.id, p.title, p.description, p.priority, p.category, p.status, p.sort,
        (SELECT COUNT(*) FROM req_comments c WHERE c.point_id = p.id) AS comment_count,
        (SELECT COUNT(*) FROM cases c2 WHERE c2.requirement_point_id = p.id AND c2.deleted_at IS NULL) AS case_count
     FROM requirement_points p WHERE ${where} ORDER BY p.sort, p.id LIMIT ? OFFSET ?`, [...params, limit, offset])) as Array<Record<string, any>>;
  return { total, rows };
}

export async function listAiCaseComments(
  caseId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; rows: Array<Record<string, any>> }> {
  const total = Number(((await database.get(`SELECT COUNT(*) AS n FROM case_comments WHERE case_id = ?`, [caseId])) as any)?.n || 0);
  const rows = (await database.all(`SELECT user_name, content, created_at FROM case_comments WHERE case_id = ? ORDER BY id DESC LIMIT ?`, [caseId, limit])) as Array<Record<string, any>>;
  return { total, rows };
}

/* ---------- 项目统计 ---------- */

export async function getAiProjectStats(projectId: number, database: AsyncQueryable = asyncDb): Promise<{
  byResult: Array<Record<string, any>>;
  byModule: Array<Record<string, any>>;
  defectByStatus: Array<Record<string, any>>;
  defectBySeverity: Array<Record<string, any>>;
  scale: Record<string, any>;
}> {
  return {
    byResult: (await database.all(`SELECT er.result AS key, COUNT(*) AS n FROM exec_records er JOIN cases c ON c.id = er.case_id WHERE c.project_id = ? GROUP BY er.result`, [projectId])) as Array<Record<string, any>>,
    byModule: (await database.all(`SELECT COALESCE(m.name, '未分模块') AS module_name,
          COUNT(*) AS total,
          SUM(CASE WHEN er.result = 'passed' THEN 1 ELSE 0 END) AS passed,
          SUM(CASE WHEN er.result = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM exec_records er JOIN cases c ON c.id = er.case_id LEFT JOIN modules m ON m.id = c.module_id
       WHERE c.project_id = ? GROUP BY m.name ORDER BY total DESC`, [projectId])) as Array<Record<string, any>>,
    defectByStatus: (await database.all(`SELECT status AS key, COUNT(*) AS n FROM defects WHERE project_id = ? AND deleted_at IS NULL GROUP BY status`, [projectId])) as Array<Record<string, any>>,
    defectBySeverity: (await database.all(`SELECT severity AS key, COUNT(*) AS n FROM defects WHERE project_id = ? AND deleted_at IS NULL GROUP BY severity`, [projectId])) as Array<Record<string, any>>,
    scale: (await database.get(`SELECT (SELECT COUNT(*) FROM versions WHERE project_id = ?) AS versions,
          (SELECT COUNT(*) FROM rounds r JOIN versions v ON v.id = r.version_id WHERE v.project_id = ? AND r.status = 'running') AS running_rounds,
          (SELECT COUNT(*) FROM cases WHERE project_id = ? AND deleted_at IS NULL) AS cases`, [projectId, projectId, projectId])) as Record<string, any>,
  };
}

/* ---------- 查重 ---------- */

export async function searchAiDuplicateDefects(
  projectId: number,
  keyword: string,
  excludeId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, any>>> {
  const conds = ['project_id = ?', 'deleted_at IS NULL', '(title LIKE ? OR description LIKE ?)'];
  const params: any[] = [projectId, `%${keyword}%`, `%${keyword}%`];
  if (excludeId) {
    conds.push('id != ?');
    params.push(excludeId);
  }
  return (await database.all(`SELECT id, defect_no, title, status, severity, updated_at FROM defects WHERE ${conds.join(' AND ')} ORDER BY updated_at DESC LIMIT 10`, [...params])) as Array<Record<string, any>>;
}

export async function listAiDuplicateCaseGroups(projectId: number, database: AsyncQueryable = asyncDb): Promise<Array<{ title: string; n: number }>> {
  return (await database.all(`SELECT title, COUNT(*) AS n FROM cases WHERE project_id = ? AND deleted_at IS NULL GROUP BY title HAVING COUNT(*) > 1 ORDER BY n DESC, title LIMIT 20`, [projectId])) as Array<{ title: string; n: number }>;
}

export async function listAiDuplicateCaseRows(
  projectId: number,
  title: string,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, any>>> {
  return (await database.all(`SELECT c.id, c.external_id, c.priority, c.status, c.updated_at, COALESCE(m.name, '') AS module_name
     FROM cases c LEFT JOIN modules m ON m.id = c.module_id
     WHERE c.project_id = ? AND c.deleted_at IS NULL AND c.title = ? ORDER BY c.id LIMIT 10`, [projectId, title])) as Array<Record<string, any>>;
}
