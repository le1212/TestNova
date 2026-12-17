/** 我的工作台数据访问：个人汇总与通知已读。 */
import { http } from '../../../shared/api/client';

export function readMyWorkspace(params: Record<string, string | number>) {
  return http.get('/workspace/my', { params });
}

export function markWorkspaceNotificationRead(notificationId: number) {
  return http.patch(`/notifications/${notificationId}/read`, {}, { suppressErrorToast: true });
}

export function markAllWorkspaceNotificationsRead() {
  return http.post('/notifications/read-all', {}, { suppressErrorToast: true });
}
