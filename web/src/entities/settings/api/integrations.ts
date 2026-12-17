/** 集成类设置：通知留存、质量摘要、Figma、原型自动同步。 */
import { http } from '../../../shared/api/client';

export function getNotificationSettings() {
  return http.get('/settings/notifications', { suppressErrorToast: true });
}

export function updateNotificationSettings(payload: { retention_days: number }) {
  return http.put('/settings/notifications', payload);
}

export function getDigestSettings() {
  return http.get('/settings/digest');
}

export function updateDigestSettings(payload: Record<string, unknown>) {
  return http.put('/settings/digest', payload);
}

export function sendDigestNow() {
  return http.post('/settings/digest/send');
}

export function getFigmaSettings() {
  return http.get('/settings/figma');
}

export function updateFigmaSettings(payload: { pat: string }) {
  return http.put('/settings/figma', payload);
}

export function testFigmaConnection() {
  return http.post('/settings/figma/test');
}

export function getProtoAutosyncSettings() {
  return http.get('/settings/proto-autosync');
}

export function updateProtoAutosyncSettings(payload: Record<string, unknown>) {
  return http.put('/settings/proto-autosync', payload);
}
