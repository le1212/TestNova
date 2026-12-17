/** 用例编辑器数据访问：元数据、详情、端/模块/场景编排与保存。 */
import { http } from '../../../shared/api/client';
import { addAutomationScenarioCase, listAutomationScenarios, listCaseAutomationScenarios, removeAutomationScenarioCase } from '../../../entities/automation';

export async function fetchEditorMeta(projectId: number) {
  const [modules, requirementPoints, scenarios, tags, dimensions] = await Promise.all([
    http.get(`/projects/${projectId}/modules`),
    http.get('/requirements/points-all', { params: { project_id: projectId } }),
    listAutomationScenarios(projectId),
    http.get('/cases/tags', { params: { project_id: projectId } }),
    http.get(`/projects/${projectId}/dimensions`),
  ]);
  return {
    modules: modules.data,
    requirementPoints: requirementPoints.data,
    scenarios: scenarios.data,
    tags: tags.data,
    dimensions: dimensions.data,
  };
}

export async function fetchCaseForEdit(id: number | string) {
  const { data } = await http.get(`/cases/${id}`);
  return data;
}

export async function fetchCaseScenarios(id: number | string) {
  const { data } = await listCaseAutomationScenarios(Number(id));
  return data;
}

export async function createProjectEndpoint(projectId: number, name: string) {
  const { data } = await http.post(`/projects/${projectId}/endpoints`, { name });
  return data;
}

export async function checkCaseTitle(payload: Record<string, unknown>) {
  const { data } = await http.post('/cases/check-title', payload);
  return data;
}

export async function ensureModulePath(projectId: number, names: string[]) {
  const { data } = await http.post(`/projects/${projectId}/modules/ensure-path`, { names });
  return data;
}

export async function createCase(payload: Record<string, unknown>) {
  const { data } = await http.post('/cases', payload);
  return data;
}

export async function updateCase(id: number, payload: Record<string, unknown>) {
  await http.put(`/cases/${id}`, payload);
}

export async function linkCaseToScenario(scenarioId: number, caseId: number) {
  await addAutomationScenarioCase(scenarioId, caseId);
}

export async function unlinkCaseFromScenario(scenarioId: number, caseId: number) {
  await removeAutomationScenarioCase(scenarioId, caseId);
}
