/** 设置工作台页面级数据：AI 运行状态、附件统计与 RAG 重建（非 /settings 域接口）。 */
import { http } from '../../../shared/api/client';

export function readAiStatus() {
  return http.get('/ai/status');
}

export function readAttachmentStats() {
  return http.get('/execution/attachments/stats');
}

export function readRagStatus(projectId: number) {
  return http.get('/ai/rag/status', { params: { project_id: projectId } });
}

export function reindexRag(projectId: number, force: boolean) {
  return http.post('/ai/rag/reindex', { project_id: projectId, force });
}
