/** 需求文档数据访问：需求文档、纠偏/结构化缓存、场景覆盖与需求分类建树。只包含 SQL 与行映射。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface RequirementRow {
  id: number;
  project_id: number;
  name: string;
  version: string | null;
  description: string | null;
  endpoint_id: number | null;
  raw_content: string | null;
  [key: string]: unknown;
}

export interface RequirementBoundPrototypeEndpointRow {
  id: number;
  name: string;
  endpoint_id: number | null;
}

export interface RequirementAuditRow {
  id: number;
  name: string;
  raw_content: string | null;
}

export interface FixPlanCacheRow {
  ops: string;
  summary: string;
  created_at: string;
}

export interface StructureCacheRow {
  points: string;
  warnings: string;
}

export interface ScenarioSummaryRow {
  id: number;
  requirement_id: number;
  name: string;
  kind: string;
  description: string | null;
  sort: number;
  created_at?: string;
  updated_at?: string;
  item_count: number;
  linked_count: number;
  covered_point_count: number;
  e2e_case_count: number;
  requirement_name?: string;
  [key: string]: unknown;
}

export interface ScenarioItemQueryRow {
  id: number;
  requirement_point_id: number | null;
  label: string;
  position: number;
  point_title: string | null;
  point_priority: string | null;
  case_count: number;
}

export interface CategoryGroupRow {
  endpoint_id: number | null;
  endpoint_name: string | null;
  endpoint_sort: number | null;
  category: string;
  point_count: number;
}

export interface ProjectModuleRow {
  id: number;
  name: string;
  parent_name: string | null;
}

export interface CaseModuleCandidateRow {
  id: number;
  endpoint_name: string | null;
  category: string | null;
}

export async function findRequirementProjectId(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return database.get<{ project_id: number }>(
    `SELECT project_id FROM requirements WHERE id = ?`,
    [requirementId],
  );
}

export async function findRequirementDetail(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, unknown> | undefined> {
  return database.get<Record<string, unknown>>(
    `SELECT r.*, e.name AS endpoint_name
     FROM requirements r LEFT JOIN project_endpoints e ON e.id = r.endpoint_id
     WHERE r.id = ?`,
    [requirementId],
  );
}

/** 需求名（轻量查询）：原型建议与任务展示共用。 */
const REQUIREMENT_NAME_SQL = `SELECT name FROM requirements WHERE id = ?`;

export async function findRequirementName(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ name: string } | undefined> {
  return database.get<{ name: string }>(REQUIREMENT_NAME_SQL, [id]);
}

/** 覆盖审计：只取审计所需的需求原文三元组。 */
const REQUIREMENT_AUDIT_SQL = `SELECT id, name, raw_content FROM requirements WHERE id = ? AND project_id = ?`;

