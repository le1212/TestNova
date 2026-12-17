/** 接口定义域数据访问：定义 CRUD、用例派生/同步、引用/历史、OpenAPI 导入。 */
import { http } from '../../../shared/api/client';

export function listDefinitions(projectId: number) {
  return http.get('/apitest/definitions', { params: { project_id: projectId } });
}

export function createDefinition(payload: Record<string, unknown>) {
  return http.post('/apitest/definitions', payload);
}

export function updateDefinition(definitionId: number, payload: Record<string, unknown>) {
  return http.put(`/apitest/definitions/${definitionId}`, payload);
}

export function deleteDefinition(definitionId: number) {
  return http.delete(`/apitest/definitions/${definitionId}`);
}

export function listDefinitionCases(definitionId: number) {
  return http.get(`/apitest/definitions/${definitionId}/cases`);
}

export function listDefinitionReferences(definitionId: number) {
  return http.get(`/apitest/definitions/${definitionId}/references`);
}

export function listDefinitionHistory(definitionId: number) {
  return http.get(`/apitest/definitions/${definitionId}/history`);
}

export function spawnDefinitionCase(definitionId: number) {
  return http.post(`/apitest/definitions/${definitionId}/spawn-case`, {});
}

export function syncDefinitionCase(definitionId: number, caseId: number) {
  return http.post(`/apitest/definitions/${definitionId}/sync-case`, { case_id: caseId });
}

export function importOpenApi(payload: Record<string, unknown>) {
  return http.post('/apitest/import/openapi', payload);
}
