/**
 * MCP 工具专属数据访问：项目/需求/用例/缺陷/执行等聚合读模型与少量写入行操作。
 *
 * 过渡说明：MCP 工具上下文注入的是同步 Database（见 mcpServer/registry.ts），本文件查询以
 * *Sync 为主；少数需组合既有异步仓储计数的函数保留异步，待 MCP 上下文迁移后随调用方移除。
 * 单行实体查询优先复用各域仓储，本文件只保留 MCP 协议需要的聚合与投影查询。
 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { countExecutionRecords, summarizeExecutionRecords, type RecordFilter } from '../modules/execution/index.js';
import { listProjectModuleBriefRows } from '../modules/modtree/public.js';
import { countProjectRequirements } from './reports.js';
export type McpRow = Record<string, unknown>;

/** 项目上下文聚合：基础信息 + 模块树 + 已启用端 + 业务域。 */
export async function getProjectContext(projectId: number, database: AsyncQueryable = asyncDb): Promise<{
  project: McpRow | undefined;
  modules: McpRow[];
  endpoints: McpRow[];
  domains: McpRow[];
}> {
  return {
    project: (await database.get(`SELECT id, name, code, description, status FROM projects WHERE id = ?`, [projectId])) as McpRow | undefined,
    modules: (await listProjectModuleBriefRows(projectId, database)) as unknown as McpRow[],
    endpoints: (await database.all(`SELECT id, endpoint_key, name FROM project_endpoints WHERE project_id = ? AND enabled = 1 ORDER BY sort, id`, [projectId])) as McpRow[],
    domains: (await database.all(`SELECT id, name, code FROM business_domains WHERE project_id = ? ORDER BY sort, id`, [projectId])) as McpRow[],
  };
}

/** 需求文档分页（含每份文档的需求点数量）。 */
export async function listRequirementPageForMcp(
  projectId: number,
  limit: number,
  offset: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; rows: McpRow[] }> {
  const total = await countProjectRequirements(projectId, database);
  const rows = (await database.all(`SELECT r.id, r.name, r.version, r.description, r.created_at, r.updated_at,
      (SELECT COUNT(*) FROM requirement_points p WHERE p.requirement_id = r.id) AS point_count
     FROM requirements r WHERE r.project_id = ?
     ORDER BY r.updated_at DESC, r.id DESC LIMIT ? OFFSET ?`, [projectId, limit, offset])) as McpRow[];
  return { total, rows };
}

/** 需求文档详情投影（只含 MCP 返回字段）。 */
export async function findRequirementBriefForMcp(requirementId: number, database: AsyncQueryable = asyncDb): Promise<McpRow | undefined> {
  return (await database.get(`SELECT id, project_id, name, version, description FROM requirements WHERE id = ?`, [requirementId])) as McpRow | undefined;
}

/** 需求点列表：覆盖口径走「需求点直接关联的非场景用例」，与 REST 一致。 */
export async function listRequirementPointsForMcp(requirementId: number, database: AsyncQueryable = asyncDb): Promise<McpRow[]> {
  return (await database.all(`SELECT p.id, p.title, p.description, p.priority, p.status, p.category,
      EXISTS (SELECT 1 FROM cases c WHERE c.requirement_point_id = p.id AND c.deleted_at IS NULL AND c.scenario_id IS NULL) AS covered
     FROM requirement_points p WHERE p.requirement_id = ?
     ORDER BY p.sort, p.id`, [requirementId])) as McpRow[];
}

/** 批量校验需求文档归属（返回确实属于该项目的 id）。 */
export async function listExistingRequirementIds(projectId: number, requirementIds: readonly number[], database: AsyncQueryable = asyncDb): Promise<number[]> {
  if (!requirementIds.length) return [];
  const rows = (await database.all(`SELECT id FROM requirements WHERE project_id = ? AND id IN (${requirementIds.map(() => '?').join(',')})`, [projectId, ...requirementIds])) as Array<{ id: number }>;
  return rows.map((row) => Number(row.id));
}

