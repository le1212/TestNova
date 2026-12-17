/**
 * 需求点数据访问：需求点读取/写入、引用迁移与用例挂接。
 * 只包含 SQL 与行映射，不含业务规则与 HTTP 语义。
 *
 * 全部函数使用 AsyncQueryable；事务由调用方（service 层）经 asyncDb.tx 开启并传入 tx。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface RequirementPointScopeRow {
  id: number;
  title: string;
  description: string;
  priority: string;
  category: string | null;
  endpoint_id: number | null;
  document_endpoint_id: number | null;
  effective_endpoint_id: number | null;
  effective_endpoint_name: string | null;
  test_point_count: number;
  sort: number;
  [key: string]: unknown;
}

export interface RequirementPointPlanRow {
  id: number;
  title: string;
  description: string;
  priority: string;
  category: string;
  status: string | null;
}

export interface RequirementPointOwnerRow {
  id: number;
  requirement_id: number;
  project_id: number;
  title: string;
  description: string;
  priority: string;
  category: string | null;
  code: string | null;
  endpoint_id: number | null;
  business_domain_id: number | null;
  status: string;
  sort: number;
  [key: string]: unknown;
}

export interface RequirementPointTitleRow {
  id: number;
  title: string;
}

export interface RequirementDeleteCountRow {
  point_count: number;
  test_point_count: number;
  case_count: number;
}

const placeholdersOf = (count: number): string => Array.from({ length: count }, () => '?').join(',');

/** 生成设计入口：按项目与需求点 ID 批量读取需求点（含所属文档 ID）。 */
export async function listRequirementPointsByIdsInProject(
  projectId: number,
  pointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; title: string; description: string | null; category: string | null; requirement_id: number }>> {
  if (!pointIds.length) return [];
  return database.all(
    `SELECT p.id, p.title, p.description, p.category, p.requirement_id
     FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
     WHERE r.project_id = ? AND p.id IN (${placeholdersOf(pointIds.length)})
     ORDER BY p.requirement_id, p.sort, p.id`,
    [projectId, ...pointIds],
  );
}

/* ---------- 提取范围 ---------- */

export async function listRequirementPointsForScopeAsync(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointScopeRow[]> {
  return database.all<RequirementPointScopeRow>(
    `SELECT p.*, r.endpoint_id AS document_endpoint_id,
      COALESCE(p.endpoint_id, r.endpoint_id) AS effective_endpoint_id,
      e.name AS effective_endpoint_name,
      (SELECT COUNT(*) FROM test_points tp WHERE tp.requirement_point_id = p.id) AS test_point_count
     FROM requirement_points p
     JOIN requirements r ON r.id = p.requirement_id
     LEFT JOIN project_endpoints e ON e.id = COALESCE(p.endpoint_id, r.endpoint_id)
     WHERE p.requirement_id = ? ORDER BY p.sort, p.id`,
    [requirementId],
  );
}

/* ---------- 需求点端归属 ---------- */

/** 文档级端只补需求点的空端，绝不覆盖已有点级归属。 */
export async function fillMissingPointEndpointsByRequirement(
  requirementId: number,
  endpointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirement_points SET endpoint_id = ?, updated_at = datetime('now','localtime')
     WHERE requirement_id = ? AND endpoint_id IS NULL`,
    [endpointId, requirementId],
  );
  return Number(result.changes) || 0;
}

/* ---------- 需求点增改（需求写入服务） ---------- */

export async function findPointOwnerAsync(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointOwnerRow | undefined> {
  return database.get<RequirementPointOwnerRow>(
    `SELECT p.*, r.project_id FROM requirement_points p
     JOIN requirements r ON r.id = p.requirement_id WHERE p.id = ?`,
    [pointId],
  );
}

export async function nextRequirementPointSort(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ s: number }>(
    `SELECT COALESCE(MAX(sort), 0) AS s FROM requirement_points WHERE requirement_id = ?`,
    [requirementId],
  );
  return Number(row?.s || 0);
}

export async function insertRequirementPointFull(
  input: {
    requirementId: number;
    title: string;
    description: string;
    priority: string;
    category: string | null;
    code: string | null;
    endpointId: number | null;
    businessDomainId: number | null;
    status: string;
    sort: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirement_points (requirement_id, title, description, priority, category, code, endpoint_id, business_domain_id, status, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.requirementId,
      input.title,
      input.description,
      input.priority,
      input.category,
      input.code,
      input.endpointId,
      input.businessDomainId,
      input.status,
      input.sort,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function updateRequirementPointFull(
  input: {
    id: number;
    title: string;
    description: string;
    priority: string;
    category: string | null;
    code: string | null;
    endpointId: number | null;
    businessDomainId: number | null;
    status: string;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirement_points SET title = ?, description = ?, priority = ?, category = ?, code = ?,
       endpoint_id = ?, business_domain_id = ?, status = ?, updated_at = ? WHERE id = ?`,
    [
      input.title,
      input.description,
      input.priority,
      input.category,
      input.code,
      input.endpointId,
      input.businessDomainId,
      input.status,
      input.updatedAt,
      input.id,
    ],
  );
  return Number(result.changes) || 0;
}

