/** 通知列表的合并与筛选口径：分页追加、轮询插入、删除后回填共用。 */
import { notificationCategoryOf, type NotificationCategory, type NotificationItem } from '../../../features/notifications';

/** 统一去重合并：同一 id 只保留最新一条，按 id 倒序。 */
export function mergeNotifications(current: NotificationItem[], incoming: NotificationItem[]): NotificationItem[] {
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) byId.set(item.id, item);
  return [...byId.values()].sort((left, right) => right.id - left.id);
}

/** 分类与关键词的前端判断必须和后端 SQL 口径一致，用于轮询新通知是否插入当前列表。 */
export function matchesNotificationFilter(
  item: NotificationItem,
  category: NotificationCategory,
  keyword: string,
): boolean {
  const categoryMatch = category === 'all'
    || (category === 'unread' ? !item.read_at : notificationCategoryOf(item) === category);
  if (!categoryMatch) return false;
  const token = keyword.trim().toLowerCase();
  if (!token) return true;
  return `${item.title} ${item.content}`.toLowerCase().includes(token);
}