/** 模块归属项目（不存在返回 undefined）。 */
export async function findModuleProjectId(moduleId: number, database: AsyncQueryable = asyncDb): Promise<number | undefined> {
  const row = (await database.get(`SELECT project_id FROM modules WHERE id = ?`, [moduleId])) as { project_id?: number } | undefined;
  return row?.project_id == null ? undefined : Number(row.project_id);
}

/** 需求点归属项目（经需求文档关联）。 */
export async function findRequirementPointProjectId(pointId: number, database: AsyncQueryable = asyncDb): Promise<number | undefined> {
  const row = (await database.get(`SELECT r.project_id FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id WHERE p.id = ?`, [pointId])) as { project_id?: number } | undefined;
  return row?.project_id == null ? undefined : Number(row.project_id);
}

/** 用例完整详情：需求点/需求文档/三级模块名。 */
export async function getCaseDetailForMcp(caseId: number, database: AsyncQueryable = asyncDb): Promise<McpRow | undefined> {
  return (await database.get(`SELECT c.*, rs.name AS scenario_name, rp.title AS requirement_point_title, rq.name AS requirement_name, rq.id AS requirement_id,
      m1.name AS module1_name, m2.name AS module2_name, m3.name AS module3_name
     FROM cases c
     LEFT JOIN requirement_scenarios rs ON rs.id = c.scenario_id
     LEFT JOIN requirement_points rp ON rp.id = c.requirement_point_id
     LEFT JOIN requirements rq ON rq.id = rp.requirement_id
     LEFT JOIN modules m1 ON m1.id = c.module_id
     LEFT JOIN modules m2 ON m2.id = m1.parent_id
     LEFT JOIN modules m3 ON m3.id = m2.parent_id
     WHERE c.id = ? AND c.deleted_at IS NULL`, [caseId])) as McpRow | undefined;
}

/** 用例最近执行历史（最多 20 条，含版本/轮次名）。 */
export async function listCaseHistoryForMcp(caseId: number, database: AsyncQueryable = asyncDb): Promise<McpRow[]> {
  return (await database.all(`SELECT er.result, er.executed_at, er.duration_ms, er.note, v.name AS version_name, r.name AS round_name
     FROM exec_records er
     LEFT JOIN versions v ON v.id = er.version_id
     LEFT JOIN rounds r ON r.id = er.round_id
     WHERE er.case_id = ? ORDER BY er.executed_at DESC, er.id DESC LIMIT 20`, [caseId])) as McpRow[];
}

