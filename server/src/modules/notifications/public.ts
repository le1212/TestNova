/**
 * Notifications 窄契约：供业务模块/AI/全局服务创建通知、读取偏好与计数，
 * 不暴露路由；通知仓储仅供本模块服务与少量只读调用方使用。
 */
export {
  createNotification,
  createNotifications,
  isRoundReminderDismissed,
  NOTIFICATION_TYPES,
  notifyFailureHandler,
  pruneReminderDismissals,
} from './services/notifications.js';
export type { NotificationCategory, NotificationType } from './services/notifications.js';
export {
  loadNotificationPreferencesAsync,
  updateNotificationPreferencesAsync,
} from './services/notificationPreferences.js';
export {
  countNotifications,
  deleteReadNotificationsBefore,
  listNotifications as listNotificationRows,
} from './repositories/notifications.js';
export { findNotificationPreferences } from './repositories/notificationPreferences.js';
export {
  DEFAULT_NOTIFICATION_RETENTION_DAYS,
  getNotificationRetentionDays,
  NOTIFICATION_RETENTION_KEY,
  runNotificationRetention,
  saveNotificationRetentionDays,
  startNotificationRetentionScheduler,
} from './services/notificationRetention.js';
export {
  applyNotificationTemplate,
  getNotificationTemplates,
  NOTIFICATION_TEMPLATES_KEY,
  saveNotificationTemplates,
  TEMPLATE_PLACEHOLDERS,
  validateTemplate,
  validateTemplatesPayload,
} from './services/notificationTemplates.js';
export type { NotificationTemplate, TemplateContext } from './services/notificationTemplates.js';
