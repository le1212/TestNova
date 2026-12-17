/** 性能测试域数据访问：场景、运行记录与 k6 环境状态。 */
import { http } from '../../../shared/api/client';

export function listPerformanceScenarios(projectId: number, keyword = '', signal?: AbortSignal) {
  return http.get('/performance/scenarios', {
    params: { project_id: projectId, keyword: keyword.trim() || undefined },
    signal,
    suppressErrorToast: true,
  });
}

/** 运行记录列表：显式请求最近 50 条窗口（与服务端默认一致）；KPI/场景 lastRun 不读此窗口，走 stats 与 latest_runs 全量聚合。 */
export function listPerformanceRuns(projectId: number, signal?: AbortSignal) {
  return http.get('/performance/runs', { params: { project_id: projectId, limit: 50 }, signal, suppressErrorToast: true });
}

export function getK6Status() {
  return http.get('/performance/k6-status');
}

export function getPerformanceRun(runId: number, signal?: AbortSignal) {
  return http.get(`/performance/runs/${runId}`, { signal, suppressErrorToast: true });
}

export function createPerformanceScenario(payload: any) {
  return http.post('/performance/scenarios', payload, { suppressErrorToast: true });
}

export function updatePerformanceScenario(scenarioId: number, payload: any) {
  return http.put(`/performance/scenarios/${scenarioId}`, payload, { suppressErrorToast: true });
}

export function deletePerformanceScenario(scenarioId: number) {
  return http.delete(`/performance/scenarios/${scenarioId}`, { suppressErrorToast: true });
}

export function startPerformanceRun(scenarioId: number) {
  return http.post('/performance/runs', { scenario_id: scenarioId }, { suppressErrorToast: true });
}

export function cancelPerformanceRun(runId: number) {
  return http.post(`/performance/runs/${runId}/cancel`, undefined, { suppressErrorToast: true });
}
