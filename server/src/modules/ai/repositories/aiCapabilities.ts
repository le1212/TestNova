/**
 * AI 能力数据访问：ai_* / suggestion / 分析-润色-评审缓存的读写，以及能力守卫所需的同步只读模型。
 *
 * AI 能力上下文持有同步连接（ctx.database），因此本文件只提供 `*Sync` 过渡函数；
 * 通用实体查询优先复用 requirements/cases/defects 等既有仓储，这里仅补能力专属读模型。
 * 函数末参统一为 `database: AsyncQueryable = asyncDb`，便于能力与测试注入同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface CaseInsightStoredRow {
  id: number;
  result_json: string;
  content_hash: string;
  updated_at: string;
  display_name: string | null;
  username: string | null;
}

/** 用例建议缓存：按用例 + 内容指纹读取（含生成人展示名）。 */
export async function findCaseInsight(
  caseId: number,
  contentHash: string,
  database: AsyncQueryable = asyncDb,
): Promise<CaseInsightStoredRow | undefined> {
  return await database.get(`SELECT ci.id, ci.result_json, ci.content_hash, ci.updated_at, u.display_name, u.username
     FROM case_insights ci
     LEFT JOIN users u ON u.id = ci.created_by_user_id
     WHERE ci.case_id = ? AND ci.content_hash = ?`, [caseId, contentHash]) as CaseInsightStoredRow | undefined;
}

/** 记录当前用户已读该条建议。 */
export async function touchCaseInsightUser(
  insightId: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT INTO case_insight_users (insight_id, user_id)
     VALUES (?, ?)
     ON CONFLICT(insight_id, user_id) DO UPDATE SET last_seen_at = datetime('now','localtime')`, [insightId, userId]);
}

/** 建议结果按（用例, 内容指纹）幂等写入；返回业务键回查的行，避免依赖连接级 lastInsertRowid。 */
export async function upsertCaseInsight(
  input: {
    caseId: number;
    projectId: number;
    contentHash: string;
    resultJson: string;
    model: string;
    createdByUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; updated_at: string } | undefined> {
  await database.run(`INSERT INTO case_insights (case_id, project_id, content_hash, result_json, model, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(case_id, content_hash) DO UPDATE SET
       result_json = excluded.result_json,
       model = excluded.model,
       created_by_user_id = excluded.created_by_user_id,
       updated_at = datetime('now','localtime')`, [input.caseId, input.projectId, input.contentHash, input.resultJson, input.model, input.createdByUserId]);
  return await database.get(`SELECT id, updated_at FROM case_insights WHERE case_id = ? AND content_hash = ?`, [input.caseId, input.contentHash]) as { id: number; updated_at: string } | undefined;
}

/** 用例改进稿（带决策运行 ID）落草稿，并回读创建时间。 */
export async function insertCaseAiSuggestionWithDecisionRun(
  input: {
    caseId: number;
    projectId: number;
    decisionRunId: number;
    inputSnapshot: string;
    outputJson: string;
    model: string;
    createdByUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; created_at: string | null }> {
  const inserted = await database.run(`INSERT INTO case_ai_suggestions (case_id, project_id, decision_run_id, input_snapshot, output_json, model, status, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?)`, [input.caseId, input.projectId, input.decisionRunId, input.inputSnapshot, input.outputJson, input.model, input.createdByUserId]) as { lastInsertRowid?: number | bigint };
  const id = Number(inserted.lastInsertRowid);
  const row = await database.get(`SELECT created_at, id FROM case_ai_suggestions WHERE id = ?`, [id]) as { created_at: string | null } | undefined;
  return { id, created_at: row?.created_at ?? null };
}

/** 缺陷建议（修改建议 / 总结）落草稿。 */
export async function insertDefectAiSuggestion(
  input: {
    defectId: number;
    projectId: number;
    suggestionType: 'optimize' | 'summary';
    inputSnapshot: string;
    outputJson: string;
    model: string | null;
    createdByUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const inserted = await database.run(`INSERT INTO defect_ai_suggestions (defect_id, project_id, suggestion_type, input_snapshot, output_json, model, status, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?)`, [input.defectId, input.projectId, input.suggestionType, input.inputSnapshot, input.outputJson, input.model, input.createdByUserId]) as { lastInsertRowid?: number | bigint };
  return Number(inserted.lastInsertRowid);
}

export interface DefectSummarySuggestionRow {
  output_json: string | null;
  model: string | null;
  created_at: string;
  creator_name: string | null;
}

/** 缺陷总结：取最近一条 summary 建议（含生成人展示名）。 */
export async function findLatestDefectSummarySuggestion(
  defectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DefectSummarySuggestionRow | undefined> {
  return await database.get(`SELECT s.output_json, s.model, s.created_at, u.display_name AS creator_name
     FROM defect_ai_suggestions s LEFT JOIN users u ON u.id = s.created_by_user_id
     WHERE s.defect_id = ? AND s.suggestion_type = 'summary'
     ORDER BY s.id DESC LIMIT 1`, [defectId]) as DefectSummarySuggestionRow | undefined;
}

/** 需求点深度分析：按需求点读取缓存行。 */
export async function findRequirementPointAnalysis(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, any> | undefined> {
  return await database.get(`SELECT * FROM requirement_point_ai_analysis WHERE requirement_point_id = ?`, [pointId]) as Record<string, any> | undefined;
}

/** 分析开始：置 running，冲突时累加尝试次数。 */
export async function startRequirementPointAnalysis(
  input: {
    projectId: number;
    requirementId: number;
    pointId: number;
    code: string;
    sourceHash: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT INTO requirement_point_ai_analysis (project_id, requirement_id, requirement_point_id, code, status, source_hash, content_json, attempts)
     VALUES (?, ?, ?, ?, 'running', ?, '{}', 1)
     ON CONFLICT(requirement_point_id) DO UPDATE SET
       status = 'running', source_hash = excluded.source_hash, last_error = NULL,
       attempts = requirement_point_ai_analysis.attempts + 1,
       locked_at = datetime('now','localtime'), updated_at = datetime('now','localtime')`, [input.projectId, input.requirementId, input.pointId, input.code, input.sourceHash]);
}

