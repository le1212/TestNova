/** 导入状态数据访问：项目状态预览与执行记录生成。 */
import { http } from '../../../shared/api/client';

export function previewProjectImportStatus(projectId: number | undefined) {
  return http.get(`/import/projects/${projectId}/import-status-preview`);
}

export function importProjectStatus(payload: { project_id?: number; version_id: number | string }) {
  return http.post('/import/import-status', payload);
}
