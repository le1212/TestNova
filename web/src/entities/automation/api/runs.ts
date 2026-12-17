/** 自动化运行中心数据访问：发起、列表/详情、取消与重跑失败项。 */
import { http } from '../../../shared/api/client';

export function startAutomationRuns(payload: Record<string, unknown>) {
  return http.post('/automation/runs', payload);
}

export function listAutomationRuns(projectId: number) {
  return http.get('/automation/runs', { params: { project_id: projectId } });
}

export function getAutomationRun(runId: number) {
  return http.get(`/automation/runs/${runId}`);
}

export function listAutomationRunItems(runId: number) {
  return http.get(`/automation/runs/${runId}/items`);
}

export function cancelAutomationRun(runId: number) {
  return http.post(`/automation/runs/${runId}/cancel`);
}

export function retryFailedAutomationRun(runId: number) {
  return http.post(`/automation/runs/${runId}/retry-failed`);
}
