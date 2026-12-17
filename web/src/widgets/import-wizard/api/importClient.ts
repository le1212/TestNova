/** 通用用例导入向导数据访问（会话式三阶段 + 批次撤销 + 模板）。 */
import { http, triggerDownload, upload } from '../../../shared/api/client';

export async function uploadImportFile(projectId: number, file: File) {
  return upload('/import/sessions', file, { project_id: projectId });
}

export async function validateImportSession(sessionId: number, payload: Record<string, unknown>) {
  const { data } = await http.post(`/import/sessions/${sessionId}/validate`, payload, { timeout: 300000 });
  return data;
}

export async function commitImportSession(sessionId: number, payload: Record<string, unknown>) {
  const { data } = await http.post(`/import/sessions/${sessionId}/commit`, payload, { timeout: 300000 });
  return data;
}

export async function downloadImportReport(sessionId: number, payload: Record<string, unknown>, filename: string) {
  const response = await http.post(`/import/sessions/${sessionId}/report`, payload, { responseType: 'blob' });
  triggerDownload(response.data as any, filename);
}

export async function undoImportBatch(batchId: number) {
  const { data } = await http.post(`/import/batches/${batchId}/undo`);
  return data;
}

export async function downloadImportTemplate(format: string) {
  const response = await http.get(`/import/templates/${format}`, { responseType: 'blob' });
  triggerDownload(response.data as any, `case_import_template.${format}`);
}
