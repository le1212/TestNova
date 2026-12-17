/**
 * 通知域应用服务：承接通知写入、到期提醒生成、列表/轮询查询编排与已读状态用例，
 * 数据访问全部下沉到 repositories/notifications.ts。
 */
import { ApiError } from '../../../errors.js';
import { asyncDb, now } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import * as repository from '../repositories/notifications.js';
import { loadNotificationPreferencesAsync, markMutedNotificationsReadAsync } from './notificationPreferences.js';
import { getNotificationCountsCached, invalidateNotificationCounts } from './notificationCounts.js';
import type { NotificationType } from '../repositories/notifications.js';

export { NOTIFICATION_TYPES, COLLABORATION_TYPES } from '../repositories/notifications.js';
export type { NotificationType, NotificationCategory } from '../repositories/notifications.js';

/** 缺陷到期提醒：删除/清空已读后需要当天墓碑，避免轮询立即重建。 */
export const REMINDER_TYPES = ['overdue', 'due_soon'] as const;

export interface CreateNotificationInput {
  userId: number;
  type: NotificationType;
  title: string;
  content?: string;
  projectId?: number | null;
  defectId?: number | null;
  caseId?: number | null;
  requirementId?: number | null;
  automationRunId?: number | null;
  caseTaskId?: number | null;
  annotationId?: number | null;
  versionId?: number | null;
  roundId?: number | null;
  reviewId?: number | null;
  createdAt?: string;
}

function positiveId(value: number | null | undefined): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizeTargets(userIds: Array<number | null | undefined>): number[] {
  return [...new Set(userIds.map((id) => positiveId(id)).filter((id): id is number => id !== null))];
}

/**
 * 用户通知旁路失败处理器：通知是用户可见反馈，不应让业务结果因通知写库失败而回滚或报错。
 * 审计留痕（recordEvent / logCaseAction / recordFieldChanges）不属于通知，必须 await，不得使用本处理器。
 */
export function notifyFailureHandler(label: string): (error: unknown) => void {
  return (error) => {
    console.warn(`[notify] ${label}发送失败（不影响业务结果）：`, error instanceof Error ? error.message : error);
  };
}

export function isReminderType(type: string): boolean {
  return (REMINDER_TYPES as readonly string[]).includes(type);
}

export async function createNotification(input: CreateNotificationInput, database: AsyncQueryable = asyncDb): Promise<number> {
  const userId = positiveId(input.userId);
  if (!userId) throw new Error('通知接收人不能为空');
  const id = await repository.insertNotification({
    userId,
    projectId: positiveId(input.projectId),
    defectId: positiveId(input.defectId),
    caseId: positiveId(input.caseId),
    requirementId: positiveId(input.requirementId),
    automationRunId: positiveId(input.automationRunId),
    caseTaskId: positiveId(input.caseTaskId),
    annotationId: positiveId(input.annotationId),
    versionId: positiveId(input.versionId),
    roundId: positiveId(input.roundId),
    reviewId: positiveId(input.reviewId),
    type: input.type,
    title: input.title,
    content: String(input.content ?? ''),
    createdAt: input.createdAt || now(),
  }, database);
  invalidateNotificationCounts(userId);
  return id;
}

export async function createNotifications(
  userIds: Array<number | null | undefined>,
  input: Omit<CreateNotificationInput, 'userId'>,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const ids: number[] = [];
  for (const userId of normalizeTargets(userIds)) {
    ids.push(await createNotification({ ...input, userId }, database));
  }
  return ids;
}

