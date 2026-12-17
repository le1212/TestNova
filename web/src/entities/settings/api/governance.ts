/** 审计日志、开放 API 密钥与消息模板。 */
import { http } from '../../../shared/api/client';

export function listAuditLogs(params: Record<string, unknown>) {
  return http.get('/settings/audit-logs', { params });
}

export function listApiKeys(projectId: number) {
  return http.get('/settings/api-keys', { params: { project_id: projectId } });
}

export function createApiKey(projectId: number, name: string) {
  return http.post('/settings/api-keys', { project_id: projectId, name });
}

export function deleteApiKey(keyId: number, projectId: number) {
  return http.delete(`/settings/api-keys/${keyId}`, { params: { project_id: projectId } });
}

export function getCaseGenerationTemplates() {
  return http.get('/settings/case-generation-template');
}

export function saveCaseGenerationTemplate(payload: Record<string, unknown>) {
  return http.put('/settings/case-generation-template', payload);
}

export function getNotificationTemplates() {
  return http.get('/settings/notification-templates');
}

export function saveNotificationTemplates(payload: { templates: unknown[] }) {
  return http.put('/settings/notification-templates', payload);
}
