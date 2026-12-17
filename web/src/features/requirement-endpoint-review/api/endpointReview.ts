/** 需求文档端归属治理：评审/冲突读取、原型混装检查与修复、端归属写入。 */
import { http } from '../../../shared/api/client';

export function readEndpointReview(projectId: number) {
  return http.get('/requirements/endpoint-review', { params: { project_id: projectId } });
}

export function readEndpointConflicts(projectId: number) {
  return http.get('/requirements/endpoint-conflicts', { params: { project_id: projectId } });
}

export function readProjectDimensions(projectId: number) {
  return http.get(`/projects/${projectId}/dimensions`);
}

export function readPrototypeIntegrity(projectId: number) {
  return http.get('/requirements/prototype-integrity', { params: { project_id: projectId } });
}

export function previewPrototypeRepair(requirementId: number, keepPrototypeId: number) {
  return http.post(`/requirements/${requirementId}/prototype-repair/preview`, { keep_prototype_id: keepPrototypeId });
}

export function applyPrototypeRepair(requirementId: number, keepPrototypeId: number) {
  return http.post(`/requirements/${requirementId}/prototype-repair`, { keep_prototype_id: keepPrototypeId, confirm: true });
}

export function updateRequirementEndpoint(docId: number, endpointId: number) {
  return http.put(`/requirements/${docId}`, { endpoint_id: endpointId });
}
