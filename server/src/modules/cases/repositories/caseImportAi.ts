/**
 * AI 生成用例导入的数据访问：任务溯源、归属校验预取与批量落库。
 * 导入入口使用 asyncDb.tx，仓储函数末参接收事务连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface GenerationTaskRow {
  id: number;
  project_id: number;
  created_by_user_id: number | null;
  status: string;
  model: string | null;
  prompt_version: string | null;
  finished_at: string | null;
  consumed_at: string | null;
  scope_json: string | null;
}

export interface RequirementPointEndpointRow {
  id: number;
  endpoint_id: number | null;
}

export interface TestPointRefRow {
  id: number;
  requirement_point_id: number | null;
  project_id: number;
}

export interface AiCaseInsertInput {
  projectId: number;
  moduleId: number | null;
  title: string;
  priority: string;
  type: string;
  tags: string;
  precondition: string;
  steps: string;
  expected: string;
  author: string;
  requirementPointId: number | null;
  scenarioId: number | null;
  generationTaskId: number | null;
  generationModel: string | null;
  generationPromptVersion: string | null;
  generatedAt: string | null;
}

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}

export async function listGenerationTasks(
  taskIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<GenerationTaskRow[]> {
  if (!taskIds.length) return [];
  return database.all<GenerationTaskRow>(
    `SELECT id, project_id, created_by_user_id, status, model, prompt_version, finished_at, consumed_at, scope_json
     FROM requirement_extraction_tasks
     WHERE kind = 'case_generation' AND id IN (${placeholders(taskIds)})`,
    [...taskIds],
  );
}

export async function listProjectEndpointIds(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ id: number }>(
    `SELECT id FROM project_endpoints WHERE project_id = ?`,
    [projectId],
  );
  return rows.map((row) => Number(row.id));
}

export async function listValidScenarioIds(
  scenarioIds: readonly number[],
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  if (!scenarioIds.length) return [];
  const rows = await database.all<{ id: number }>(
    `SELECT s.id FROM requirement_scenarios s JOIN requirements r ON r.id = s.requirement_id
     WHERE s.id IN (${placeholders(scenarioIds)}) AND r.project_id = ?`,
    [...scenarioIds, projectId],
  );
  return rows.map((row) => Number(row.id));
}

export async function listRequirementPointEndpoints(
  pointIds: readonly number[],
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointEndpointRow[]> {
  if (!pointIds.length) return [];
  return database.all<RequirementPointEndpointRow>(
    `SELECT p.id, COALESCE(p.endpoint_id, r.endpoint_id) AS endpoint_id
     FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
     WHERE p.id IN (${placeholders(pointIds)}) AND r.project_id = ?`,
    [...pointIds, projectId],
  );
}

/** 同点沿用：该需求点已有关联用例中出现次数最多的模块。 */
export async function findSiblingModule(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  const row = await database.get<{ module_id: number }>(
    `SELECT module_id FROM cases WHERE requirement_point_id = ? AND module_id IS NOT NULL AND deleted_at IS NULL
     GROUP BY module_id ORDER BY COUNT(*) DESC, MAX(id) DESC LIMIT 1`,
    [pointId],
  );
  return row ? Number(row.module_id) : null;
}

export async function listTestPointRefs(
  testPointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<TestPointRefRow[]> {
  if (!testPointIds.length) return [];
  return database.all<TestPointRefRow>(
    `SELECT tp.id, tp.requirement_point_id, r.project_id FROM test_points tp
     JOIN requirements r ON r.id = tp.requirement_id
     WHERE tp.id IN (${placeholders(testPointIds)})`,
    [...testPointIds],
  );
}

export async function insertAiCase(
  input: AiCaseInsertInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO cases (project_id, module_id, title, priority, type, tags, precondition, steps, expected, author, status, requirement_point_id,
       scenario_id, generation_task_id, generation_model, generation_prompt_version, generated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId,
      input.moduleId,
      input.title,
      input.priority,
      input.type,
      input.tags,
      input.precondition,
      input.steps,
      input.expected,
      input.author,
      input.requirementPointId,
      input.scenarioId,
      input.generationTaskId,
      input.generationModel,
      input.generationPromptVersion,
      input.generatedAt,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function insertCaseTestPointLink(
  caseId: number,
  testPointId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO case_test_points (case_id, test_point_id, project_id, source) VALUES (?, ?, ?, 'ai')`,
    [caseId, testPointId, projectId],
  );
}
