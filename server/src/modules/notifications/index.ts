/**
 * Notifications module public API: notification creation, preferences and read models
 * consumed by business modules/adapters; HTTP routes are assembled by the composition root.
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
