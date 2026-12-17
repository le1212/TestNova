/** 通知偏好数据访问：读取与保存。 */
import { http } from '../../../shared/api/client';

export function readNotificationPreferences() {
  return http.get<{ toast_enabled?: boolean; muted_types?: string[]; muted_project_ids?: number[] }>('/notifications/preferences', { suppressErrorToast: true });
}

export function saveNotificationPreferences(payload: any) {
  return http.put('/notifications/preferences', payload, { suppressErrorToast: true });
}
