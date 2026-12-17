/** 需求点后台提取任务：需求点提取与原型画板提取共用任务接口。 */
import { http } from '../../../shared/api/client';

export function readExtractionTask<T = any>(taskId: number, options: { suppressErrorToast?: boolean } = {}) {
  return http.get<T>(`/ai/extract-requirement-points/tasks/${taskId}`, options);
}

export function readLatestExtractionTask(requirementId: number) {
  return http.get('/ai/extract-requirement-points/tasks/latest', { params: { requirement_id: requirementId } });
}

export function startPointExtraction(payload: {
  project_id: number | undefined;
  requirement_id: number;
  point_ids: number[];
}) {
  return http.post<{ task_id: number; scope_point_count: number }>('/ai/extract-requirement-points/async', payload, {
    timeout: 30000,
  });
}

export function startProtoExtraction(payload: { requirement_id: number; groups: unknown[] }) {
  return http.post<{ task_id: number; group_count: number }>('/prototypes/extract-points/async', payload, {
    timeout: 30000,
  });
}

export function cancelExtractionTask(taskId: number) {
  return http.post(`/ai/extract-requirement-points/tasks/${taskId}/cancel`);
}

export function consumeExtractionTask(taskId: number) {
  return http.post(`/ai/extract-requirement-points/tasks/${taskId}/consume`);
}
