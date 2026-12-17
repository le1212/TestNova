/** AI 待办数据访问：按项目与所有者读写 ai_todos。只含 SQL 与行映射。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface AiTodoRow {
  id: number;
  content: string;
  status: string;
  sort: number;
}

export async function completeAiTodosByRef(
  projectId: number,
  ownerUserId: number,
  ref: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE ai_todos SET status = 'completed', updated_by = 'user', updated_at = datetime('now','localtime')
     WHERE project_id = ? AND owner_user_id = ? AND ref = ? AND status IN ('pending', 'in_progress')`,
    [projectId, ownerUserId, ref],
  );
  return Number(result.changes);
}

export async function listAiTodoRows(
  projectId: number,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AiTodoRow[]> {
  return database.all<AiTodoRow>(
    `SELECT id, content, status, sort FROM ai_todos WHERE project_id = ? AND owner_user_id = ? ORDER BY sort, id`,
    [projectId, ownerUserId],
  );
}

export async function updateAiTodoStatus(
  id: number,
  ownerUserId: number,
  status: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE ai_todos SET status = ?, updated_at = datetime('now','localtime') WHERE id = ? AND owner_user_id = ?`,
    [status, id, ownerUserId],
  );
  return Number(result.changes);
}

export async function deleteAiTodo(
  id: number,
  ownerUserId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM ai_todos WHERE id = ? AND owner_user_id = ?`, [id, ownerUserId]);
  return Number(result.changes);
}
