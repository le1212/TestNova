/** 需求点工作台数据访问：测试点读写/评审、原型绑定。 */
import { http } from '../../../shared/api/client';

export function readTestPoints(projectId: number | undefined, requirementId: number) {
  return http.get('/testpoints', { params: { project_id: projectId, requirement_id: requirementId } });
}

export function readTestPointReview(requirementId: number) {
  return http.get('/testpoints/review', { params: { requirement_id: requirementId } });
}

export function replaceTestPoints(payload: Record<string, unknown>) {
  return http.put('/testpoints/replace', payload);
}

export function updateTestPoint(pointId: number, payload: { requirement_point_id: number | null }) {
  return http.put(`/testpoints/${pointId}`, payload);
}

export function deleteTestPoint(pointId: number) {
  return http.delete(`/testpoints/${pointId}`);
}

export function runTestPointReview(payload: Record<string, unknown>) {
  return http.post('/ai/capabilities/test-point-review/run', payload, { timeout: 600000 });
}

export function readWorkbenchPrototypeLinks(requirementId: number) {
  return http.get('/prototypes/links', { params: { requirement_id: requirementId } });
}
