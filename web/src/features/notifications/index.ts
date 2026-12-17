/** 通知切片 public API：类型/文案元数据与两个通知弹窗。 */
export {
  NOTIFICATION_TYPE_GROUPS,
  notificationCategoryOf,
  notificationChip,
  notificationDayKey,
  notificationDayLabel,
  notificationLinks,
  notificationTime,
  notificationTypeLabel,
  notificationTypeMeta,
} from './meta';
export type {
  NotificationCategory,
  NotificationCounts,
  NotificationItem,
  NotificationLink,
  NotificationTypeCategory,
} from './meta';
export { default as NotificationDetailModal } from './NotificationDetailModal';
export { default as NotificationPreferencesModal } from './NotificationPreferencesModal';
