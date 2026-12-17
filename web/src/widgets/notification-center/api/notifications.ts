/** 应用外壳的通知中心数据访问：拉取、轮询与已读状态写操作。 */
import { http } from '../../../shared/api/client';
import type {
  NotificationCategory,
  NotificationCounts,
  NotificationItem,
} from '../../../features/notifications';

export interface NotificationPageParams {
  page: number;
  category: NotificationCategory;
  keyword: string;
  beforeId?: number;
}

export interface NotificationPage {
  rows: NotificationItem[];
  total: number;
  counts: NotificationCounts;
  unread: number;
  toast_enabled?: boolean;
}

export interface NotificationPoll {
  latest_id: number;
  unread: number;
  counts?: NotificationCounts;
  toast_enabled?: boolean;
  items: NotificationItem[];
}

export function listNotifications(params: NotificationPageParams) {
  return http.get<NotificationPage>('/notifications', {
    params: {
      page: params.page,
      page_size: 30,
      category: params.category,
      keyword: params.keyword,
      before_id: params.beforeId || undefined,
    },
    suppressErrorToast: true,
  });
}

export function pollNotifications(afterId: number) {
  return http.get<NotificationPoll>('/notifications/poll', {
    params: { after_id: afterId },
    suppressErrorToast: true,
  });
}

export function markNotificationRead(id: number) {
  return http.patch(`/notifications/${id}/read`);
}

export function markNotificationUnread(id: number) {
  return http.post(`/notifications/${id}/unread`);
}

export function clearReadNotifications() {
  return http.post('/notifications/clear-read');
}

export function deleteNotification(id: number) {
  return http.delete(`/notifications/${id}`);
}

export function markAllNotificationsRead() {
  return http.post('/notifications/read-all');
}
