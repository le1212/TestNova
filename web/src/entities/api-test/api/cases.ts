/** 接口测试调试域数据访问：用例/文件夹/历史/发送代理/环境变量/Postman 导入。 */
import { http } from '../../../shared/api/client';

export function listApiCases(projectId: number) {
  return http.get('/apitest/cases', { params: { project_id: projectId } });
}

export function listApiHistory(projectId: number, caseId?: number) {
  return http.get('/apitest/history', { params: { project_id: projectId, ...(caseId ? { case_id: caseId } : {}) } });
}

export function readApiHistory(historyId: number) {
  return http.get(`/apitest/history/${historyId}`);
}

export function listApiFolders(projectId: number) {
  return http.get('/apitest/folders', { params: { project_id: projectId } });
}

export function createApiCase(payload: Record<string, unknown>) {
  return http.post('/apitest/cases', payload);
}

export function updateApiCase(caseId: number, payload: Record<string, unknown>) {
  return http.put(`/apitest/cases/${caseId}`, payload);
}

export function deleteApiCase(caseId: number) {
  return http.delete(`/apitest/cases/${caseId}`);
}

export function createApiFolder(projectId: number, folder: string) {
  return http.post('/apitest/folders', { project_id: projectId, folder });
}

export function renameApiFolder(projectId: number, from: string, to: string) {
  return http.put('/apitest/folders', { project_id: projectId, from, to });
}

export function sendApiRequest(payload: Record<string, unknown>) {
  return http.post('/apitest/send', payload);
}

export function readApiEnvVars(projectId: number, environment: string) {
  return http.get('/apitest/env-vars', { params: { project_id: projectId, environment } });
}

export function importPostman(payload: { project_id: number; files: unknown[]; overwrite: boolean }) {
  return http.post('/apitest/import/postman', payload);
}
