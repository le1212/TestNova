/** 项目实体数据访问：项目、概览、成员/角色、维度与端。 */
import { http, LONG_TIMEOUT_MS } from '../../../shared/api/client';

export function listAllProjects() {
  return http.get('/projects', { timeout: LONG_TIMEOUT_MS });
}

export function createProject(values: any) {
  return http.post('/projects', values);
}

export function updateProject(projectId: number, payload: any) {
  return http.put(`/projects/${projectId}`, payload);
}

export function deleteProject(projectId: number) {
  return http.delete(`/projects/${projectId}`);
}

export function patchProjectStatus(projectId: number, status: string) {
  return http.patch(`/projects/${projectId}/status`, { status });
}

export function getProjectOverview(projectId: number, config?: { signal?: AbortSignal }) {
  return http.get(`/projects/${projectId}/overview`, {
    ...config,
    suppressErrorToast: true,
  });
}

export function listProjectMembers(projectId: number) {
  return http.get(`/projects/${projectId}/members`);
}

export function listProjectRoles(projectId: number) {
  return http.get(`/projects/${projectId}/roles`);
}

export function listProjectAssignableUsers(projectId: number) {
  return http.get(`/projects/${projectId}/assignable-users`);
}

export function addProjectMember(projectId: number, payload: any) {
  return http.post(`/projects/${projectId}/members`, payload);
}

export function removeProjectMember(projectId: number, userId: number) {
  return http.delete(`/projects/${projectId}/members/${userId}`);
}

export function listProjectDimensions(projectId: number, options: { includeDisabled?: boolean } = {}) {
  return http.get(`/projects/${projectId}/dimensions`, {
    params: options.includeDisabled ? { include_disabled: 1 } : undefined,
  });
}

export function listProjectModules(projectId: number) {
  return http.get(`/projects/${projectId}/modules`);
}

export function createProjectEndpoint(projectId: number, name: string) {
  return http.post(`/projects/${projectId}/endpoints`, { name });
}

export function deleteProjectEndpoint(projectId: number, endpointId: number) {
  return http.delete(`/projects/${projectId}/endpoints/${endpointId}`);
}
