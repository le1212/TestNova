/**
 * 测试点域数据访问：只允许出现 SQL 与行映射，不含业务规则与 HTTP 语义。
 * 所有函数接收可选 AsyncQueryable，便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';

/** 路由 id 参数按原样透传时可能是字符串（历史行为：非数字 id 匹配不到任何行）。 */
export type TestPointId = number | string;

export interface TestPointRow {
  id: number;
  project_id: number;
  requirement_id: number | null;
  title: string;
  category: string | null;
  detail: string | null;
  source: string;
  created_at: string;
  updated_at: string;
  priority: string | null;
  technique: string | null;
  precondition: string | null;
  method: string | null;
  test_data: string | null;
  expected: string | null;
  source_excerpt: string | null;
  source_ref: string | null;
  quality_status: string;
  requirement_point_id: number | null;
  prototype_board_id: number | null;
}

export interface TestPointListRow extends TestPointRow {
  requirement_point_title: string | null;
}

export interface TestPointReviewRow {
  id: number;
  requirement_id: number;
  content_json: string;
  source_hash: string;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface TestPointReviewSourceRow {
  title: string;
  category: string | null;
  detail: string | null;
  requirement_point_id: number | null;
  priority: string | null;
  technique: string | null;
  precondition: string | null;
  method: string | null;
  test_data: string | null;
  expected: string | null;
  source_excerpt: string | null;
  source_ref: string | null;
}

export interface RequirementReviewMetaRow {
  name: string;
  version: string | null;
  description: string | null;
}

export interface RequirementPointReviewMetaRow {
  title: string;
  description: string | null;
  priority: string;
  category: string | null;
  status: string;
}

export interface UpdateTestPointInput {
  title: string;
  category: string;
  priority: string | null;
  technique: string | null;
  precondition: string | null;
  method: string | null;
  test_data: string | null;
  expected: string | null;
  source_excerpt: string | null;
  source_ref: string | null;
  detail: string;
  quality_status: string;
  source: string;
  requirement_point_id: number | null;
  prototype_board_id: number | null;
  updated_at: string;
}

export interface ListTestPointsFilter {
  projectId: number;
  requirementId?: number | null;
  requirementPointId?: number | null;
}

export interface RequirementPointDesignTestPointRow {
  id: number;
  requirement_point_id: number;
  title: string;
  category: string | null;
  detail: string | null;
  priority: string | null;
  technique: string | null;
  precondition: string | null;
  method: string | null;
  test_data: string | null;
  expected: string | null;
  source_excerpt: string | null;
  source_ref: string | null;
  quality_status: string | null;
}

/** 生成设计入口：按需求点批量读取已保存的测试点。 */
export async function listTestPointsByRequirementPointIds(
  projectId: number,
  pointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointDesignTestPointRow[]> {
  if (!pointIds.length) return [];
  const placeholders = pointIds.map(() => '?').join(',');
  return database.all<RequirementPointDesignTestPointRow>(
    `SELECT id, requirement_point_id, title, category, detail, priority, technique, precondition, method, test_data,
        expected, source_excerpt, source_ref, quality_status
      FROM test_points
      WHERE project_id = ? AND requirement_point_id IN (${placeholders})
      ORDER BY requirement_point_id, id`,
    [projectId, ...pointIds],
  );
}

export async function listTestPoints(
  filter: ListTestPointsFilter,
  database: AsyncQueryable = asyncDb,
): Promise<TestPointListRow[]> {
  const conditions = ['tp.project_id = ?'];
  const params: SqlParam[] = [filter.projectId];
  if (filter.requirementId) {
    conditions.push('tp.requirement_id = ?');
    params.push(filter.requirementId);
  }
  if (filter.requirementPointId != null) {
    conditions.push('tp.requirement_point_id = ?');
    params.push(filter.requirementPointId);
  }
  return database.all<TestPointListRow>(
    `SELECT tp.*, p.title AS requirement_point_title
     FROM test_points tp LEFT JOIN requirement_points p ON p.id = tp.requirement_point_id
     WHERE ${conditions.join(' AND ')} ORDER BY tp.id ASC`,
    params,
  );
}

export async function findRequirementInProject(
  requirementId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM requirements WHERE id = ? AND project_id = ?`,
    [requirementId, projectId],
  );
}

export async function findTestPointById(
  id: TestPointId,
  database: AsyncQueryable = asyncDb,
): Promise<TestPointRow | undefined> {
  return database.get<TestPointRow>(`SELECT * FROM test_points WHERE id = ?`, [id]);
}

export async function findRequirementProject(
  requirementId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  if (requirementId == null) return undefined;
  return database.get<{ project_id: number }>(`SELECT project_id FROM requirements WHERE id = ?`, [requirementId]);
}

export async function updateTestPoint(
  id: TestPointId,
  input: UpdateTestPointInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE test_points SET title = ?, category = ?, priority = ?, technique = ?, precondition = ?, method = ?, test_data = ?,
       expected = ?, source_excerpt = ?, source_ref = ?, detail = ?, quality_status = ?, source = ?,
       requirement_point_id = ?, prototype_board_id = ?, updated_at = ?
     WHERE id = ?`,
    [
      input.title, input.category, input.priority, input.technique, input.precondition, input.method,
      input.test_data, input.expected, input.source_excerpt, input.source_ref, input.detail,
      input.quality_status, input.source, input.requirement_point_id, input.prototype_board_id,
      input.updated_at, id,
    ],
  );
  return result.changes;
}

export async function deleteTestPoint(id: TestPointId, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM test_points WHERE id = ?`, [id]);
  return result.changes;
}

export async function findTestPointReview(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<TestPointReviewRow | undefined> {
  return database.get<TestPointReviewRow>(`SELECT * FROM test_point_reviews WHERE requirement_id = ?`, [requirementId]);
}

export async function listTestPointsForReviewHash(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<TestPointReviewSourceRow[]> {
  return database.all<TestPointReviewSourceRow>(
    `SELECT title, category, detail, requirement_point_id, priority, technique, precondition, method, test_data, expected, source_excerpt, source_ref
      FROM test_points WHERE requirement_id = ? ORDER BY id`,
    [requirementId],
  );
}

export async function findRequirementReviewMeta(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementReviewMetaRow | undefined> {
  return database.get<RequirementReviewMetaRow>(
    `SELECT name, version, description FROM requirements WHERE id = ?`,
    [requirementId],
  );
}

export async function listRequirementPointsReviewMeta(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointReviewMetaRow[]> {
  return database.all<RequirementPointReviewMetaRow>(
    `SELECT title, description, priority, category, status FROM requirement_points WHERE requirement_id = ? ORDER BY sort, id`,
    [requirementId],
  );
}

export async function findRequirementPointInRequirement(
  pointId: number,
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM requirement_points WHERE id = ? AND requirement_id = ?`,
    [pointId, requirementId],
  );
}

