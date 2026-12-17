/** 用户、角色与项目成员管理。 */
import { http } from '../../../shared/api/client';

export function listUsers() {
  return http.get('/settings/users');
}

export function createUser(payload: Record<string, unknown>) {
  return http.post('/settings/users', payload);
}

export function toggleUserStatus(userId: number, status: string) {
  return http.put(`/settings/users/${userId}/status`, { status });
}

export function deleteUser(userId: number) {
  return http.delete(`/settings/users/${userId}`);
}

export function resetUserPassword(userId: number, payload: Record<string, unknown>) {
  return http.put(`/settings/users/${userId}/password`, payload);
}

export function listRoles() {
  return http.get('/settings/roles');
}

export function createRole(payload: Record<string, unknown>) {
  return http.post('/settings/roles', payload);
}

export function listProjectMembers(projectId: number) {
  return http.get(`/settings/projects/${projectId}/members`);
}

export function listProjectRoles(projectId: number) {
  return http.get(`/projects/${projectId}/roles`);
}

export function listAssignableUsers(projectId: number) {
  return http.get(`/projects/${projectId}/assignable-users`);
}

export function updateProjectMemberRoles(projectId: number, userId: number, roles: unknown[]) {
  return http.put(`/settings/projects/${projectId}/members/${userId}`, { roles });
}

export function removeProjectMember(projectId: number, userId: number) {
  return http.delete(`/settings/projects/${projectId}/members/${userId}`);
}
