/** 版本实体数据访问：列表/详情、成员与用例范围、风险与复制对比。 */
import { http } from '../../../shared/api/client';

type VersionId = number | string;

export function listVersions(projectId: number) {
  return http.get('/versions', { params: { project_id: projectId } });
}

export function getVersionDetail(versionId: VersionId) {
  return http.get(`/versions/${versionId}`);
}

export function createVersion(payload: any) {
  return http.post('/versions', payload);
}

export function updateVersion(versionId: VersionId, payload: any) {
  return http.put(`/versions/${versionId}`, payload);
}

export function deleteVersion(versionId: VersionId) {
  return http.delete(`/versions/${versionId}`);
}

export function patchVersionStatus(versionId: VersionId, status: string) {
  return http.patch(`/versions/${versionId}/status`, { status });
}

export function getVersionFailedCases(versionId: VersionId) {
  return http.get(`/versions/${versionId}/failed-cases`);
}

export function listVersionMembers(versionId: VersionId) {
  return http.get(`/versions/${versionId}/members`);
}

export function setVersionMembers(versionId: VersionId, userIds: number[]) {
  return http.put(`/versions/${versionId}/members`, { user_ids: userIds });
}

export function setVersionAssignments(
  versionId: VersionId,
  assignments: Array<{ case_id: number; user_id: number }>,
) {
  return http.put(`/versions/${versionId}/assignments`, { assignments });
}

export function removeVersionCases(versionId: VersionId, caseIds: number[]) {
  return http.delete(`/versions/${versionId}/cases`, { data: { case_ids: caseIds } });
}

export function copyVersion(versionId: VersionId, fromVersionId: number) {
  return http.post(`/versions/${versionId}/copy`, { from_version_id: fromVersionId });
}

export function getVersionDiff(versionId: VersionId, fromVersionId: number) {
  return http.get(`/versions/${versionId}/diff`, { params: { from_version_id: fromVersionId } });
}

export function listVersionRisks(versionId: VersionId) {
  return http.get(`/versions/${versionId}/risks`);
}

export function createVersionRisk(versionId: VersionId, payload: any) {
  return http.post(`/versions/${versionId}/risks`, payload);
}

export function updateVersionRisk(versionId: VersionId, riskId: number, payload: any) {
  return http.patch(`/versions/${versionId}/risks/${riskId}`, payload);
}

export function deleteVersionRisk(versionId: VersionId, riskId: number) {
  return http.delete(`/versions/${versionId}/risks/${riskId}`);
}
