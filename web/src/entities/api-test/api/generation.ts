/** 接口用例 AI 生成：能力任务提交/轮询/消费与生成模板。 */
import { http } from '../../../shared/api/client';

const CAPABILITY = 'api-case-generation';

export function readApiCaseGenerationJob(jobId: number) {
  return http.get(`/ai/capabilities/${CAPABILITY}/jobs/${jobId}`, { suppressErrorToast: true });
}

export function createApiCaseGenerationJob(payload: Record<string, unknown>) {
  return http.post(`/ai/capabilities/${CAPABILITY}/jobs`, payload);
}

export function consumeApiCaseGenerationJob(jobId: number, payload: Record<string, unknown>) {
  return http.post(`/ai/capabilities/${CAPABILITY}/jobs/${jobId}/consume`, payload);
}

export function cancelApiCaseGenerationJob(jobId: number) {
  return http.post(`/ai/capabilities/${CAPABILITY}/jobs/${jobId}/cancel`);
}

export function readCaseGenerationTemplates() {
  return http.get('/settings/case-generation-template');
}