/** 分析完成：写回内容并返回更新时间。 */
export async function completeRequirementPointAnalysis(
  input: {
    pointId: number;
    sourceHash: string;
    contentJson: string;
    createdByUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<{ updated_at: string } | undefined> {
  await database.run(`UPDATE requirement_point_ai_analysis
     SET status = 'completed', schema_version = 3, source_hash = ?, content_json = ?, last_error = NULL,
         locked_at = NULL, updated_at = datetime('now','localtime'), created_by_user_id = ?
     WHERE requirement_point_id = ?`, [input.sourceHash, input.contentJson, input.createdByUserId, input.pointId]);
  return await database.get(`SELECT updated_at FROM requirement_point_ai_analysis WHERE requirement_point_id = ?`, [input.pointId]) as { updated_at: string } | undefined;
}

/** 分析失败：保留错误并释放锁。 */
export async function failRequirementPointAnalysis(
  pointId: number,
  errorMessage: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE requirement_point_ai_analysis SET status = 'failed', last_error = ?, locked_at = NULL, updated_at = datetime('now','localtime')
     WHERE requirement_point_id = ?`, [errorMessage, pointId]);
}

/** 需求点润色：写入缓存的开始/完成/失败状态。 */
export async function startRequirementPointPolish(
  input: {
    projectId: number;
    requirementId: number;
    pointId: number;
    sourceHash: string;
    promptVersion: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT INTO requirement_point_polish (project_id, requirement_id, requirement_point_id, source_hash, prompt_version, content_json, status, attempts)
     VALUES (?, ?, ?, ?, ?, '{}', 'running', 1)
     ON CONFLICT(requirement_point_id) DO UPDATE SET
       source_hash = excluded.source_hash, prompt_version = excluded.prompt_version, status = 'running',
       last_error = NULL, attempts = requirement_point_polish.attempts + 1, updated_at = datetime('now','localtime')`, [input.projectId, input.requirementId, input.pointId, input.sourceHash, input.promptVersion]);
}

/** 润色完成：写回内容。 */
export async function completeRequirementPointPolish(
  input: {
    pointId: number;
    sourceHash: string;
    promptVersion: number;
    contentJson: string;
    createdByUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE requirement_point_polish
     SET status = 'completed', source_hash = ?, prompt_version = ?, content_json = ?, last_error = NULL,
         updated_at = datetime('now','localtime'), created_by_user_id = ?
     WHERE requirement_point_id = ?`, [input.sourceHash, input.promptVersion, input.contentJson, input.createdByUserId, input.pointId]);
}

/** 润色失败：保留错误。 */
export async function failRequirementPointPolish(
  pointId: number,
  errorMessage: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE requirement_point_polish SET status = 'failed', last_error = ?, updated_at = datetime('now','localtime')
     WHERE requirement_point_id = ?`, [errorMessage, pointId]);
}

/** 测试点评审结论按需求文档 upsert。 */
export async function upsertTestPointReview(
  input: {
    requirementId: number;
    contentJson: string;
    sourceHash: string;
    createdByUserId: number | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT INTO test_point_reviews (requirement_id, content_json, source_hash, created_by_user_id)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(requirement_id) DO UPDATE SET content_json = excluded.content_json, source_hash = excluded.source_hash, created_by_user_id = excluded.created_by_user_id, updated_at = ?`, [input.requirementId, input.contentJson, input.sourceHash, input.createdByUserId, input.updatedAt]);
}

export interface FailedTriageRecordRow {
  execution_id: number;
  actual_result: string | null;
  reason: string | null;
  case_title: string;
  priority: string | null;
  steps: string | null;
  expected: string | null;
}

/** 失败分流读模型：按优先级取本轮失败执行记录。 */
export async function listFailedExecutionRecordsForTriage(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<FailedTriageRecordRow[]> {
  return await database.all(`SELECT rce.id AS execution_id, rce.actual_result, rce.reason, c.title AS case_title, c.priority, c.steps, c.expected
     FROM round_case_execution rce JOIN cases c ON c.id = rce.case_id
     WHERE rce.round_id = ? AND rce.result = 'failed'
     ORDER BY CASE c.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END, rce.id`, [roundId]) as FailedTriageRecordRow[];
}

export interface VersionCaseCandidateRow {
  id: number;
  title: string;
  priority: string;
  type: string | null;
  status: string;
  module_name: string | null;
}

/** 版本用例筛选读模型：只回传当前项目内真实存在且未删除的用例。 */
export async function listCaseSummariesByIds(
  caseIds: readonly number[],
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionCaseCandidateRow[]> {
  if (!caseIds.length) return [];
  const placeholders = caseIds.map(() => '?').join(',');
  return await database.all(`SELECT c.id, c.title, c.priority, c.type, c.status, m1.name AS module_name
     FROM cases c LEFT JOIN modules m1 ON m1.id = c.module_id
     WHERE c.id IN (${placeholders}) AND c.project_id = ? AND c.deleted_at IS NULL ORDER BY c.priority, c.id`, [...caseIds, projectId]) as VersionCaseCandidateRow[];
}

/* ---------- 能力守卫的同步只读模型（既有仓储暂无 *Sync 形态） ---------- */

export async function findDefectProjectId(
  defectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return await database.get(`SELECT id, project_id FROM defects WHERE id = ? AND deleted_at IS NULL`, [defectId]) as { project_id: number } | undefined;
}

export async function findScenarioProjectId(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return await database.get(`SELECT s.id, r.project_id FROM requirement_scenarios s
     JOIN requirements r ON r.id = s.requirement_id
     WHERE s.id = ?`, [scenarioId]) as { project_id: number } | undefined;
}

export async function findPushProjectId(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return await database.get(`SELECT r.project_id FROM gitlab_pushes p
     JOIN gitlab_repositories r ON r.id = p.repository_id
     WHERE p.id = ?`, [pushId]) as { project_id: number } | undefined;
}
