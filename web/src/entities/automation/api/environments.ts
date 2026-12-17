/** 自动化环境/项目执行设置/登录态资产的数据访问。 */
import { http } from '../../../shared/api/client';

export function listAutomationEnvironments(projectId: number) {
  return http.get('/automation/environments', { params: { project_id: projectId } });
}

export function getAutomationEnvironment(environmentId: number) {
  return http.get(`/automation/environments/${environmentId}`);
}

export function createAutomationEnvironment(payload: Record<string, unknown>) {
  return http.post('/automation/environments', payload);
}

export function updateAutomationEnvironment(environmentId: number, payload: Record<string, unknown>) {
  return http.put(`/automation/environments/${environmentId}`, payload);
}

export function deleteAutomationEnvironment(environmentId: number) {
  return http.delete(`/automation/environments/${environmentId}`);
}

export function readAutomationProjectSettings(projectId: number) {
  return http.get(`/automation/projects/${projectId}/settings`);
}

export function saveAutomationProjectSettings(projectId: number, payload: Record<string, unknown>) {
  return http.put(`/automation/projects/${projectId}/settings`, payload);
}

export function listAutomationSessions(projectId: number) {
  return http.get('/automation/sessions', { params: { project_id: projectId } });
}

export function deleteAutomationSession(name: string, projectId: number) {
  return http.delete(`/automation/sessions/${encodeURIComponent(name)}`, { params: { project_id: projectId } });
}
