/** 向量索引任务：列表、重试与删除。 */
import { http } from '../../../shared/api/client';

export function listVectorJobs(projectId: number) {
  return http.get('/ai/vector-jobs', { params: { project_id: projectId } });
}

export function retryVectorJob(jobId: number) {
  return http.post(`/ai/vector-jobs/${jobId}/retry`);
}

export function deleteVectorJob(jobId: number) {
  return http.delete(`/ai/vector-jobs/${jobId}`);
}
