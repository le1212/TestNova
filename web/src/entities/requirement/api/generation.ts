/** 用例生成任务（需求点/测试点两条入口共用）：创建、轮询、补生成、导入与模板/模块读取。 */
import { http } from '../../../shared/api/client';
import type { CaseGenerationTaskView, CasePrecheck, GeneratedCase } from '../model/types';
import type { EndpointAssignStats, ModuleAssignStats } from './caseImport';

export interface GenerationTaskStartResult {
  task_id?: number;
  precheck?: CasePrecheck;
  fallback_point_count?: number;
  requirement_count?: number;
}

export function readGenerationTask(taskId: number, silent = false) {
  return http.get<CaseGenerationTaskView>(`/ai/case-generation-tasks/${taskId}`, {
    params: { include_coverage: '1' },
    ...(silent ? { suppressErrorToast: true } : {}),
  });
}

export function readGenerationTaskWithPoints(taskId: number) {
  return http.get<CaseGenerationTaskView>(`/ai/case-generation-tasks/${taskId}`, { params: { include_points: 1 } });
}

export function startRequirementCaseGeneration(payload: {
  project_id: number;
  point_ids: number[];
  count?: number;
  style?: string;
  template_id?: number;
  force: boolean;
  client_request_id: string;
}) {
  return http.post<GenerationTaskStartResult>('/ai/case-generation-tasks/from-requirement-points', payload, {
    timeout: 30000,
    suppressErrorToast: true,
  });
}

export function startPointCaseGeneration(payload: {
  project_id: number | undefined;
  points: Array<Record<string, unknown>>;
  force: boolean;
  origin: string;
  requirement_id?: number;
  client_request_id?: string;
  count?: number;
  style?: string;
  template_id?: number;
}) {
  return http.post<GenerationTaskStartResult>('/ai/case-generation-tasks', payload, {
    timeout: 30000,
    suppressErrorToast: true,
  });
}

export function cancelGenerationTask(taskId: number) {
  return http.post(`/ai/case-generation-tasks/${taskId}/cancel`, undefined, { suppressErrorToast: true });
}

export function consumeGenerationTask(taskId: number, silent = false) {
  return http.post(`/ai/case-generation-tasks/${taskId}/consume`, undefined, silent ? { suppressErrorToast: true } : undefined);
}

export function retryUncoveredGeneration(taskId: number, payload: {
  client_request_id: string;
  test_point_indexes?: number[];
}) {
  return http.post<{ task_id?: number }>(`/ai/case-generation-tasks/${taskId}/retry-uncovered`, payload);
}

export function readLatestGenerationTask(
  projectId: number,
  requirementId = 0,
  origin = 'requirements_batch',
) {
  return http.get<{ task: CaseGenerationTaskView | null }>('/ai/case-generation-tasks/latest', {
    params: {
      project_id: projectId,
      requirement_id: requirementId,
      origin,
      include_coverage: '1',
    },
    suppressErrorToast: true,
  });
}

export function importGeneratedCases(payload: {
  project_id: number | undefined;
  cases: GeneratedCase[];
  endpoint_ids?: number[];
  module_id?: number | null;
  generation_task_id?: number | null;
}) {
  return http.post<{
    inserted: number;
    generation_linked?: number;
    test_points_linked?: number;
    modules?: ModuleAssignStats;
    endpoints?: EndpointAssignStats;
  }>('/cases/import-ai', payload);
}

export function readProjectModules(projectId: number) {
  return http.get(`/projects/${projectId}/modules`);
}

export function readCaseGenerationTemplates() {
  return http.get('/settings/case-generation-template');
}