/* ---------- 纠偏计划 ---------- */

/** 需求点被下游引用的数量（测试点 / 场景步骤 / 点上评论）；删除守卫共用同一口径。 */
export async function countPointReferences(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n?: number }>(
    `SELECT (SELECT COUNT(*) FROM test_points WHERE requirement_point_id = ?)
          + (SELECT COUNT(*) FROM requirement_scenario_items WHERE requirement_point_id = ?)
          + (SELECT COUNT(*) FROM req_comments WHERE point_id = ?) AS n`,
    [pointId, pointId, pointId],
  );
  return Number(row?.n || 0);
}

/** update/merge 的字段写入：只覆盖传入字段，null 表示保留原值。 */
export async function updateRequirementPointFields(
  input: {
    id: number;
    requirementId: number;
    title: string | null;
    description: string | null;
    priority: string | null;
    category: string | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirement_points
     SET title = COALESCE(?, title), description = COALESCE(?, description),
         priority = COALESCE(?, priority), category = COALESCE(?, category), updated_at = ?
     WHERE id = ? AND requirement_id = ?`,
    [
      input.title,
      input.description,
      input.priority,
      input.category,
      input.updatedAt,
      input.id,
      input.requirementId,
    ],
  );
  return Number(result.changes) || 0;
}

export async function deleteRequirementPoint(
  pointId: number,
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM requirement_points WHERE id = ? AND requirement_id = ?`,
    [pointId, requirementId],
  );
  return Number(result.changes) || 0;
}

export async function deleteRequirementPointAnalysis(
  requirementId: number,
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM requirement_point_ai_analysis WHERE requirement_id = ? AND requirement_point_id = ?`,
    [requirementId, pointId],
  );
  return Number(result.changes) || 0;
}

export async function insertRequirementPointWithNextSort(
  input: {
    requirementId: number;
    title: string;
    description: string;
    priority: string;
    category: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirement_points (requirement_id, title, description, priority, category, status, sort)
     VALUES (?, ?, ?, ?, ?, 'open', (SELECT COALESCE(MAX(sort), 0) + 1 FROM requirement_points WHERE requirement_id = ?))`,
    [
      input.requirementId,
      input.title,
      input.description,
      input.priority,
      input.category,
      input.requirementId,
    ],
  );
  return Number(result.lastInsertRowid);
}

/** merge 的测试点来源标记：逐点打 merged_from，保证迁移后的测试点仍能解释来路。 */
export async function stampMergedTestPointSources(
  requirementId: number,
  merges: ReadonlyArray<{ absorbId: number; title: string }>,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  for (const merge of merges) {
    await database.run(
      `UPDATE test_points SET merged_from = ? WHERE requirement_id = ? AND requirement_point_id = ?`,
      [merge.title || null, requirementId, merge.absorbId],
    );
  }
}

