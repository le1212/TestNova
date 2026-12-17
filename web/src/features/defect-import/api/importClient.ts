/** 缺陷导入数据访问：上传会话、校验、提交、问题报告、撤销与模板下载。 */
import { http, triggerDownload, upload } from '../../../shared/api/client';

const BASE_URL = '/import/defect-import';

export interface ImportIssue {
  row: number;
  field?: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface ImportRow {
  index: number;
  values: Record<string, any>;
  issues: ImportIssue[];
  action: 'insert' | 'update' | 'skip' | 'invalid';
}

export async function uploadDefectImportFile(projectId: number, file: File) {
  return upload('/import/sessions', file, { project_id: projectId, kind: 'defect' });
}

export async function validateDefectImport(sessionId: number, payload: Record<string, unknown>) {
  const { data } = await http.post(`${BASE_URL}/sessions/${sessionId}/validate`, payload, { timeout: 300000 });
  return data;
}

export async function commitDefectImport(sessionId: number, payload: Record<string, unknown>) {
  const { data } = await http.post(`${BASE_URL}/sessions/${sessionId}/commit`, payload, { timeout: 300000 });
  return data;
}

export async function downloadDefectImportReport(sessionId: number, payload: Record<string, unknown>, filename: string) {
  const response = await http.post(`${BASE_URL}/sessions/${sessionId}/report`, payload, { responseType: 'blob' });
  triggerDownload(response.data as any, filename);
}

export async function undoDefectImportBatch(batchId: number) {
  const { data } = await http.post(`/import/batches/${batchId}/undo`);
  return data;
}

export async function downloadDefectImportTemplate(format: string) {
  const response = await http.get(`${BASE_URL}/templates/${format}`, { responseType: 'blob' });
  triggerDownload(response.data as any, `defect_import_template.${format}`);
}