export async function findPrototypeBoardById(
  boardId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(`SELECT id FROM prototype_boards WHERE id = ?`, [boardId]);
}

/* ---------- 生成范围归属（caseGenerationTargets 服务） ---------- */

export async function findRequirementPointsInProject(
  pointIds: readonly number[],
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; requirement_id: number }>> {
  if (!pointIds.length) return [];
  const placeholders = pointIds.map(() => '?').join(',');
  return database.all<{ id: number; requirement_id: number }>(
    `SELECT p.id, p.requirement_id FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
     WHERE r.project_id = ? AND p.id IN (${placeholders})`,
    [projectId, ...pointIds],
  );
}

/* ---------- 任务视图需求点标题（caseGenerationView 服务） ---------- */

export async function listRequirementPointTitlesByIds(
  pointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; title: string }>> {
  if (!pointIds.length) return [];
  const placeholders = pointIds.map(() => '?').join(',');
  return database.all<{ id: number; title: string }>(
    `SELECT id, title FROM requirement_points WHERE id IN (${placeholders})`,
    [...pointIds],
  );
}

/* ---------- 测试点保存（同步过渡：testPointSave 服务） ---------- */

export interface TestPointInsertInput {
  projectId: number;
  requirementId: number;
  title: string;
  category: string;
  priority: string | null;
  technique: string | null;
  precondition: string | null;
  method: string | null;
  test_data: string | null;
  expected: string | null;
  source_excerpt: string | null;
  source_ref: string | null;
  detail: string;
  quality_status: string;
  source: string;
  requirement_point_id: number | null;
  prototype_board_id: number | null;
}




