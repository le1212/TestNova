/** 研发协作数据访问：迭代、任务、发布门禁与需求点检索。 */
import { http } from '../../../shared/api/client';

type RowId = number | string;

export function listIterations(projectId: number) {
  return http.get('/collaboration/iterations', { params: { project_id: projectId } });
}

export function listTasks(projectId: number) {
  return http.get('/collaboration/tasks', { params: { project_id: projectId } });
}

export function listReleases(projectId: number) {
  return http.get('/collaboration/releases', { params: { project_id: projectId } });
}

export function listCollaborationMembers(projectId: number) {
  return http.get('/collaboration/members', { params: { project_id: projectId } });
}

export function getRequirementTree(projectId: number) {
  return http.get('/collaboration/requirement-tree', { params: { project_id: projectId } });
}

export function listRequirementPoints(params: Record<string, string | number | undefined>) {
  return http.get('/collaboration/requirement-points', { params });
}

export function createIteration(payload: any) {
  return http.post('/collaboration/iterations', payload);
}

export function updateIteration(iterationId: RowId, payload: any) {
  return http.put(`/collaboration/iterations/${iterationId}`, payload);
}

export function deleteIteration(iterationId: RowId) {
  return http.delete(`/collaboration/iterations/${iterationId}`);
}

export function createTask(payload: any) {
  return http.post('/collaboration/tasks', payload);
}

export function updateTask(taskId: RowId, payload: any) {
  return http.put(`/collaboration/tasks/${taskId}`, payload);
}

export function deleteTask(taskId: RowId) {
  return http.delete(`/collaboration/tasks/${taskId}`);
}

export function createRelease(payload: any) {
  return http.post('/collaboration/releases', payload);
}

export function getReleaseGate(releaseId: RowId) {
  return http.get(`/collaboration/releases/${releaseId}/gate`);
}

export function approveRelease(releaseId: RowId) {
  return http.post(`/collaboration/releases/${releaseId}/approve`);
}
