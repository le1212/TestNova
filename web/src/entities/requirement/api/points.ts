/** 需求点读模型：关联用例、留言与 AI 深度分析/润色。 */
import { http } from '../../../shared/api/client';
import type { LinkedCase } from '../model/types';

export interface LinkCasesResult {
  linked: number;
  relinked: number;
  skipped: number;
  unchanged: number;
  invalid: number;
}

export function listAllRequirementPoints(projectId: number) {
  return http.get('/requirements/points-all', { params: { project_id: projectId } });
}

export function listPointCaseRows(pointId: number) {
  return http.get<LinkedCase[]>(`/requirements/points/${pointId}/cases`, { suppressErrorToast: true });
}

export function linkPointCases(pointId: number, caseIds: number[], relink: boolean) {
  return http.post<LinkCasesResult>(
    `/requirements/points/${pointId}/cases`,
    { case_ids: caseIds, relink },
    { suppressErrorToast: true },
  );
}

export function listPointComments(pointId: number) {
  return http.get(`/requirements/points/${pointId}/comments`);
}

export function createPointComment(pointId: number, content: string) {
  return http.post(`/requirements/points/${pointId}/comments`, { content });
}

export function readPointAiAnalysis(requirementId: number, pointId: number) {
  return http.get(`/requirements/${requirementId}/points/${pointId}/ai-analysis`);
}

export function runPointAiAnalysis(requirementId: number, pointId: number, force: boolean) {
  return http.post<{ cached: boolean; analysis: any }>(
    `/requirements/${requirementId}/points/${pointId}/ai-analysis`,
    { force },
  );
}

export function readPointPolish(requirementId: number, pointId: number) {
  return http.post<{ data: { exists: boolean; polish?: any } }>(
    '/ai/capabilities/requirement-point-polish/read',
    { input: { requirement_id: requirementId, point_id: pointId } },
  );
}

export function runPointPolish(requirementId: number, pointId: number, force: boolean) {
  return http.post<{ data: { cached: boolean; polish: any } }>(
    '/ai/capabilities/requirement-point-polish/run',
    { input: { requirement_id: requirementId, point_id: pointId, force } },
  );
}

export function applyPointPolish(requirementId: number, pointId: number, description: string) {
  return http.post(`/requirements/${requirementId}/points/${pointId}/ai-polish/apply`, { description });
}

/** 需求文档轻量列表（只取选择器需要的字段）。 */
export function listRequirementDocsLite<T = any>(projectId: number) {
  return http.get<T>('/requirements', { params: { project_id: projectId, lite: 1 } });
}
