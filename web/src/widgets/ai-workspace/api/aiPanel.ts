/** AI 工作台页面级数据：需求/版本/维度、测试点提取与替换、失败分析、报告。 */
import { http } from '../../../shared/api/client';

export function listRequirementsLite(projectId: number) {
  return http.get('/requirements', { params: { project_id: projectId, lite: 1 } });
}

export function listProjectDimensions(projectId: number) {
  return http.get(`/projects/${projectId}/dimensions`);
}

export function extractRequirementPoints(payload: Record<string, unknown>) {
  return http.post('/ai/extract-points', payload);
}

export function listVersions(projectId: number) {
  return http.get('/versions', { params: { project_id: projectId } });
}

export function getVersionDetail(versionId: number) {
  return http.get(`/versions/${versionId}`);
}

export function runFailureAnalysis(payload: Record<string, unknown>) {
  return http.post<{ data: any }>('/ai/capabilities/failure-analysis/run', payload);
}

export function replaceTestPoints(payload: Record<string, unknown>) {
  return http.put('/testpoints/replace', payload);
}

export function createReport(payload: Record<string, unknown>) {
  return http.post<{ id: number }>('/reports', payload);
}
