/** 自动化场景域数据访问：场景 CRUD/版本/用例软链接/试运行/关联查询。 */
import { http } from '../../../shared/api/client';

export function listAutomationScenarios(projectId: number, params: { format?: string; keyword?: string; status?: string } = {}) {
  return http.get('/automation/scenarios', { params: { project_id: projectId, ...params } });
}

export function getAutomationScenario(scenarioId: number) {
  return http.get(`/automation/scenarios/${scenarioId}`);
}

export function createAutomationScenario(payload: Record<string, unknown>) {
  return http.post('/automation/scenarios', payload);
}

export function updateAutomationScenario(scenarioId: number, payload: Record<string, unknown>) {
  return http.put(`/automation/scenarios/${scenarioId}`, payload);
}

export function listAutomationScenarioRevisions(scenarioId: number) {
  return http.get(`/automation/scenarios/${scenarioId}/revisions`);
}

export function getAutomationScenarioRevision(scenarioId: number, revisionId: number) {
  return http.get(`/automation/scenarios/${scenarioId}/revisions/${revisionId}`);
}

export function listAutomationScenarioCases(scenarioId: number) {
  return http.get(`/automation/scenarios/${scenarioId}/cases`);
}

export function addAutomationScenarioCase(scenarioId: number, caseId: number) {
  return http.post(`/automation/scenarios/${scenarioId}/cases`, { case_id: caseId });
}

export function removeAutomationScenarioCase(scenarioId: number, caseId: number) {
  return http.delete(`/automation/scenarios/${scenarioId}/cases/${caseId}`);
}

export function listCaseAutomationScenarios(caseId: number) {
  return http.get(`/automation/cases/${caseId}/scenarios`);
}

export function listAutomationScenarioRuns(scenarioId: number) {
  return http.get(`/automation/scenarios/${scenarioId}/runs`);
}

export function searchLinkableCases(projectId: number, keyword: string) {
  return http.get('/cases', { params: { project_id: projectId, keyword, page_size: 8 } });
}

export function previewAutomationScenario(scenarioId: number, payload: { source: string; environment?: string }) {
  return http.post(`/automation/scenarios/${scenarioId}/run`, payload);
}