/** 删除提醒前写「当天已忽略」墓碑：当天其余轮询不再重建，次日仍可正常提醒。 */
export async function dismissReminderForNotification(
  notification: { user_id: number; defect_id: number | null; type: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  const defectId = positiveId(notification.defect_id);
  if (!isReminderType(notification.type) || !defectId) return;
  await repository.insertReminderDismissalIgnore({
    userId: notification.user_id,
    defectId,
    type: notification.type,
  }, database);
}

/** 清空已读前先为其中的提醒写墓碑，避免清空后 15 秒被轮询重新生成。 */
export async function dismissReadReminders(userId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await repository.insertReadReminderDismissals(userId, database);
}

export async function isReminderDismissed(
  userId: number,
  defectId: number,
  type: string,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return repository.hasReminderDismissal(userId, defectId, type, database);
}

export async function dismissRoundReminderForNotification(
  notification: { user_id: number; round_id: number | null; type: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  const roundId = positiveId(notification.round_id);
  if (!notification.type.startsWith('round_') || !roundId) return;
  await repository.insertRoundDismissalIgnore({
    userId: notification.user_id,
    roundId,
    type: notification.type,
  }, database);
}

export async function dismissReadRoundReminders(userId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await repository.insertReadRoundDismissals(userId, database);
}

export async function isRoundReminderDismissed(
  userId: number,
  roundId: number,
  type: string,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return repository.hasRoundDismissal(userId, roundId, type, database);
}

/** 墓碑只需覆盖最近几天；过期数据清掉，避免表无限增长。 */
export async function pruneReminderDismissals(database: AsyncQueryable = asyncDb, retentionDays = 7): Promise<void> {
  const days = Math.max(1, Math.trunc(retentionDays));
  await repository.pruneDismissals(`-${days} day`, database);
}

/**
 * 缺陷到期提醒：收件箱访问/轮询时按需生成，不依赖后台 worker。
 * 同一（用户, 缺陷, 类型）当天最多一条；用户删除或清空已读后由墓碑表记住「今天已忽略」。
 */
async function generateDueReminders(userId: number): Promise<void> {
  await pruneReminderDismissals();
  const rows = await repository.listDueReminderCandidates(userId);
  if (!rows.length) return;
  const candidates = rows.map((row) => ({ defectId: Number(row.id), type: row.reminder_type }));
  await repository.deleteDuplicateUnreadReminders(userId, candidates);
  const [dismissals, existing] = await Promise.all([
    repository.listReminderDismissalsForToday(userId, candidates),
    repository.listActiveOrTodayReminders(userId, candidates),
  ]);
  const contentOf = (row: repository.DueReminderRow) => `${row.defect_no} · ${row.title} · 计划修复 ${row.target_fix_date}`;
  let created = false;
  for (const row of rows) {
    const key = `${row.id}:${row.reminder_type}`;
    if (dismissals.has(key)) continue;
    const active = existing.get(key);
    if (active) {
      if (!active.read_at) {
        await repository.updateNotificationContent(active.id, contentOf(row));
      }
      continue;
    }
    const overdue = row.reminder_type === 'overdue';
    await createNotification({
      userId,
      projectId: row.project_id,
      defectId: row.id,
      type: overdue ? 'overdue' : 'due_soon',
      title: overdue ? '缺陷已逾期' : '缺陷即将到期',
      content: contentOf(row),
    });
    created = true;
  }
  if (created) invalidateNotificationCounts(userId);
}

const REMINDER_THROTTLE_MS = 15000;
const reminderRunAt = new Map<number, number>();

/**
 * 到期提醒节流（仅轮询路径）：/poll 每 15s 被前端调用一次，每次都全量扫描生成提醒
 * 属常态负载；同一用户 15s 内的连续 poll 跳过重扫（提醒 = 缺陷状态派生数据，15s 粒度
 * 不丢功能）。收件箱 GET / 不节流：用户主动打开收件箱必须看到即时生成的提醒。
 */
async function generateDueRemindersThrottled(userId: number): Promise<void> {
  const last = reminderRunAt.get(userId) || 0;
  const nowMs = Date.now();
  if (nowMs - last < REMINDER_THROTTLE_MS) return;
  reminderRunAt.set(userId, nowMs);
  if (reminderRunAt.size > 5000) reminderRunAt.clear();
  await generateDueReminders(userId);
}

export interface NotificationListQuery {
  page: number;
  pageSize: number;
  category: repository.NotificationCategory;
  keyword: string;
  beforeId: number | null;
}

export interface NotificationListResult {
  total: number;
  unread: number;
  counts: repository.NotificationCountsRow;
  toast_enabled: boolean;
  page: number;
  page_size: number;
  category: repository.NotificationCategory;
  keyword: string;
  before_id: number | null;
  rows: repository.NotificationRow[];
}

export async function listNotifications(
  userId: number,
  query: NotificationListQuery,
): Promise<NotificationListResult> {
  await generateDueReminders(userId);
  const preferences = await loadNotificationPreferencesAsync(userId);
  await markMutedNotificationsReadAsync(userId, preferences);
  const preferenceValues = {
    mutedTypes: preferences.muted_types,
    mutedProjectIds: preferences.muted_project_ids,
  };
  const options: repository.NotificationListOptions = {
    userId,
    category: query.category,
    keyword: query.keyword,
    ...preferenceValues,
  };
  const total = await repository.countNotifications(options);
  const counts = await getNotificationCountsCached(userId, preferenceValues, asyncDb);
  const rows = await repository.listNotifications(options, query);
  return {
    total,
    unread: counts.unread,
    counts,
    toast_enabled: preferences.toast_enabled,
    page: query.page,
    page_size: query.pageSize,
    category: query.category,
    keyword: query.keyword,
    before_id: query.beforeId,
    rows,
  };
}

export interface NotificationPollResult {
  unread: number;
  counts: repository.NotificationCountsRow;
  toast_enabled: boolean;
  latest_id: number;
  items: repository.NotificationRow[];
}

/** 实时推送轮询：返回未读数、分类计数与 after_id 之后的新通知。 */
export async function pollNotifications(userId: number, afterId: number): Promise<NotificationPollResult> {
  await generateDueRemindersThrottled(userId);
  const preferences = await loadNotificationPreferencesAsync(userId);
  await markMutedNotificationsReadAsync(userId, preferences);
  const preferenceValues = {
    mutedTypes: preferences.muted_types,
    mutedProjectIds: preferences.muted_project_ids,
  };
  const [counts, items] = await Promise.all([
    getNotificationCountsCached(userId, preferenceValues, asyncDb),
    repository.listPollNotifications(userId, afterId, preferenceValues),
  ]);
  const latestId = items.reduce((max, item) => Math.max(max, Number(item.id)), afterId);
  return {
    unread: counts.unread,
    counts,
    toast_enabled: preferences.toast_enabled,
    latest_id: latestId,
    items,
  };
}

export async function markNotificationRead(userId: number, id: number): Promise<void> {
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(404, '通知不存在');
  const changes = await repository.markNotificationRead(id, userId, now());
  if (!changes) throw new ApiError(404, '通知不存在');
  invalidateNotificationCounts(userId);
}

export async function markNotificationUnread(userId: number, id: number): Promise<void> {
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(404, '通知不存在');
  const changes = await repository.markNotificationUnread(id, userId);
  if (!changes) throw new ApiError(404, '通知不存在');
  invalidateNotificationCounts(userId);
}

export async function deleteNotification(userId: number, id: number): Promise<void> {
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(404, '通知不存在');
  const row = await repository.findNotificationForUser(id, userId);
  if (!row) throw new ApiError(404, '通知不存在');
  await asyncDb.tx(async (tx) => {
    await dismissReminderForNotification(row, tx);
    await dismissRoundReminderForNotification(row, tx);
    await repository.deleteNotification(id, userId, tx);
  });
  invalidateNotificationCounts(userId);
}

export async function clearReadNotifications(userId: number): Promise<number> {
  const count = await asyncDb.tx(async (tx) => {
    await dismissReadReminders(userId, tx);
    await dismissReadRoundReminders(userId, tx);
    return repository.deleteReadNotifications(userId, tx);
  });
  invalidateNotificationCounts(userId);
  return count;
}

export async function markAllNotificationsRead(userId: number): Promise<number> {
  const count = await repository.markAllNotificationsRead(userId, now());
  invalidateNotificationCounts(userId);
  return count;
}