/** merge 的引用随迁：测试点/场景步骤/缺陷关联重挂到主点，评论迁到主点，被吸收点的深度分析随点删除。 */
export async function reassignMergedPointLinks(
  requirementId: number,
  primaryId: number,
  absorbIds: readonly number[],
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!absorbIds.length) return;
  const placeholders = placeholdersOf(absorbIds.length);
  await database.run(
    `UPDATE test_points SET requirement_point_id = ?, updated_at = ?
     WHERE requirement_id = ? AND requirement_point_id IN (${placeholders})`,
    [primaryId, updatedAt, requirementId, ...absorbIds],
  );
  await database.run(
    `DELETE FROM requirement_scenario_items WHERE requirement_point_id IN (${placeholders})
     AND scenario_id IN (SELECT scenario_id FROM requirement_scenario_items WHERE requirement_point_id = ?)`,
    [...absorbIds, primaryId],
  );
  await database.run(
    `UPDATE requirement_scenario_items SET requirement_point_id = ? WHERE requirement_point_id IN (${placeholders})`,
    [primaryId, ...absorbIds],
  );
  await database.run(
    `DELETE FROM defect_requirements WHERE requirement_point_id IN (${placeholders})
     AND defect_id IN (SELECT defect_id FROM defect_requirements WHERE requirement_point_id = ?)`,
    [...absorbIds, primaryId],
  );
  await database.run(
    `UPDATE defect_requirements SET requirement_point_id = ? WHERE requirement_point_id IN (${placeholders})`,
    [primaryId, ...absorbIds],
  );
  await database.run(
    `UPDATE req_comments SET point_id = ? WHERE point_id IN (${placeholders})`,
    [primaryId, ...absorbIds],
  );
  await database.run(
    `DELETE FROM requirement_point_ai_analysis WHERE requirement_id = ? AND requirement_point_id IN (${placeholders})`,
    [requirementId, ...absorbIds],
  );
}

export async function deleteRequirementPointsByIds(
  requirementId: number,
  pointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!pointIds.length) return 0;
  const result = await database.run(
    `DELETE FROM requirement_points WHERE id IN (${placeholdersOf(pointIds.length)}) AND requirement_id = ?`,
    [...pointIds, requirementId],
  );
  return Number(result.changes) || 0;
}

/* ---------- 文档删除统计 ---------- */

export async function countRequirementDeleteImpact(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementDeleteCountRow> {
  const row = await database.get<RequirementDeleteCountRow>(
    `SELECT
      (SELECT COUNT(*) FROM requirement_points p WHERE p.requirement_id = ?) AS point_count,
      (SELECT COUNT(*) FROM test_points t WHERE t.requirement_id = ?) AS test_point_count,
      (SELECT COUNT(*)
        FROM cases c
        JOIN requirement_points p ON p.id = c.requirement_point_id
        WHERE p.requirement_id = ? AND c.deleted_at IS NULL) AS case_count`,
    [requirementId, requirementId, requirementId],
  );
  return {
    point_count: Number(row?.point_count || 0),
    test_point_count: Number(row?.test_point_count || 0),
    case_count: Number(row?.case_count || 0),
  };
}

export async function listRequirementPointTitles(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointTitleRow[]> {
  return database.all<RequirementPointTitleRow>(
    `SELECT id, title FROM requirement_points WHERE requirement_id = ?`,
    [requirementId],
  );
}

export interface RequirementPointPolishContextRow {
  id: number;
  description: string | null;
  title: string;
  priority: string;
  category: string | null;
  status: string;
  project_id: number;
  source_file: string | null;
  requirement_id: number;
}

export async function findRequirementPointPolishContextAsync(
  pointId: number,
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointPolishContextRow | undefined> {
  return database.get<RequirementPointPolishContextRow>(
    `SELECT p.id, p.description, p.title, p.priority, p.category, p.status,
            r.project_id, r.source_file, r.id AS requirement_id
     FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
     WHERE p.id = ? AND p.requirement_id = ?`,
    [pointId, requirementId],
  );
}

export async function findRequirementPointPolishCacheAsync(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, unknown> | undefined> {
  return database.get<Record<string, unknown>>(
    `SELECT * FROM requirement_point_polish WHERE requirement_point_id = ?`,
    [pointId],
  );
}
