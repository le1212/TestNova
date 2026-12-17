/** 需求业务场景：场景 CRUD、AI 提取任务、E2E 批量生成与导入。 */
import { http } from '../../../shared/api/client';
import type {
  CasePrecheck,
  EndpointAssignStats,
  GeneratedCase,
  ModuleAssignStats,
  RequirementScenario,
  RequirementScenarioItem,
  ScenarioE2eBatchTask,
  ScenarioExtractionTask,
} from '../../../entities/requirement';

export interface ScenarioWritePayload {
  name: string;
  kind: string;
  description: string;
  items: Array<{ requirement_point_id: number | null; label: string }>;
}

export function readScenarios(docId: number) {
  return http.get<RequirementScenario[]>(`/requirements/${docId}/scenarios`);
}

export function consumeScenarioBatch(taskId: number) {
  return http.post(`/requirements/scenarios/e2e-batch/${taskId}/consume`);
}

export function readLatestScenarioBatch(requirementId: number) {
  return http.get<{ task: ScenarioE2eBatchTask | null }>('/requirements/scenarios/e2e-batch/latest', {
    params: { requirement_id: requirementId },
  });
}

export function readScenarioBatch(taskId: number) {
  return http.get<{ task: ScenarioE2eBatchTask }>(`/requirements/scenarios/e2e-batch/${taskId}`);
}

export function createScenario(docId: number, payload: Omit<ScenarioWritePayload, 'items'> & { items: [] }) {
  return http.post<{ id: number }>(`/requirements/${docId}/scenarios`, payload);
}

export function updateScenario(scenarioId: number, payload: ScenarioWritePayload) {
  return http.put(`/requirements/scenarios/${scenarioId}`, payload);
}

export function deleteScenario(scenarioId: number) {
  return http.delete(`/requirements/scenarios/${scenarioId}`);
}

export function createScenariosBatch(docId: number, scenarios: ScenarioWritePayload[]) {
  return http.post(`/requirements/${docId}/scenarios/batch`, { scenarios });
}

export function consumeScenarioExtraction(taskId: number) {
  return http.post(`/ai/capabilities/scenario-extraction/jobs/${taskId}/consume`, undefined, { suppressErrorToast: true });
}

export function startScenarioExtraction(projectId: number | undefined, requirementId: number) {
  return http.post<{ data: { task_id: number } }>(
    '/ai/capabilities/scenario-extraction/jobs',
    { input: { project_id: projectId, requirement_id: requirementId } },
    { suppressErrorToast: true },
  );
}

export function cancelScenarioExtraction(taskId: number) {
  return http.post(`/ai/capabilities/scenario-extraction/jobs/${taskId}/cancel`, undefined, { suppressErrorToast: true });
}

export function readLatestScenarioExtraction(requirementId: number) {
  return http.get<{ data: { task: ScenarioExtractionTask | null } }>('/ai/capabilities/scenario-extraction/jobs/latest', {
    params: { requirement_id: requirementId },
    suppressErrorToast: true,
  });
}

export function readScenarioExtraction(taskId: number) {
  return http.get<{ data: ScenarioExtractionTask }>(`/ai/capabilities/scenario-extraction/jobs/${taskId}`, {
    suppressErrorToast: true,
  });
}

export function runScenarioCaseGeneration(projectId: number | undefined, scenarioId: number, mode: 'e2e' | 'point', force: boolean) {
  return http.post<{ data: { cases?: GeneratedCase[]; precheck?: CasePrecheck } }>(
    '/ai/capabilities/scenario-case-generation/run',
    { input: { project_id: projectId, scenario_id: scenarioId, mode, force } },
    { timeout: 600000 },
  );
}

export function startScenarioE2eBatch(docId: number, body: Record<string, unknown>) {
  return http.post<{ task_id: number; total: number }>(`/requirements/${docId}/scenarios/e2e-batch`, body);
}

export function cancelScenarioE2eBatch(taskId: number) {
  return http.post(`/requirements/scenarios/e2e-batch/${taskId}/cancel`);
}

export function importScenarioCases(payload: {
  project_id: number | undefined;
  cases: GeneratedCase[];
  endpoint_ids: number[];
}) {
  return http.post<{ inserted: number; modules?: ModuleAssignStats; endpoints?: EndpointAssignStats }>('/cases/import-ai', payload);
}

export type { RequirementScenarioItem };
