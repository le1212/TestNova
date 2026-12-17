/**
 * AI 工具专属数据访问：ai_tasks / ai_memory / ai_todos / ai_tool_approvals /
 * requirement_doc_summaries / mcp_capabilities / skill_files / 用例分析读取模型。
 *
 * 过渡说明：AI 工具上下文注入的是同步 Database（见 approvals/docSummary/caseDesign 等调用方），
 * 本文件因此只提供 `*Sync` 形态；通用实体（需求/用例/模块等）查询优先复用各域既有仓储。
 * 函数末参统一为 `database: AsyncQueryable = asyncDb`，便于单测注入内存库。
 */
import { asyncDb, getSetting } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(',');
}

/* ---------- 系统设置 ---------- */

export function findSettingValue(key: string): string | null {
  // 设置读取走内存缓存（MySQL 下无同步连接），不再直查 settings 表。
  return getSetting(key);
}

/* ---------- AI 工具审批 ---------- */

export interface ApprovalRow {
  id: string;
  project_id: number | null;
  task_id: number | null;
  owner_user_id: number | null;
  owner_name: string;
  tool_name: string;
  tool_input: string;
  risk: string;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled';
  reason: string;
  decided_by_user_id: number | null;
  decided_by_name: string;
  created_at: string;
  decided_at: string | null;
}

export async function expireStaleApprovals(database: AsyncQueryable = asyncDb): Promise<number> {
  const result = (await database.run(`UPDATE ai_tool_approvals
     SET status = 'expired', reason = '服务重启，审批已失效', decided_at = datetime('now','localtime')
     WHERE status = 'pending'`, [])) as { changes?: number };
  return Number(result.changes || 0);
}

export async function findApproval(id: string, database: AsyncQueryable = asyncDb): Promise<ApprovalRow | undefined> {
  return (await database.get(`SELECT * FROM ai_tool_approvals WHERE id = ?`, [id])) as ApprovalRow | undefined;
}