export async function listTestPointsForRequirement(
  projectId: number,
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<TestPointRow[]> {
  return database.all<TestPointRow>(
    `SELECT * FROM test_points WHERE project_id = ? AND requirement_id = ? ORDER BY id`,
    [projectId, requirementId],
  );
}

export async function listTestPointTitlesForRequirement(
  projectId: number,
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string[]> {
  const rows = await database.all<{ title: string }>(
    `SELECT title FROM test_points WHERE project_id = ? AND requirement_id = ?`,
    [projectId, requirementId],
  );
  return rows.map((row) => String(row.title || ''));
}


export async function insertTestPoint(
  input: TestPointInsertInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO test_points (project_id, requirement_id, title, category, priority, technique, precondition, method, test_data,
       expected, source_excerpt, source_ref, detail, quality_status, source, requirement_point_id, prototype_board_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.projectId, input.requirementId, input.title, input.category, input.priority, input.technique,
     input.precondition, input.method, input.test_data, input.expected, input.source_excerpt, input.source_ref,
     input.detail, input.quality_status, input.source, input.requirement_point_id, input.prototype_board_id],
  );
  return Number(result.lastInsertRowid);
}

export async function updateTestPointInRequirement(
  id: number,
  input: Omit<TestPointInsertInput, 'projectId' | 'requirementId'>,
  requirementId: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE test_points SET title = ?, category = ?, priority = ?, technique = ?, precondition = ?, method = ?, test_data = ?,
       expected = ?, source_excerpt = ?, source_ref = ?, detail = ?, quality_status = ?, source = ?, requirement_point_id = ?,
       prototype_board_id = ?, updated_at = ?
     WHERE id = ? AND requirement_id = ?`,
    [input.title, input.category, input.priority, input.technique, input.precondition, input.method,
     input.test_data, input.expected, input.source_excerpt, input.source_ref, input.detail, input.quality_status,
     input.source, input.requirement_point_id, input.prototype_board_id, updatedAt, id, requirementId],
  );
  return Number(result.changes);
}

export async function deleteTestPointsExcept(
  projectId: number,
  requirementId: number,
  keepIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  const suffix = keepIds.length ? ` AND id NOT IN (${keepIds.map(() => '?').join(',')})` : '';
  await database.run(
    `DELETE FROM test_points WHERE project_id = ? AND requirement_id = ?${suffix}`,
    [projectId, requirementId, ...keepIds],
  );
}

/* ---------- 测试点关联用例（同步过渡：testPointCaseLinking 服务） ---------- */

export interface LinkingTestPointRow {
  id: number;
  title: string;
  expected: string | null;
  source_excerpt: string | null;
  detail: string | null;
  requirement_point_id: number;
  requirement_point_title: string;
}

export async function listUnlinkedTestPointsForLinking(
  requirementId: number,
  filter: { requirementPointId?: number | null; testPointIds?: readonly number[] },
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<LinkingTestPointRow[]> {
  const conditions = [
    'tp.requirement_id = ?',
    'tp.requirement_point_id IS NOT NULL',
    `NOT EXISTS (
      SELECT 1 FROM case_test_points ctp JOIN cases c ON c.id = ctp.case_id
      WHERE ctp.test_point_id = tp.id AND c.deleted_at IS NULL
    )`,
  ];
  const params: Array<string | number> = [requirementId];
  if (filter.requirementPointId) {
    conditions.push('tp.requirement_point_id = ?');
    params.push(filter.requirementPointId);
  }
  if (filter.testPointIds?.length) {
    conditions.push(`tp.id IN (${filter.testPointIds.map(() => '?').join(',')})`);
    params.push(...filter.testPointIds);
  }
  return database.all<LinkingTestPointRow>(
    `SELECT tp.id, tp.title, tp.expected, tp.source_excerpt, tp.detail,
       tp.requirement_point_id, p.title AS requirement_point_title
     FROM test_points tp JOIN requirement_points p ON p.id = tp.requirement_point_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY p.sort, tp.id
     LIMIT ?`,
    [...params, limit],
  );
}

export interface LinkingCaseRow {
  id: number;
  title: string;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
  requirement_point_id: number | null;
}

export async function listCaseCandidatesForLinking(
  requirementId: number,
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<LinkingCaseRow[]> {
  return database.all<LinkingCaseRow>(
    `SELECT c.id, c.title, c.precondition, c.steps, c.expected, c.requirement_point_id
     FROM cases c JOIN requirement_points p ON p.id = c.requirement_point_id
     WHERE p.requirement_id = ? AND c.project_id = ? AND c.deleted_at IS NULL AND c.scenario_id IS NULL
     ORDER BY c.id
     LIMIT ?`,
    [requirementId, projectId, limit],
  );
}

export async function findTestPointsForLinking(
  testPointIds: readonly number[],
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; requirement_point_id: number | null }>> {
  if (!testPointIds.length) return [];
  return database.all<{ id: number; requirement_point_id: number | null }>(
    `SELECT id, requirement_point_id FROM test_points
     WHERE requirement_id = ? AND id IN (${testPointIds.map(() => '?').join(',')})`,
    [requirementId, ...testPointIds],
  );
}

export async function findCasesForLinking(
  caseIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; project_id: number; requirement_point_id: number | null }>> {
  if (!caseIds.length) return [];
  return database.all<{ id: number; project_id: number; requirement_point_id: number | null }>(
    `SELECT id, project_id, requirement_point_id FROM cases
     WHERE id IN (${caseIds.map(() => '?').join(',')}) AND deleted_at IS NULL`,
    [...caseIds],
  );
}

export async function insertCaseTestPointLink(
  caseId: number,
  testPointId: number,
  projectId: number,
  source: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT OR IGNORE INTO case_test_points (case_id, test_point_id, project_id, source) VALUES (?, ?, ?, ?)`,
    [caseId, testPointId, projectId, source],
  );
  return Number(result.changes) || 0;
}
