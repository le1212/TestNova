/** Mock 场景与规则数据访问（接口定义工作台内嵌使用）。 */
import { http } from '../../../shared/api/client';

export function listMockScenarios(projectId: number) {
  return http.get('/mock/scenarios', { params: { project_id: projectId } });
}

export function listMockScenarioRules(scenarioId: number, definitionId?: number) {
  return http.get(`/mock/scenarios/${scenarioId}/rules`, {
    params: definitionId ? { definition_id: definitionId } : undefined,
  });
}

export function createMockScenario(payload: Record<string, unknown>) {
  return http.post('/mock/scenarios', payload);
}

export function updateMockScenario(scenarioId: number, payload: Record<string, unknown>) {
  return http.put(`/mock/scenarios/${scenarioId}`, payload);
}

export function setMockScenarioEnabled(scenarioId: number, enabled: boolean) {
  return http.put(`/mock/scenarios/${scenarioId}`, { enabled });
}

export function resetMockScenarioToken(scenarioId: number) {
  return http.post(`/mock/scenarios/${scenarioId}/reset-token`);
}

export function deleteMockScenario(scenarioId: number) {
  return http.delete(`/mock/scenarios/${scenarioId}`);
}

export function createMockRule(scenarioId: number, payload: Record<string, unknown>) {
  return http.post(`/mock/scenarios/${scenarioId}/rules`, payload);
}

export function updateMockRule(ruleId: number, payload: Record<string, unknown>) {
  return http.put(`/mock/rules/${ruleId}`, payload);
}

export function setMockRuleEnabled(ruleId: number, enabled: boolean) {
  return http.put(`/mock/rules/${ruleId}`, { enabled });
}

export function deleteMockRule(ruleId: number) {
  return http.delete(`/mock/rules/${ruleId}`);
}