export async function insertApproval(
  input: {
    id: string;
    projectId?: number;
    taskId?: number;
    ownerUserId?: number;
    ownerName: string;
    toolName: string;
    toolInput: string;
    risk: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  (await database.run(`INSERT INTO ai_tool_approvals
       (id, project_id, task_id, owner_user_id, owner_name, tool_name, tool_input, risk, status, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '')`, [input.id,
    input.projectId ?? null,
    input.taskId ?? null,
    input.ownerUserId ?? null,
    input.ownerName,
    input.toolName,
    input.toolInput,
    input.risk,]));
}

export async function settleApproval(
  id: string,
  outcome: { status: ApprovalRow['status']; reason: string; decidedByUserId: number | null; decidedByName: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = (await database.run(`UPDATE ai_tool_approvals
     SET status = ?, reason = ?, decided_by_user_id = ?, decided_by_name = ?, decided_at = datetime('now','localtime')
     WHERE id = ? AND status = 'pending'`, [outcome.status, outcome.reason, outcome.decidedByUserId, outcome.decidedByName, id])) as { changes?: number };
  return Number(result.changes || 0);
}

export async function expireApproval(id: string, reason: string, database: AsyncQueryable = asyncDb): Promise<void> {
  (await database.run(`UPDATE ai_tool_approvals SET status = 'expired', reason = ?, decided_at = datetime('now','localtime')
     WHERE id = ? AND status = 'pending'`, [reason, id]));
}

/* ---------- 后台任务（ai_tasks） ---------- */

export interface AiTaskRow {
  [key: string]: unknown;
}

export async function listAiTasks(
  projectId: number | undefined,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AiTaskRow[]> {
  return projectId
    ? (await database.all(`SELECT * FROM ai_tasks WHERE project_id = ? AND owner_user_id = ? ORDER BY id DESC LIMIT 100`, [projectId, ownerUserId])) as AiTaskRow[]
    : (await database.all(`SELECT * FROM ai_tasks WHERE owner_user_id = ? ORDER BY id DESC LIMIT 100`, [ownerUserId])) as AiTaskRow[];
}

export async function findAiTask(
  id: number,
  projectId: number | undefined,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AiTaskRow | undefined> {
  return projectId
    ? (await database.get(`SELECT * FROM ai_tasks WHERE id = ? AND project_id = ? AND owner_user_id = ?`, [id, projectId, ownerUserId])) as AiTaskRow | undefined
    : (await database.get(`SELECT * FROM ai_tasks WHERE id = ? AND owner_user_id = ?`, [id, ownerUserId])) as AiTaskRow | undefined;
}

export async function stopAiTask(
  id: number,
  projectId: number | undefined,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = projectId
    ? (await database.run(`UPDATE ai_tasks SET status = 'stopped', finished_at = datetime('now','localtime')
       WHERE id = ? AND owner_user_id = ? AND status = 'running' AND project_id = ?`, [id, ownerUserId, projectId]))
    : (await database.run(`UPDATE ai_tasks SET status = 'stopped', finished_at = datetime('now','localtime')
       WHERE id = ? AND owner_user_id = ? AND status = 'running'`, [id, ownerUserId]));
  return Number((result as { changes?: number }).changes || 0);
}

export async function insertAiTask(
  input: {
    projectId?: number;
    ownerUserId: number;
    createdBy?: string;
    name: string;
    type: string;
    profile: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = (await database.run(`INSERT INTO ai_tasks (project_id, owner_user_id, created_by, name, type, profile, status)
     VALUES (?, ?, ?, ?, ?, ?, 'running')`, [input.projectId ?? null,
    input.ownerUserId,
    input.createdBy || null,
    input.name,
    input.type,
    input.profile,])) as { lastInsertRowid?: number | bigint };
  return Number(result.lastInsertRowid);
}

export async function updateAiTask(
  id: number,
  patch: { status?: string; output?: string; error?: string | null; metaJson?: string; finishedAt?: boolean },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (patch.status) { fields.push('status = ?'); values.push(patch.status); }
  if (patch.output !== undefined) { fields.push('output = ?'); values.push(patch.output); }
  if (patch.error !== undefined) { fields.push('error = ?'); values.push(patch.error); }
  if (patch.metaJson !== undefined) { fields.push('meta_json = ?'); values.push(patch.metaJson); }
  if (patch.finishedAt) fields.push(`finished_at = datetime('now','localtime')`);
  if (!fields.length) return;
  values.push(id);
  (await database.run(`UPDATE ai_tasks SET ${fields.join(', ')} WHERE id = ?`, [...values] as any));
}

export async function countRunningAgentTasks(ownerUserId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = (await database.get(`SELECT COUNT(*) AS n FROM ai_tasks WHERE owner_user_id = ? AND type = 'agent' AND status = 'running'`, [ownerUserId])) as { n?: number } | undefined;
  return Number(row?.n || 0);
}

/* ---------- 项目记忆（ai_memory） ---------- */

export async function countAiMemory(projectId: number, ownerUserId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = (await database.get(`SELECT COUNT(*) AS n FROM ai_memory WHERE project_id = ? AND owner_user_id = ?`, [projectId, ownerUserId])) as { n?: number } | undefined;
  return Number(row?.n || 0);
}

export async function deleteOldestAiMemory(projectId: number, ownerUserId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  (await database.run(`DELETE FROM ai_memory WHERE project_id = ? AND owner_user_id = ?
       AND id = (SELECT MIN(id) FROM ai_memory WHERE project_id = ? AND owner_user_id = ?)`, [projectId, ownerUserId, projectId, ownerUserId]));
}

export async function insertAiMemory(
  projectId: number,
  ownerUserId: number,
  content: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  (await database.run(`INSERT INTO ai_memory (project_id, owner_user_id, content) VALUES (?, ?, ?)`, [projectId, ownerUserId, content]));
}

export async function listAiMemories(
  projectId: number,
  ownerUserId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ content: string; created_at: string }>> {
  return (await database.all(`SELECT content, created_at FROM ai_memory WHERE project_id = ? AND owner_user_id = ? ORDER BY id DESC LIMIT ?`, [projectId, ownerUserId, limit])) as Array<{ content: string; created_at: string }>;
}

/* ---------- 任务清单（ai_todos） ---------- */

export async function findOpenAiTodoByContent(
  projectId: number,
  ownerUserId: number,
  content: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return (await database.get(`SELECT id FROM ai_todos WHERE project_id = ? AND owner_user_id = ? AND content = ? AND status <> 'completed' LIMIT 1`, [projectId, ownerUserId, content])) as { id: number } | undefined;
}

export async function nextAiTodoSort(projectId: number, ownerUserId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = (await database.get(`SELECT COALESCE(MAX(sort) + 1, 0) AS s FROM ai_todos WHERE project_id = ? AND owner_user_id = ?`, [projectId, ownerUserId])) as { s?: number } | undefined;
  return Number(row?.s ?? 0);
}

export async function insertAiTodo(
  input: {
    projectId: number;
    ownerUserId: number;
    content: string;
    status: string;
    kind: string;
    ref: string | null;
    sort: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  (await database.run(`INSERT INTO ai_todos (project_id, owner_user_id, content, status, kind, ref, sort, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ai')`, [input.projectId, input.ownerUserId, input.content, input.status, input.kind, input.ref, input.sort]));
}

export async function updateAiTodoStatusByAi(
  id: number,
  projectId: number,
  ownerUserId: number,
  status: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = (await database.run(`UPDATE ai_todos SET status = ?, updated_by = 'ai', updated_at = datetime('now','localtime')
     WHERE id = ? AND project_id = ? AND owner_user_id = ?`, [status, id, projectId, ownerUserId])) as { changes?: number };
  return Number(result.changes || 0);
}

export async function deleteAiTodoByAi(
  id: number,
  projectId: number,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = (await database.run(`DELETE FROM ai_todos WHERE id = ? AND project_id = ? AND owner_user_id = ?`, [id, projectId, ownerUserId])) as { changes?: number };
  return Number(result.changes || 0);
}

export async function listAiTodoRows(
  projectId: number,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; content: string; status: string; kind: string; ref: string | null }>> {
  return (await database.all(`SELECT id, content, status, kind, ref FROM ai_todos WHERE project_id = ? AND owner_user_id = ? ORDER BY sort, id`, [projectId, ownerUserId])) as Array<{ id: number; content: string; status: string; kind: string; ref: string | null }>;
}

/* ---------- 文档理解摘要（requirement_doc_summaries） ---------- */

export interface DocSummaryRow {
  requirement_id: number;
  content_json: string;
  schema_version: number;
  source_hash: string;
  status: string;
  model: string;
  tokens: number;
  updated_at: string;
}




/* ---------- MCP 能力缓存（mcp_capabilities） ---------- */

export async function findMcpCapabilityCache(
  mcpId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ prompts_json?: string; resources_json?: string } | undefined> {
  return (await database.get(`SELECT prompts_json, resources_json FROM mcp_capabilities WHERE mcp_id = ?`, [mcpId])) as { prompts_json?: string; resources_json?: string } | undefined;
}

export async function upsertMcpCapabilityConnected(
  input: {
    mcpId: number;
    toolsJson: string;
    promptsJson: string;
    resourcesJson: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  (await database.run(`INSERT INTO mcp_capabilities (mcp_id, tools_json, prompts_json, resources_json, status, error, refreshed_at)
     VALUES (?, ?, ?, ?, 'connected', NULL, datetime('now','localtime'))
     ON CONFLICT(mcp_id) DO UPDATE SET tools_json = excluded.tools_json, prompts_json = excluded.prompts_json,
       resources_json = excluded.resources_json, status = excluded.status, error = NULL, refreshed_at = excluded.refreshed_at`, [input.mcpId, input.toolsJson, input.promptsJson, input.resourcesJson]));
}

export async function upsertMcpCapabilityError(
  mcpId: number,
  message: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  (await database.run(`INSERT INTO mcp_capabilities (mcp_id, status, error, refreshed_at) VALUES (?, 'error', ?, datetime('now','localtime'))
     ON CONFLICT(mcp_id) DO UPDATE SET status = excluded.status, error = excluded.error, refreshed_at = excluded.refreshed_at`, [mcpId, message]));
}

/* ---------- Skill 文件读取 ---------- */

export async function listEnabledSkillRows(projectId: number | undefined, database: AsyncQueryable = asyncDb): Promise<Array<Record<string, any>>> {
  return (await database.all(`SELECT * FROM skills WHERE enabled = 1 AND (scope = 'global' OR project_id = ?) ORDER BY id ASC`, [projectId ?? 0])) as Array<Record<string, any>>;
}

export async function listSkillFileContents(
  skillId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ path: string; content: string }>> {
  return (await database.all(`SELECT path, content FROM skill_files WHERE skill_id = ? AND content_type NOT LIKE '%base64%' ORDER BY path`, [skillId])) as Array<{ path: string; content: string }>;
}

export async function findEnabledSkillFile(
  projectId: number | undefined,
  skillId: number,
  path: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ path: string; content: string; content_type: string } | undefined> {
  return (await database.get(`SELECT sf.path, sf.content, sf.content_type FROM skill_files sf JOIN skills s ON s.id = sf.skill_id
     WHERE sf.skill_id = ? AND sf.path = ? AND s.enabled = 1 AND (s.scope = 'global' OR s.project_id = ?)`, [skillId, path, projectId ?? 0])) as { path: string; content: string; content_type: string } | undefined;
}

/* ---------- 用例分析读取模型 ---------- */

export interface CaseInsightSourceRow {
  [key: string]: unknown;
}

export async function findCaseInsightSource(caseId: number, database: AsyncQueryable = asyncDb): Promise<CaseInsightSourceRow | undefined> {
  return (await database.get(`SELECT c.*, m1.name AS module_name,
      COALESCE(m3.name, m2.name, m1.name) AS module1_name,
      CASE WHEN m3.name IS NOT NULL THEN m2.name
           WHEN m2.name IS NOT NULL THEN m1.name
           ELSE NULL END AS module2_name,
      CASE WHEN m3.name IS NOT NULL THEN m1.name ELSE NULL END AS module3_name,
      rp.title AS requirement_point_title, rp.description AS requirement_point_description,
      rp.priority AS requirement_point_priority, rp.status AS requirement_point_status,
      r.name AS requirement_name, r.version AS requirement_version, r.description AS requirement_description,
      r.raw_content AS requirement_raw_content, r.updated_at AS requirement_updated_at
     FROM cases c
     LEFT JOIN modules m1 ON m1.id = c.module_id
     LEFT JOIN modules m2 ON m2.id = m1.parent_id
     LEFT JOIN modules m3 ON m3.id = m2.parent_id
     LEFT JOIN requirement_points rp ON rp.id = c.requirement_point_id
     LEFT JOIN requirements r ON r.id = rp.requirement_id
     WHERE c.id = ? AND c.deleted_at IS NULL`, [caseId])) as CaseInsightSourceRow | undefined;
}

/** 批量读取需求点深度分析（仅 completed 且 schema_version >= 3）。 */
export async function listPointAnalysisContents(
  pointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ requirement_point_id: number; content_json: string }>> {
  if (!pointIds.length) return [];
  return (await database.all(`SELECT requirement_point_id, content_json FROM requirement_point_ai_analysis
     WHERE requirement_point_id IN (${placeholders(pointIds.length)}) AND status = 'completed' AND schema_version >= 3`, [...pointIds])) as Array<{ requirement_point_id: number; content_json: string }>;
}

/** 测试点生成：需求点的权威端（点级优先、文档端兜底）与项目归属。 */
export async function listPointEndpointRows(
  projectId: number,
  pointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; endpoint_id: number | null; endpoint_name: string | null }>> {
  if (!pointIds.length) return [];
  return (await database.all(`SELECT p.id, COALESCE(p.endpoint_id, r.endpoint_id) AS endpoint_id, e.name AS endpoint_name
     FROM requirement_points p
     JOIN requirements r ON r.id = p.requirement_id
     LEFT JOIN project_endpoints e ON e.id = COALESCE(p.endpoint_id, r.endpoint_id)
     WHERE r.project_id = ? AND p.id IN (${placeholders(pointIds.length)})`, [projectId, ...pointIds])) as Array<{ id: number; endpoint_id: number | null; endpoint_name: string | null }>;
}

/** 测试点生成：需求点原文（仅当前项目内）。 */
export async function listRequirementPointBriefs(
  projectId: number,
  pointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; title: string; description: string | null }>> {
  if (!pointIds.length) return [];
  return (await database.all(`SELECT p.id, p.title, p.description FROM requirement_points p
     JOIN requirements r ON r.id = p.requirement_id
     WHERE r.project_id = ? AND p.id IN (${placeholders(pointIds.length)})`, [projectId, ...pointIds])) as Array<{ id: number; title: string; description: string | null }>;
}

/** 失败分析：轮次内失败执行记录（含执行快照）。 */
export async function listFailedExecutionRecords(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, any>>> {
  return (await database.all(`SELECT er.*, c.title AS case_title FROM exec_records er
     LEFT JOIN cases c ON c.id = er.case_id
     WHERE er.round_id = ? AND er.result = 'failed'`, [roundId])) as Array<Record<string, any>>;
}

/** 异步版：文档理解摘要（能力层/MySQL）。 */
export async function findDocSummary(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DocSummaryRow | undefined> {
  return database.get<DocSummaryRow>(
    `SELECT * FROM requirement_doc_summaries WHERE requirement_id = ?`,
    [requirementId],
  );
}

export async function upsertDocSummaryCompleted(
  input: {
    requirementId: number;
    contentJson: string;
    schemaVersion: number;
    sourceHash: string;
    model: string;
    tokens: number;
    userId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO requirement_doc_summaries (requirement_id, content_json, schema_version, source_hash, status, model, tokens, last_error, created_by_user_id, updated_at)
     VALUES (?, ?, ?, ?, 'completed', ?, ?, NULL, ?, datetime('now','localtime'))
     ON CONFLICT(requirement_id) DO UPDATE SET
       content_json = excluded.content_json, schema_version = excluded.schema_version,
       source_hash = excluded.source_hash, status = 'completed', model = excluded.model,
       tokens = excluded.tokens, last_error = NULL, created_by_user_id = excluded.created_by_user_id,
       updated_at = datetime('now','localtime')`,
    [input.requirementId, input.contentJson, input.schemaVersion, input.sourceHash, input.model, input.tokens, input.userId],
  );
}

export async function markDocSummaryFailed(
  input: { requirementId: number; schemaVersion: number; message: string; userId: number | null },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO requirement_doc_summaries (requirement_id, content_json, schema_version, source_hash, status, last_error, created_by_user_id, updated_at)
     VALUES (?, '{}', ?, '', 'failed', ?, ?, datetime('now','localtime'))
     ON CONFLICT(requirement_id) DO UPDATE SET status = 'failed', last_error = excluded.last_error, updated_at = datetime('now','localtime')`,
    [input.requirementId, input.schemaVersion, input.message.slice(0, 300), input.userId],
  );
}
