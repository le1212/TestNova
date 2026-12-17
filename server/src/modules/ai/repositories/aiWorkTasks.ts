/** AI 工作任务数据访问：ai_work_tasks / ai_work_messages。只含 SQL 与行映射。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface WorkTaskRow {
  id: number;
  project_id: number;
  owner_user_id: number;
  created_by: string;
  title: string;
  mode: string;
  status: string;
  artifact_summary: string | null;
  artifact_data: string | null;
  memory_summary: string | null;
  context_state: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  [key: string]: unknown;
}

export interface WorkTaskListRow {
  id: number;
  project_id: number;
  title: string;
  mode: string;
  status: string;
  artifact_summary: string | null;
  memory_summary: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface WorkMessageRow {
  role: string;
  content: string;
  tool_calls: string;
  attachments: string;
  created_at: string;
}

export async function findOwnedAiWorkTaskBrief(
  id: number,
  ownerUserId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM ai_work_tasks WHERE id = ? AND owner_user_id = ? AND project_id = ?`,
    [id, ownerUserId, projectId],
  );
}

export async function listAiWorkTaskRows(
  projectId: number,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<WorkTaskListRow[]> {
  return database.all<WorkTaskListRow>(
    `SELECT id, project_id, title, mode, status, artifact_summary, memory_summary, created_at, updated_at, finished_at
     FROM ai_work_tasks WHERE project_id = ? AND owner_user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 100`,
    [projectId, ownerUserId],
  );
}

export async function insertAiWorkTask(
  input: { projectId: number; ownerUserId: number; createdBy: string; title: string; mode: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO ai_work_tasks (project_id, owner_user_id, created_by, title, mode, status) VALUES (?, ?, ?, ?, ?, 'running')`,
    [input.projectId, input.ownerUserId, input.createdBy, input.title, input.mode],
  );
  return Number(result.lastInsertRowid);
}

export async function findAiWorkTaskById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<WorkTaskRow | undefined> {
  return database.get<WorkTaskRow>(`SELECT * FROM ai_work_tasks WHERE id = ?`, [id]);
}

export async function findOwnedAiWorkTask(
  id: number,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<WorkTaskRow | undefined> {
  return database.get<WorkTaskRow>(
    `SELECT * FROM ai_work_tasks WHERE id = ? AND owner_user_id = ?`,
    [id, ownerUserId],
  );
}

export async function listAiWorkMessages(
  taskId: number,
  database: AsyncQueryable = asyncDb,
): Promise<WorkMessageRow[]> {
  return database.all<WorkMessageRow>(
    `SELECT role, content, tool_calls, attachments, created_at FROM ai_work_messages WHERE task_id = ? ORDER BY id`,
    [taskId],
  );
}

export async function deleteAiWorkMessages(
  taskId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM ai_work_messages WHERE task_id = ?`, [taskId]);
}

export async function deleteAiWorkTaskRow(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM ai_work_tasks WHERE id = ?`, [id]);
}

export async function updateAiWorkTaskState(
  input: {
    id: number;
    status: string;
    artifactSummary: string | null;
    artifactData: string | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE ai_work_tasks SET status = ?, artifact_summary = COALESCE(?, artifact_summary), artifact_data = COALESCE(?, artifact_data),
     updated_at = datetime('now','localtime'), finished_at = CASE WHEN ? IN ('completed', 'failed', 'stopped') THEN datetime('now','localtime') ELSE finished_at END
     WHERE id = ?`,
    [input.status, input.artifactSummary, input.artifactData, input.status, input.id],
  );
}

export async function insertAiWorkMessage(
  input: {
    taskId: number;
    role: string;
    content: string;
    toolCalls: string;
    attachments: string;
    createdAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO ai_work_messages (task_id, role, content, tool_calls, attachments, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [input.taskId, input.role, input.content, input.toolCalls, input.attachments, input.createdAt],
  );
}

export async function attachAiImagesToWorkTask(
  taskId: number,
  ownerUserId: number,
  imageIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!imageIds.length) return;
  const placeholders = imageIds.map(() => '?').join(',');
  await database.run(
    `UPDATE ai_attachments SET task_id = ? WHERE owner_user_id = ? AND (task_id IS NULL OR task_id = ?) AND id IN (${placeholders})`,
    [taskId, ownerUserId, taskId, ...imageIds],
  );
}

export async function updateAiWorkTaskMemorySummary(
  taskId: number,
  memorySummary: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE ai_work_tasks SET memory_summary = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
    [memorySummary, taskId],
  );
}

export async function findAiWorkTaskContextState(
  taskId: number,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string | null> {
  if (!taskId || !ownerUserId) return null;
  const row = await database.get<{ context_state?: string | null }>(
    `SELECT context_state FROM ai_work_tasks WHERE id = ? AND owner_user_id = ?`,
    [taskId, ownerUserId],
  );
  return row?.context_state ?? null;
}

export async function updateAiWorkTaskContextState(
  taskId: number,
  ownerUserId: number,
  contextState: string | null,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!taskId || !ownerUserId) return;
  await database.run(
    `UPDATE ai_work_tasks SET context_state = ?, updated_at = datetime('now','localtime') WHERE id = ? AND owner_user_id = ?`,
    [contextState, taskId, ownerUserId],
  );
}

export async function insertForkedAiWorkTask(
  input: {
    source: WorkTaskRow;
    ownerUserId: number;
    createdBy: string;
    title: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO ai_work_tasks
       (project_id, owner_user_id, created_by, title, mode, status, artifact_summary, artifact_data, memory_summary, context_state, finished_at)
     VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, datetime('now','localtime'))`,
    [
      input.source.project_id,
      input.ownerUserId,
      input.createdBy,
      input.title,
      input.source.mode,
      input.source.artifact_summary || null,
      input.source.artifact_data || '{}',
      input.source.memory_summary || null,
      input.source.context_state || null,
    ],
  );
  return Number(result.lastInsertRowid);
}
