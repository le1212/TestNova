/** AI 待办用例编排：完成、列表、状态更新与删除。 */
import {
  completeAiTodosByRef,
  deleteAiTodo,
  listAiTodoRows,
  updateAiTodoStatus,
} from '../repositories/aiTodos.js';

export function completeAiTodos(projectId: number, ownerUserId: number, ref: string): Promise<number> {
  return completeAiTodosByRef(projectId, ownerUserId, ref);
}

export function listAiTodos(projectId: number, ownerUserId: number) {
  return listAiTodoRows(projectId, ownerUserId);
}

export async function setAiTodoStatus(id: number, ownerUserId: number, status: string): Promise<boolean> {
  const changes = await updateAiTodoStatus(id, ownerUserId, status);
  return changes > 0;
}

export async function removeAiTodo(id: number, ownerUserId: number): Promise<boolean> {
  const changes = await deleteAiTodo(id, ownerUserId);
  return changes > 0;
}
