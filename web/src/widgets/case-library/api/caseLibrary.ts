/** 用例库 widget 数据访问：列表/筛选元数据/模块/视图/回收站/查重/批量与评审。 */
import { download, http } from '../../../shared/api/client';
import { listProjectDimensions, listProjectModules } from '../../../entities/project';
import { listVersions } from '../../../entities/version';
import { listCollaborationMembers } from '../../../entities/collaboration';

export async function fetchCaseList(params: Record<string, unknown>) {
  const { data } = await http.get('/cases', { params });
  return data;
}

/** 转发实体公共 API：模块树只保留一处请求定义。 */
export async function fetchCaseModules(projectId: number) {
  return (await listProjectModules(projectId)).data;
}

export async function fetchCaseTags(projectId: number) {
  const { data } = await http.get('/cases/tags', { params: { project_id: projectId } });
  return data;
}

export async function fetchCaseAuthors(projectId: number) {
  const { data } = await http.get('/cases/authors', { params: { project_id: projectId } });
  return data;
}

export async function fetchCaseFilterViews(projectId: number) {
  const { data } = await http.get('/cases/filter-views', { params: { project_id: projectId } });
  return data;
}

/** 转发实体公共 API：适用端列表只保留一处请求定义。 */
export async function fetchProjectDimensions(projectId: number) {
  return (await listProjectDimensions(projectId)).data;
}

export async function fetchScenarioOverview(projectId: number) {
  const { data } = await http.get('/requirements/scenarios-overview', { params: { project_id: projectId } });
  return data;
}

export async function createCaseModule(projectId: number, payload: Record<string, unknown>) {
  const { data } = await http.post(`/projects/${projectId}/modules`, payload);
  return data;
}

export async function renameCaseModule(id: number, payload: Record<string, unknown>) {
  const { data } = await http.put(`/projects/modules/${id}`, payload);
  return data;
}

export async function deleteCaseModule(id: number) {
  const { data } = await http.delete(`/projects/modules/${id}`);
  return data;
}

export async function createCaseFilterView(payload: Record<string, unknown>) {
  const { data } = await http.post('/cases/filter-views', payload);
  return data;
}

export async function updateCaseFilterView(id: number, payload: Record<string, unknown>) {
  const { data } = await http.put(`/cases/filter-views/${id}`, payload);
  return data;
}

export async function deleteCaseFilterView(id: number) {
  const { data } = await http.delete(`/cases/filter-views/${id}`);
  return data;
}

export async function fetchDeletedCases(projectId: number) {
  const { data } = await http.get('/cases/deleted', { params: { project_id: projectId } });
  return data;
}

export async function restoreCaseById(id: number) {
  const { data } = await http.post(`/cases/${id}/restore`);
  return data;
}

export async function permanentDeleteCaseById(id: number) {
  const { data } = await http.delete(`/cases/${id}/permanent`);
  return data;
}

export async function clearCaseTrash(projectId: number) {
  const { data } = await http.delete('/cases/trash', { params: { project_id: projectId } });
  return data;
}

export async function fetchCaseDuplicates(projectId: number) {
  const { data } = await http.get('/cases/duplicates', { params: { project_id: projectId } });
  return data;
}

export async function fetchCaseBatchContent(ids: number[]) {
  const { data } = await http.post('/cases/batch-content', { ids });
  return data;
}

export async function deleteCaseById(id: number) {
  const { data } = await http.delete(`/cases/${id}`);
  return data;
}

export async function bulkDeleteCases(ids: number[]) {
  const { data } = await http.post('/cases/bulk-delete', { ids });
  return data;
}

export async function bulkUpdateCaseStatus(ids: number[], status: string) {
  const { data } = await http.post('/cases/bulk-status', { ids, status });
  return data;
}

/** 转发实体公共 API：版本列表只保留一处请求定义。 */
export async function fetchVersions(projectId: number) {
  return (await listVersions(projectId)).data;
}

export async function addCasesToVersion(versionId: number, caseIds: number[], projectId: number) {
  const { data } = await http.post(`/versions/${versionId}/cases`, { case_ids: caseIds, project_id: projectId });
  return data;
}

/** 转发实体公共 API：协作成员只保留一处请求定义。 */
export async function fetchCollaborationMembers(projectId: number) {
  return (await listCollaborationMembers(projectId)).data;
}

export async function createCaseReview(payload: Record<string, unknown>) {
  const { data } = await http.post('/case-reviews', payload);
  return data;
}

export async function exportCases(projectId: number, format: string) {
  await download('/import/export', { project_id: projectId, format }, `cases.${format}`);
}