/** 创建用例行（MCP 工具写入；编号由 caseIdentifier 服务另行回填）。 */
export async function insertCaseForMcp(
  input: {
    projectId: number; moduleId: number | null; requirementPointId: number | null; title: string; priority: string;
    type: string; tags: string; precondition: string; steps: string; expected: string; author: string;
    authorUserId: number; status: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = (await database.run(`INSERT INTO cases (project_id, module_id, requirement_point_id, title, priority, type, tags, precondition, steps, expected, author, author_user_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [input.projectId, input.moduleId, input.requirementPointId, input.title, input.priority, input.type,
    input.tags, input.precondition, input.steps, input.expected, input.author, input.authorUserId, input.status,])) as { lastInsertRowid: number | bigint };
  return Number(result.lastInsertRowid);
}

/** 统计同项目且未删除的用例数（关联用例归属预检）。 */
export async function countCasesInProjectForMcp(caseIds: readonly number[], projectId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  if (!caseIds.length) return 0;
  const row = (await database.get(`SELECT COUNT(*) AS n FROM cases WHERE id IN (${caseIds.map(() => '?').join(',')}) AND project_id = ? AND deleted_at IS NULL`, [...caseIds, projectId])) as { n: number } | undefined;
  return Number(row?.n || 0);
}

/** 批量移动用例的归属与负责人投影。 */
export async function listCaseMoveRows(caseIds: readonly number[], database: AsyncQueryable = asyncDb): Promise<Array<{ id: number; project_id: number; author: string | null }>> {
  return (await database.all(`SELECT id, project_id, author FROM cases WHERE id IN (${caseIds.map(() => '?').join(',')}) AND deleted_at IS NULL`, [...caseIds])) as Array<{ id: number; project_id: number; author: string | null }>;
}

export interface McpDefectSearchFilter {
  projectId: number; keyword?: string; statuses?: string[]; openStatuses: readonly string[]; onlyOpen: boolean;
  priorities?: string[]; severities?: string[]; assigneeIds?: number[]; caseId?: number; versionId?: number;
  limit: number; offset: number;
}

/** 缺陷搜索：状态集合/负责人/关联用例与版本过滤，活跃优先排序。 */
export async function searchDefectsForMcp(filter: McpDefectSearchFilter, database: AsyncQueryable = asyncDb): Promise<{ total: number; rows: McpRow[] }> {
  const conditions = ['d.project_id = ?', 'd.deleted_at IS NULL'];
  const params: Array<string | number> = [filter.projectId];
  const openList = filter.openStatuses.map(() => '?').join(',');
  const addIn = (column: string, values: string[] | undefined) => {
    if (!values?.length) return;
    conditions.push(`${column} IN (${values.map(() => '?').join(',')})`);
    params.push(...values);
  };
  if (filter.keyword) {
    const kw = `%${filter.keyword}%`;
    conditions.push('(d.defect_no LIKE ? OR d.title LIKE ?)');
    params.push(kw, kw);
  }
  if (filter.onlyOpen) {
    conditions.push(`d.status IN (${openList})`);
    params.push(...filter.openStatuses);
  } else if (filter.statuses) {
    addIn('d.status', filter.statuses);
  }
  addIn('d.priority', filter.priorities);
  addIn('d.severity', filter.severities);
  if (filter.assigneeIds?.length) {
    conditions.push(`d.assignee_user_id IN (${filter.assigneeIds.map(() => '?').join(',')})`);
    params.push(...filter.assigneeIds);
  }
  if (filter.caseId) {
    conditions.push('EXISTS (SELECT 1 FROM defect_cases dc WHERE dc.defect_id = d.id AND dc.case_id = ?)');
    params.push(filter.caseId);
  }
  if (filter.versionId) {
    conditions.push('(d.found_in_version_id = ? OR EXISTS (SELECT 1 FROM defect_versions dv WHERE dv.defect_id = d.id AND dv.version_id = ?))');
    params.push(filter.versionId, filter.versionId);
  }
  const where = conditions.join(' AND ');
  const total = Number(((await database.get(`SELECT COUNT(*) AS n FROM defects d WHERE ${where}`, [...params])) as { n: number }).n);
  const rows = (await database.all(`SELECT d.id, d.defect_no, d.title, d.status, d.priority, d.severity, d.defect_type, d.resolution,
      au.display_name AS assignee_name, ru.display_name AS reporter_name,
      d.target_fix_date, d.created_at, d.updated_at, d.resolved_at
     FROM defects d
     LEFT JOIN users au ON au.id = d.assignee_user_id
     LEFT JOIN users ru ON ru.id = d.reporter_user_id
     WHERE ${where}
     ORDER BY CASE WHEN d.status IN (${openList}) THEN 0 ELSE 1 END,
       CASE d.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END,
       d.updated_at DESC, d.id DESC
     LIMIT ? OFFSET ?`, [...params, ...filter.openStatuses, filter.limit, filter.offset])) as McpRow[];
  return { total, rows };
}

/** 缺陷详情主体（守卫前只读归属行，关联数据在鉴权后查询）。 */
export async function findDefectDetailRow(defectId: number, database: AsyncQueryable = asyncDb): Promise<McpRow | undefined> {
  return (await database.get(`SELECT d.*, au.display_name AS assignee_name, ru.display_name AS reporter_name, vu.display_name AS verifier_name
     FROM defects d
     LEFT JOIN users au ON au.id = d.assignee_user_id
     LEFT JOIN users ru ON ru.id = d.reporter_user_id
     LEFT JOIN users vu ON vu.id = d.verifier_user_id
     WHERE d.id = ? AND d.deleted_at IS NULL`, [defectId])) as McpRow | undefined;
}

/** 缺陷关联数据聚合（调用方完成权限守卫后使用）。 */
export async function getDefectRelationsForMcp(defectId: number, database: AsyncQueryable = asyncDb): Promise<{
  linkedCases: McpRow[];
  linkedRequirements: McpRow[];
  comments: McpRow[];
}> {
  return {
    linkedCases: (await database.all(`SELECT c.id, c.external_id, c.title FROM defect_cases dc JOIN cases c ON c.id = dc.case_id WHERE dc.defect_id = ? AND c.deleted_at IS NULL LIMIT 20`, [defectId])) as McpRow[],
    linkedRequirements: (await database.all(`SELECT r.id, r.name, p.id AS point_id, p.title AS point_title
       FROM defect_requirements dr
       JOIN requirements r ON r.id = dr.requirement_id
       LEFT JOIN requirement_points p ON p.id = dr.requirement_point_id
       WHERE dr.defect_id = ? LIMIT 20`, [defectId])) as McpRow[],
    comments: (await database.all(`SELECT dc.content, dc.created_at, u.display_name AS user_name
       FROM defect_comments dc LEFT JOIN users u ON u.id = dc.user_id
       WHERE dc.defect_id = ? ORDER BY dc.id DESC LIMIT 10`, [defectId])) as McpRow[],
  };
}

/** 版本基础投影（版本质量工具只回 id/project/name/code/status）。 */
export async function findVersionBrief(versionId: number, database: AsyncQueryable = asyncDb): Promise<McpRow | undefined> {
  return (await database.get(`SELECT id, project_id, name, code, status FROM versions WHERE id = ?`, [versionId])) as McpRow | undefined;
}

/** 版本下的轮次及用例数。 */
export async function listVersionRoundsForMcp(versionId: number, database: AsyncQueryable = asyncDb): Promise<McpRow[]> {
  return (await database.all(`SELECT r.id, r.name, r.status, r.created_at,
      (SELECT COUNT(*) FROM round_cases rc WHERE rc.round_id = r.id) AS case_count
     FROM rounds r WHERE r.version_id = ? ORDER BY r.created_at, r.id`, [versionId])) as McpRow[];
}

/** 项目未关闭缺陷数（状态集合由调用方传入，保持业务口径在工具层）。 */
export async function countOpenDefectsForProject(projectId: number, statuses: readonly string[], database: AsyncQueryable = asyncDb): Promise<number> {
  if (!statuses.length) return 0;
  const row = (await database.get(`SELECT COUNT(*) AS n FROM defects WHERE project_id = ? AND deleted_at IS NULL AND status IN (${statuses.map(() => '?').join(',')})`, [projectId, ...statuses])) as { n: number } | undefined;
  return Number(row?.n || 0);
}

/** 轮次基础投影（执行概况工具只回 id/version/name/status）。 */
export async function findRoundBrief(roundId: number, database: AsyncQueryable = asyncDb): Promise<McpRow | undefined> {
  return (await database.get(`SELECT id, version_id, name, status FROM rounds WHERE id = ?`, [roundId])) as McpRow | undefined;
}

/** 轮次列表（指定列，保持 MCP 输出字段稳定）。 */
export async function listRoundsForMcp(versionId: number, database: AsyncQueryable = asyncDb): Promise<McpRow[]> {
  return (await database.all(`SELECT id, version_id, name, status, phase_type, goal, start_at, end_at, exit_criteria, created_by, created_at
     FROM rounds WHERE version_id = ? ORDER BY created_at, id`, [versionId])) as McpRow[];
}

/** 轮次执行概况聚合：最新结论计数、用例总数、未执行 P0/P1、模块失败分布。 */
export async function getExecutionSummaryForMcp(roundId: number, database: AsyncQueryable = asyncDb): Promise<{
  latest: McpRow[];
  total: number;
  unexecutedCritical: McpRow[];
  moduleFailures: McpRow[];
}> {
  const latest = (await database.all(`WITH latest_records AS (
       SELECT er.result FROM exec_records er
       JOIN (SELECT case_id, MAX(id) AS id FROM exec_records WHERE round_id = ? GROUP BY case_id) newest ON newest.id = er.id
     )
     SELECT result, COUNT(*) AS n FROM latest_records GROUP BY result`, [roundId])) as McpRow[];
  const total = Number(((await database.get(`SELECT COUNT(DISTINCT case_id) AS n FROM round_cases WHERE round_id = ?`, [roundId])) as { n: number }).n);
  const unexecutedCritical = (await database.all(`SELECT c.id, c.external_id, c.title, c.priority, m.name AS module_name
     FROM round_cases rc JOIN cases c ON c.id = rc.case_id
     LEFT JOIN modules m ON m.id = c.module_id
     WHERE rc.round_id = ? AND c.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM exec_records er WHERE er.round_id = rc.round_id AND er.case_id = rc.case_id AND er.result != 'unexecuted')
       AND c.priority IN ('P0', 'P1')
     ORDER BY CASE c.priority WHEN 'P0' THEN 0 ELSE 1 END, c.id LIMIT 20`, [roundId])) as McpRow[];
  const moduleFailures = (await database.all(`WITH latest_records AS (
       SELECT er.case_id, er.result FROM exec_records er
       JOIN (SELECT case_id, MAX(id) AS id FROM exec_records WHERE round_id = ? GROUP BY case_id) newest ON newest.id = er.id
     )
     SELECT COALESCE(m.name, '未分类') AS module_name, COUNT(*) AS failed
     FROM latest_records lr JOIN cases c ON c.id = lr.case_id
     LEFT JOIN modules m ON m.id = c.module_id
     WHERE lr.result = 'failed' AND c.deleted_at IS NULL
     GROUP BY m.name ORDER BY failed DESC LIMIT 10`, [roundId])) as McpRow[];
  return { latest, total, unexecutedCritical, moduleFailures };
}

export interface McpAutomationAssetFilter {
  projectId: number; keyword?: string; format?: string; status?: string; caseId?: number; limit: number; offset: number;
}

export async function searchAutomationAssetsForMcp(filter: McpAutomationAssetFilter, database: AsyncQueryable = asyncDb): Promise<{ total: number; rows: McpRow[] }> {
  const conditions = ['s.project_id = ?'];
  const params: Array<string | number> = [filter.projectId];
  if (filter.keyword) {
    const kw = `%${filter.keyword}%`;
    conditions.push('(s.name LIKE ? OR s.description LIKE ?)');
    params.push(kw, kw);
  }
  if (filter.format) {
    conditions.push('s.format = ?');
    params.push(filter.format);
  }
  if (filter.status) {
    conditions.push('s.status = ?');
    params.push(filter.status);
  }
  if (filter.caseId) {
    conditions.push('EXISTS (SELECT 1 FROM automation_case_links l WHERE l.scenario_id = s.id AND l.case_id = ?)');
    params.push(filter.caseId);
  }
  const where = conditions.join(' AND ');
  const total = Number(((await database.get(`SELECT COUNT(*) AS n FROM automation_scenarios s WHERE ${where}`, [...params])) as { n: number }).n);
  const rows = (await database.all(`SELECT s.id, s.name, s.description, s.format, s.status, s.timeout_ms, s.updated_at,
      (SELECT MAX(r.version_no) FROM automation_scenario_revisions r WHERE r.scenario_id = s.id) AS current_version
     FROM automation_scenarios s WHERE ${where}
     ORDER BY s.updated_at DESC, s.id DESC LIMIT ? OFFSET ?`, [...params, filter.limit, filter.offset])) as McpRow[];
  return { total, rows };
}

export interface McpApiCaseFilter {
  projectId: number; keyword?: string; method?: string; limit: number; offset: number;
}

export async function searchApiCasesForMcp(filter: McpApiCaseFilter, database: AsyncQueryable = asyncDb): Promise<{ total: number; rows: McpRow[] }> {
  const conditions = ['a.project_id = ?'];
  const params: Array<string | number> = [filter.projectId];
  if (filter.keyword) {
    const kw = `%${filter.keyword}%`;
    conditions.push('(a.name LIKE ? OR a.url LIKE ?)');
    params.push(kw, kw);
  }
  if (filter.method) {
    conditions.push('a.method = ?');
    params.push(filter.method);
  }
  const where = conditions.join(' AND ');
  const total = Number(((await database.get(`SELECT COUNT(*) AS n FROM api_cases a WHERE ${where}`, [...params])) as { n: number }).n);
  const rows = (await database.all(`SELECT a.id, a.name, a.method, a.url, a.body_type, a.description, a.updated_at
     FROM api_cases a WHERE ${where}
     ORDER BY a.updated_at DESC, a.id DESC LIMIT ? OFFSET ?`, [...params, filter.limit, filter.offset])) as McpRow[];
  return { total, rows };
}

export interface McpReportFilter {
  projectId: number; keyword?: string; limit: number; offset: number;
}

export async function listReportsForMcp(filter: McpReportFilter, database: AsyncQueryable = asyncDb): Promise<{ total: number; rows: McpRow[] }> {
  const conditions = ['r.project_id = ?'];
  const params: Array<string | number> = [filter.projectId];
  if (filter.keyword) {
    const kw = `%${filter.keyword}%`;
    conditions.push('(r.name LIKE ? OR r.summary LIKE ?)');
    params.push(kw, kw);
  }
  const where = conditions.join(' AND ');
  const total = Number(((await database.get(`SELECT COUNT(*) AS n FROM reports r WHERE ${where}`, [...params])) as { n: number }).n);
  const rows = (await database.all(`SELECT r.id, r.name, r.summary, r.created_by, r.created_at, r.updated_at,
      v.name AS version_name, rd.name AS round_name
     FROM reports r
     LEFT JOIN versions v ON v.id = r.version_id
     LEFT JOIN rounds rd ON rd.id = r.round_id
     WHERE ${where}
     ORDER BY r.updated_at DESC, r.id DESC LIMIT ? OFFSET ?`, [...params, filter.limit, filter.offset])) as McpRow[];
  return { total, rows };
}

/** 报告详情投影（Markdown 正文）。 */
export async function findReportForMcp(reportId: number, database: AsyncQueryable = asyncDb): Promise<McpRow | undefined> {
  return (await database.get(`SELECT id, project_id, name, summary, content, created_by, updated_at FROM reports WHERE id = ?`, [reportId])) as McpRow | undefined;
}

export interface McpExecutionRecordFilter {
  roundId: number; result?: string; caseId?: number; endpointId?: number; executor?: string; keyword?: string;
  limit: number; offset: number;
}

/** 执行记录明细：与 get_execution_summary 同轮次口径，返回全量计数与结果分布。 */
export async function searchExecutionRecordsForMcp(filter: McpExecutionRecordFilter, database: AsyncQueryable = asyncDb): Promise<{
  total: number;
  summary: McpRow[];
  rows: McpRow[];
}> {
  const conditions = ['er.round_id = ?'];
  const params: Array<string | number> = [filter.roundId];
  if (filter.result) {
    conditions.push('er.result = ?');
    params.push(filter.result);
  }
  if (filter.caseId) {
    conditions.push('er.case_id = ?');
    params.push(filter.caseId);
  }
  if (filter.endpointId !== undefined) {
    conditions.push('COALESCE(er.endpoint_id, 0) = ?');
    params.push(Number(filter.endpointId) || 0);
  }
  if (filter.executor) {
    conditions.push('er.executor LIKE ?');
    params.push(`%${filter.executor}%`);
  }
  if (filter.keyword) {
    conditions.push('(c.title LIKE ? OR c.external_id LIKE ? OR er.note LIKE ?)');
    const kw = `%${filter.keyword}%`;
    params.push(kw, kw, kw);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const filterWhere: RecordFilter = { where, params };
  const total = await countExecutionRecords(filterWhere, database);
  const summary = await summarizeExecutionRecords(filterWhere, database) as McpRow[];
  const rows = (await database.all(`SELECT er.id, er.case_id, c.title AS case_title, c.external_id, c.priority,
      er.result, er.note, er.executor, er.executed_at, er.duration_ms,
      COALESCE(er.endpoint_id, 0) AS endpoint_id,
      COALESCE(e.name, CASE WHEN er.endpoint_id IS NULL THEN '不分端' ELSE NULL END, '已停用端') AS endpoint_name,
      d.defect_no,
      r.name AS round_name, v.name AS version_name,
      COALESCE(
        CASE WHEN m3.name IS NOT NULL THEN m3.name || ' / ' || m2.name || ' / ' || m1.name
             WHEN m2.name IS NOT NULL THEN m2.name || ' / ' || m1.name
             ELSE m1.name END,
        '未分类') AS module
     FROM exec_records er
     JOIN cases c ON c.id = er.case_id
     LEFT JOIN defects d ON d.id = er.defect_id
     LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
     LEFT JOIN rounds r ON r.id = er.round_id
     LEFT JOIN versions v ON v.id = er.version_id
     LEFT JOIN modules m1 ON m1.id = c.module_id
     LEFT JOIN modules m2 ON m2.id = m1.parent_id
     LEFT JOIN modules m3 ON m3.id = m2.parent_id
     ${where}
     ORDER BY er.executed_at DESC, er.id DESC
     LIMIT ? OFFSET ?`, [...params, filter.limit, filter.offset])) as McpRow[];
  return { total, summary, rows };
}

export interface McpTestPointFilter {
  projectId: number; requirementId?: number; requirementPointId?: number; keyword?: string; quality?: string;
  coverage?: 'covered' | 'uncovered'; limit: number; offset: number;
}

export async function searchTestPointsForMcp(filter: McpTestPointFilter, database: AsyncQueryable = asyncDb): Promise<{ total: number; rows: McpRow[] }> {
  const conditions = ['tp.project_id = ?'];
  const params: Array<string | number> = [filter.projectId];
  if (filter.requirementId) {
    conditions.push('tp.requirement_id = ?');
    params.push(filter.requirementId);
  }
  if (filter.requirementPointId) {
    conditions.push('tp.requirement_point_id = ?');
    params.push(filter.requirementPointId);
  }
  if (filter.keyword) {
    conditions.push('(tp.title LIKE ? OR tp.detail LIKE ? OR tp.expected LIKE ? OR tp.precondition LIKE ?)');
    const kw = `%${filter.keyword}%`;
    params.push(kw, kw, kw, kw);
  }
  if (filter.quality) {
    conditions.push('tp.quality_status = ?');
    params.push(filter.quality);
  }
  if (filter.coverage === 'covered' || filter.coverage === 'uncovered') {
    const covered = filter.coverage === 'covered' ? '' : 'NOT ';
    conditions.push(
      `${covered}EXISTS (SELECT 1 FROM case_test_points ctp JOIN cases c ON c.id = ctp.case_id WHERE ctp.test_point_id = tp.id AND c.deleted_at IS NULL)`,
    );
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const total = Number(((await database.get(`SELECT COUNT(*) AS n FROM test_points tp ${where}`, [...params])) as { n: number }).n);
  const rows = (await database.all(`SELECT tp.id, tp.title, tp.category, tp.priority, tp.detail, tp.precondition, tp.method, tp.test_data, tp.expected,
      tp.quality_status, tp.source_excerpt, tp.source_ref,
      rp.title AS requirement_point_title, rq.name AS requirement_name, rq.id AS requirement_id,
      EXISTS (SELECT 1 FROM case_test_points ctp JOIN cases c ON c.id = ctp.case_id WHERE ctp.test_point_id = tp.id AND c.deleted_at IS NULL) AS covered,
      (SELECT COUNT(*) FROM case_test_points ctp JOIN cases c ON c.id = ctp.case_id WHERE ctp.test_point_id = tp.id AND c.deleted_at IS NULL) AS case_count,
      (SELECT GROUP_CONCAT(c.external_id, '、') FROM case_test_points ctp JOIN cases c ON c.id = ctp.case_id WHERE ctp.test_point_id = tp.id AND c.deleted_at IS NULL) AS covering_cases
     FROM test_points tp
     LEFT JOIN requirement_points rp ON rp.id = tp.requirement_point_id
     LEFT JOIN requirements rq ON rq.id = tp.requirement_id
     ${where}
     ORDER BY tp.requirement_id, tp.id
     LIMIT ? OFFSET ?`, [...params, filter.limit, filter.offset])) as McpRow[];
  return { total, rows };
}

/** 自动化运行记录（最近 50 次）。 */
export async function listAutomationRunsForMcp(projectId: number, database: AsyncQueryable = asyncDb): Promise<McpRow[]> {
  return (await database.all(`SELECT run.id, run.trigger_type, run.status, run.continue_on_failure, run.environment_name,
       run.total_count, run.passed_count, run.failed_count, run.error_count,
       run.started_at, run.finished_at, run.created_at, u.display_name AS creator_name
     FROM automation_scenario_runs run
     LEFT JOIN users u ON u.id = run.created_by_user_id
     WHERE run.project_id = ? ORDER BY run.id DESC LIMIT 50`, [projectId])) as McpRow[];
}

/** 当前账号通知分页（含项目/缺陷关联名）。 */
export async function listNotificationsForMcp(
  userId: number,
  unreadOnly: boolean,
  limit: number,
  offset: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; rows: McpRow[] }> {
  const conditions = ['n.user_id = ?'];
  if (unreadOnly) conditions.push('n.read_at IS NULL');
  const where = `WHERE ${conditions.join(' AND ')}`;
  const total = Number(((await database.get(`SELECT COUNT(*) AS n FROM notifications n ${where}`, [userId])) as { n: number }).n);
  const rows = (await database.all(`SELECT n.id, n.type, n.title, n.content, n.read_at, n.created_at, n.project_id, n.defect_id, n.case_id,
       p.name AS project_name, d.defect_no, d.title AS defect_title
     FROM notifications n
     LEFT JOIN projects p ON p.id = n.project_id
     LEFT JOIN defects d ON d.id = n.defect_id
     ${where} ORDER BY n.id DESC LIMIT ? OFFSET ?`, [userId, limit, offset])) as McpRow[];
  return { total, rows };
}

/** 项目原型及画板数。 */
export async function listPrototypesForMcp(projectId: number, database: AsyncQueryable = asyncDb): Promise<McpRow[]> {
  return (await database.all(`SELECT p.id, p.name, p.version_label, p.source_type, p.endpoint_id, p.updated_at,
       (SELECT COUNT(*) FROM prototype_boards b WHERE b.prototype_id = p.id) AS board_count
     FROM prototypes p WHERE p.project_id = ? ORDER BY p.id DESC`, [projectId])) as McpRow[];
}
