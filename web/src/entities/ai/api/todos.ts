/** AI 待办：列表/状态更新/删除/按业务引用完成。 */
import { http } from '../../../shared/api/client';

export function listAiTodos(projectId: number) {
  return http.get('/ai/todos', { params: { project_id: projectId } });
}

export function patchAiTodo(todoId: number, payload: Record<string, unknown>) {
  return http.patch(`/ai/todos/${todoId}`, payload);
}

export function deleteAiTodo(todoId: number) {
  return http.delete(`/ai/todos/${todoId}`);
}

export function completeTodoByRef(projectId: number, ref: string) {
  return http.post('/ai/todos/complete-by-ref', { project_id: projectId, ref });
}
