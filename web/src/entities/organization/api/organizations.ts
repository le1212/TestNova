/** 组织实体数据访问：组织、角色、成员与项目归属。 */
import { http } from '../../../shared/api/client';

export function listOrganizations() {
  return http.get('/organizations');
}

export function getOrganization(orgId: number) {
  return http.get(`/organizations/${orgId}`);
}

export function listOrganizationRoles(orgId: number) {
  return http.get(`/organizations/${orgId}/roles`);
}

export function listOrganizationMembers(orgId: number) {
  return http.get(`/organizations/${orgId}/members`);
}

export function listOrganizationAssignableUsers(orgId: number) {
  return http.get(`/organizations/${orgId}/assignable-users`);
}

export function createOrganization(values: any) {
  return http.post('/organizations', values);
}

export function updateOrganization(orgId: number, values: any) {
  return http.put(`/organizations/${orgId}`, values);
}

export function deleteOrganization(orgId: number) {
  return http.delete(`/organizations/${orgId}`);
}

export function updateOrganizationMember(orgId: number, userId: number, roleCodes: string[]) {
  return http.put(`/organizations/${orgId}/members/${userId}`, { role_codes: roleCodes });
}

export function addOrganizationMembers(orgId: number, payload: { user_ids: number[]; role_code: string }) {
  return http.post(`/organizations/${orgId}/members/batch`, payload);
}

export function removeOrganizationMember(orgId: number, userId: number) {
  return http.delete(`/organizations/${orgId}/members/${userId}`);
}

export function assignProjectToOrganization(orgId: number, projectId: number) {
  return http.put(`/organizations/${orgId}/projects/${projectId}`);
}
