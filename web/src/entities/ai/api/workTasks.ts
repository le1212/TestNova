/** AI 工作会话数据访问（工作台/悬浮抽屉/解析会话共用）。 */
import { http } from '../../../shared/api/client';

export function listWorkTasks(projectId: number) {
  return http.get('/ai/work-tasks', { params: { project_id: projectId } });
}

export function getWorkTask(taskId: number) {
  return http.get(`/ai/work-tasks/${taskId}`);
}

export function createWorkTask(payload: Record<string, unknown>) {
  return http.post('/ai/work-tasks', payload);
}

export function updateWorkTask(taskId: number, payload: Record<string, unknown>) {
  return http.put(`/ai/work-tasks/${taskId}`, payload);
}

export function deleteWorkTask(taskId: number) {
  return http.delete(`/ai/work-tasks/${taskId}`);
}

export function forkWorkTask(taskId: number) {
  return http.post(`/ai/work-tasks/${taskId}/fork`);
}
