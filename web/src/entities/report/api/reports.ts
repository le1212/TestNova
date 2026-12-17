/** 报告实体数据访问：清单、详情、增删改与生成。 */
import { http, LONG_TIMEOUT_MS } from '../../../shared/api/client';

export function listReports(projectId: number) {
  return http.get('/reports', { params: { project_id: projectId } });
}

export function getReport(reportId: number) {
  return http.get(`/reports/${reportId}`);
}

export function createReport(payload: any) {
  return http.post('/reports', payload);
}

export function updateReport(reportId: number, payload: any) {
  return http.put(`/reports/${reportId}`, payload);
}

export function deleteReport(reportId: number) {
  return http.delete(`/reports/${reportId}`);
}

export function generateReport(payload: any) {
  return http.post('/reports/generate', payload, { timeout: LONG_TIMEOUT_MS });
}