export async function findRequirementForAudit(
  requirementId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementAuditRow | undefined> {
  return database.get<RequirementAuditRow>(REQUIREMENT_AUDIT_SQL, [requirementId, projectId]);
}

export async function findProjectRequirementRaw(
  requirementId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementAuditRow | undefined> {
  return database.get<RequirementAuditRow>(REQUIREMENT_AUDIT_SQL, [requirementId, projectId]);
}

/* ---------- 需求文档读写 ---------- */

export async function findRequirementRowAsync(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementRow | undefined> {
  return database.get<RequirementRow>(`SELECT * FROM requirements WHERE id = ?`, [requirementId]);
}

export async function insertRequirementDocumentFull(
  input: {
    projectId: number;
    name: string;
    version: string;
    description: string;
    createdBy: string;
    endpointId: number | null;
    rawContent: string | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirements (project_id, name, version, description, created_by, endpoint_id, raw_content)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId,
      input.name,
      input.version,
      input.description,
      input.createdBy,
      input.endpointId,
      input.rawContent,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function updateRequirementDocument(
  input: {
    id: number;
    name: string;
    version: string | null;
    description: string | null;
    endpointId: number | null;
    rawContent: string | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirements SET name = ?, version = ?, description = ?, endpoint_id = ?, raw_content = ?, updated_at = ?
     WHERE id = ?`,
    [
      input.name,
      input.version,
      input.description,
      input.endpointId,
      input.rawContent,
      input.updatedAt,
      input.id,
    ],
  );
  return Number(result.changes) || 0;
}

export async function findProjectEndpointName(
  endpointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ name: string } | undefined> {
  return database.get<{ name: string }>(
    `SELECT name FROM project_endpoints WHERE id = ?`,
    [endpointId],
  );
}

/** 文档绑定原型的端：文档端变更时的冲突保护依据。 */
export async function listRequirementBoundPrototypeEndpoints(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementBoundPrototypeEndpointRow[]> {
  return database.all<RequirementBoundPrototypeEndpointRow>(
    `SELECT DISTINCT p.id, p.name, p.endpoint_id
     FROM requirement_board_links l
     JOIN prototype_boards pb ON pb.id = l.board_id
     JOIN prototypes p ON p.id = pb.prototype_id
     WHERE l.requirement_id = ?`,
    [requirementId],
  );
}

export async function deleteRequirement(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM requirements WHERE id = ?`,
    [requirementId],
  );
  return Number(result.changes) || 0;
}

/** 文档删除时可选软删关联用例：必须在删文档（外键置空需求点）之前执行。 */
export async function softDeleteRequirementCases(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE cases
     SET deleted_at = datetime('now','localtime'), updated_at = datetime('now','localtime')
     WHERE deleted_at IS NULL
       AND requirement_point_id IN (SELECT id FROM requirement_points WHERE requirement_id = ?)`,
    [requirementId],
  );
  return Number(result.changes) || 0;
}

/* ---------- 纠偏计划 / 结构化缓存 ---------- */

export async function readFixPlanCache(
  requirementId: number,
  contentHash: string,
  pointsHash: string,
  planVersion: number,
  database: AsyncQueryable = asyncDb,
): Promise<FixPlanCacheRow | undefined> {
  return database.get<FixPlanCacheRow>(
    `SELECT ops, summary, created_at FROM requirement_fixplan_cache
     WHERE requirement_id = ? AND content_hash = ? AND points_hash = ? AND plan_version = ?`,
    [requirementId, contentHash, pointsHash, planVersion],
  );
}

export async function upsertFixPlanCache(
  input: {
    requirementId: number;
    contentHash: string;
    pointsHash: number | string;
    planVersion: number;
    ops: string;
    summary: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO requirement_fixplan_cache (requirement_id, content_hash, points_hash, plan_version, ops, summary)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(requirement_id, content_hash, points_hash, plan_version)
     DO UPDATE SET ops = excluded.ops, summary = excluded.summary, created_at = excluded.created_at`,
    [input.requirementId, input.contentHash, input.pointsHash, input.planVersion, input.ops, input.summary],
  );
}

/** 同文档的其他指纹行（原文或需求点演进后的旧计划）一并清理，每文档每模式只保留最新一份。 */
export async function deleteOtherFixPlanCaches(
  requirementId: number,
  contentHash: string,
  pointsHash: number | string,
  planVersion: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `DELETE FROM requirement_fixplan_cache
     WHERE requirement_id = ? AND content_hash = ? AND NOT (points_hash = ? AND plan_version = ?)`,
    [requirementId, contentHash, pointsHash, planVersion],
  );
}

export async function readStructureCache(
  requirementId: number,
  contentHash: string,
  promptVersion: number,
  database: AsyncQueryable = asyncDb,
): Promise<StructureCacheRow | undefined> {
  return database.get<StructureCacheRow>(
    `SELECT points, warnings FROM requirement_structure_cache
     WHERE requirement_id = ? AND content_hash = ? AND prompt_version = ?`,
    [requirementId, contentHash, promptVersion],
  );
}

export async function upsertStructureCache(
  input: {
    requirementId: number;
    contentHash: string;
    promptVersion: number;
    points: string;
    warnings: string;
    shardCount: number;
    createdAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO requirement_structure_cache (requirement_id, content_hash, prompt_version, points, warnings, shard_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(requirement_id, content_hash, prompt_version)
     DO UPDATE SET points = excluded.points, warnings = excluded.warnings, shard_count = excluded.shard_count, created_at = excluded.created_at`,
    [
      input.requirementId,
      input.contentHash,
      input.promptVersion,
      input.points,
      input.warnings,
      input.shardCount,
      input.createdAt,
    ],
  );
}

export async function deleteOtherStructureCaches(
  requirementId: number,
  contentHash: string,
  promptVersion: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `DELETE FROM requirement_structure_cache
     WHERE requirement_id = ? AND NOT (content_hash = ? AND prompt_version = ?)`,
    [requirementId, contentHash, promptVersion],
  );
}

/* ---------- 业务场景覆盖 ---------- */

const SCENARIO_SUMMARY_COLUMNS = `
  s.id, s.requirement_id, s.name, s.kind, s.description, s.sort, s.created_at, s.updated_at,
  (SELECT COUNT(*) FROM requirement_scenario_items i WHERE i.scenario_id = s.id) AS item_count,
  (SELECT COUNT(DISTINCT i.requirement_point_id) FROM requirement_scenario_items i
     WHERE i.scenario_id = s.id AND i.requirement_point_id IS NOT NULL) AS linked_count,
  (SELECT COUNT(DISTINCT i.requirement_point_id) FROM requirement_scenario_items i
     WHERE i.scenario_id = s.id AND i.requirement_point_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM cases c WHERE c.requirement_point_id = i.requirement_point_id AND c.deleted_at IS NULL AND c.scenario_id IS NULL)) AS covered_point_count,
  (SELECT COUNT(*) FROM cases c WHERE c.scenario_id = s.id AND c.deleted_at IS NULL) AS e2e_case_count`;

const SCENARIO_ITEM_SELECT = `
  SELECT i.id, i.requirement_point_id, i.label, i.position,
    p.title AS point_title, p.priority AS point_priority,
    (SELECT COUNT(*) FROM cases c WHERE c.requirement_point_id = i.requirement_point_id AND c.deleted_at IS NULL) AS case_count
  FROM requirement_scenario_items i
  LEFT JOIN requirement_points p ON p.id = i.requirement_point_id
  WHERE i.scenario_id = ? ORDER BY i.position, i.id`;

export interface ScenarioE2eSourceRow {
  id: number;
  name: string;
  kind: string;
  description: string;
}

export interface ScenarioE2eItemRow {
  requirement_point_id: number | null;
  label: string;
  point_title: string | null;
  point_description: string | null;
  point_priority: string | null;
}

/** E2E 生成读取场景事实：场景不存在或不属于该项目时返回 undefined。 */
export async function findScenarioE2eSourceAsync(
  projectId: number,
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioE2eSourceRow | undefined> {
  return database.get<ScenarioE2eSourceRow>(
    `SELECT s.id, s.name, s.kind, s.description
     FROM requirement_scenarios s JOIN requirements r ON r.id = s.requirement_id
     WHERE s.id = ? AND r.project_id = ?`,
    [scenarioId, projectId],
  );
}

export async function listScenarioE2eItemsAsync(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioE2eItemRow[]> {
  return database.all<ScenarioE2eItemRow>(
    `SELECT i.requirement_point_id, i.label, p.title AS point_title,
      p.description AS point_description, p.priority AS point_priority
     FROM requirement_scenario_items i
     LEFT JOIN requirement_points p ON p.id = i.requirement_point_id
     WHERE i.scenario_id = ? ORDER BY i.position, i.id`,
    [scenarioId],
  );
}

export async function listProjectScenarioCoverageRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioSummaryRow[]> {
  return database.all<ScenarioSummaryRow>(
    `SELECT ${SCENARIO_SUMMARY_COLUMNS}, r.name AS requirement_name
     FROM requirement_scenarios s
     JOIN requirements r ON r.id = s.requirement_id
     WHERE r.project_id = ? ORDER BY r.id DESC, s.sort, s.id`,
    [projectId],
  );
}

export async function listRequirementScenarioSummaryRows(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioSummaryRow[]> {
  return database.all<ScenarioSummaryRow>(
    `SELECT ${SCENARIO_SUMMARY_COLUMNS} FROM requirement_scenarios s
     WHERE s.requirement_id = ? ORDER BY s.sort, s.id`,
    [requirementId],
  );
}

export async function listScenarioItemRows(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioItemQueryRow[]> {
  return database.all<ScenarioItemQueryRow>(SCENARIO_ITEM_SELECT, [scenarioId]);
}
