/**
 * 通知域数据访问：集中通知列表/轮询、已读状态、到期提醒墓碑与用户偏好的全部 SQL 与行映射。
 * 异步函数接收可选 AsyncQueryable，便于服务层在 asyncDb.tx 事务内复用同一连接；
 * notificationPreferences 被 ai/tools.ts 同步调用，保留一组 *Sync 函数沿用同步连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { cutoffFromSqliteModifier } from '../../../db/time.js';

export const NOTIFICATION_TYPES = [
  'overdue',
  'due_soon',
  'assignment',
  'verification',
  'watcher',
  'mention',
  'comment',
  'status_changed',
  'case_comment',
  'annotation',
  'project_member',
  'version_member',
  'extraction_task',
  'case_generation_task',
  'case_generation_batch',
  'scenario_e2e_batch',
  'scenario_extraction',
  'import_structure',
  'quality_digest',
  'automation_run',
  'performance_run',
  'case_review',
  'case_review_conclusion',
  'api_case_generation',
  'gitlab_push_synced',
  'gitlab_core_batch',
  'round_due_soon',
  'round_overdue',
  'proto_doc_task',
  'proto_auto_sync',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** 协作类通知：前端「协作」分类与后端计数必须共用同一口径。 */
export const COLLABORATION_TYPES = ['annotation', 'project_member', 'version_member', 'case_comment'] as const;

export type NotificationCategory = 'all' | 'unread' | 'defect' | 'collab' | 'system';

export interface NotificationSqlFilter {
  sql: string;
  params: Array<string | number>;
}

export interface NotificationPreferenceValues {
  mutedTypes: string[];
  mutedProjectIds: number[];
}

export interface NotificationRow {
  id: number;
  user_id: number;
  project_id: number | null;
  defect_id: number | null;
  case_id: number | null;
  requirement_id: number | null;
  automation_run_id: number | null;
  case_task_id: number | null;
  annotation_id: number | null;
  version_id: number | null;
  round_id: number | null;
  review_id: number | null;
  type: string;
  title: string;
  content: string;
  read_at: string | null;
  created_at: string;
  defect_no: string | null;
  defect_title: string | null;
  project_name: string | null;
  definition_id: number | null;
}

export interface NotificationIdentityRow {
  id: number;
  user_id: number;
  defect_id: number | null;
  round_id: number | null;
  type: string;
}

export interface NotificationCountsRow {
  all: number;
  unread: number;
  defect: number;
  collab: number;
  system: number;
}

export interface DueReminderRow {
  id: number;
  project_id: number;
  defect_no: string;
  title: string;
  target_fix_date: string;
  reminder_type: 'overdue' | 'due_soon';
}

export interface InsertNotificationRow {
  userId: number;
  projectId: number | null;
  defectId: number | null;
  caseId: number | null;
  requirementId: number | null;
  automationRunId: number | null;
  caseTaskId: number | null;
  annotationId: number | null;
  versionId: number | null;
  roundId: number | null;
  reviewId: number | null;
  type: NotificationType;
  title: string;
  content: string;
  createdAt: string;
}

export interface NotificationListOptions extends NotificationPreferenceValues {
  userId: number;
  category: NotificationCategory;
  keyword: string;
}

export interface NotificationPageOptions {
  page: number;
  pageSize: number;
  beforeId: number | null;
}

const collabPlaceholders = COLLABORATION_TYPES.map(() => '?').join(',');
const defectClause = `(n.defect_id IS NOT NULL OR n.type IN ('overdue', 'due_soon'))`;
const collabClause = `(n.defect_id IS NULL AND (n.type IN (${collabPlaceholders}) OR n.case_id IS NOT NULL))`;
const systemClause = `(n.defect_id IS NULL AND n.case_id IS NULL AND n.type NOT IN ('overdue', 'due_soon', ${collabPlaceholders}))`;

/** LIKE 里的通配符按字面量处理，避免用户输入 % 把整表命中。 */
function likePattern(keyword: string): string {
  return `%${keyword.replace(/[~%_]/g, (char) => `~${char}`)}%`;
}

/** 分类计数与筛选必须共用同一套 SQL 口径，前端「协作」tab 才和徽标一致。 */
function categoryFilter(category: NotificationCategory): NotificationSqlFilter {
  if (category === 'unread') return { sql: 'n.read_at IS NULL', params: [] };
  if (category === 'defect') return { sql: defectClause, params: [] };
  if (category === 'collab') return { sql: collabClause, params: [...COLLABORATION_TYPES] };
  if (category === 'system') return { sql: systemClause, params: [...COLLABORATION_TYPES] };
  return { sql: '1 = 1', params: [] };
}

/** 列表、计数与轮询共用的用户维度过滤。 */
function buildNotificationFilter(options: NotificationListOptions): NotificationSqlFilter {
  const category = categoryFilter(options.category);
  const preference = buildNotificationPreferenceFilter(options);
  const clauses: string[] = ['n.user_id = ?', category.sql];
  const params: Array<string | number> = [options.userId, ...category.params];
  if (preference.sql) {
    clauses.push(preference.sql);
    params.push(...preference.params);
  }
  if (options.keyword) {
    clauses.push(`(n.title LIKE ? ESCAPE '~' OR n.content LIKE ? ESCAPE '~')`);
    const pattern = likePattern(options.keyword);
    params.push(pattern, pattern);
  }
  return { sql: clauses.join(' AND '), params };
}

/** 列表/未读数/轮询共用的偏好过滤；系统级通知（project_id 为空）不受项目静音影响。 */
export function buildNotificationPreferenceFilter(
  preferences: NotificationPreferenceValues,
  alias = 'n',
): NotificationSqlFilter {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (preferences.mutedTypes.length) {
    clauses.push(`${alias}.type NOT IN (${preferences.mutedTypes.map(() => '?').join(',')})`);
    params.push(...preferences.mutedTypes);
  }
  if (preferences.mutedProjectIds.length) {
    clauses.push(`(${alias}.project_id IS NULL OR ${alias}.project_id NOT IN (${preferences.mutedProjectIds.map(() => '?').join(',')}))`);
    params.push(...preferences.mutedProjectIds);
  }
  return { sql: clauses.join(' AND '), params };
}

export async function countNotifications(
  options: NotificationListOptions,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const filter = buildNotificationFilter(options);
  const row = await database.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM notifications n WHERE ${filter.sql}`,
    filter.params,
  );
  return Number(row?.count || 0);
}

export async function countNotificationCategories(
  userId: number,
  preferences: NotificationPreferenceValues,
  database: AsyncQueryable = asyncDb,
): Promise<NotificationCountsRow> {
  const preference = buildNotificationPreferenceFilter(preferences);
  const preferenceSql = preference.sql ? `AND ${preference.sql}` : '';
  const row = await database.get<Record<string, number | null>>(`
    SELECT
      COUNT(*) AS all_count,
      SUM(CASE WHEN n.read_at IS NULL THEN 1 ELSE 0 END) AS unread_count,
      SUM(CASE WHEN ${defectClause} THEN 1 ELSE 0 END) AS defect_count,
      SUM(CASE WHEN ${collabClause} THEN 1 ELSE 0 END) AS collab_count,
      SUM(CASE WHEN ${systemClause} THEN 1 ELSE 0 END) AS system_count
    FROM notifications n
    WHERE n.user_id = ? ${preferenceSql}
  `, [...COLLABORATION_TYPES, ...COLLABORATION_TYPES, userId, ...preference.params]);
  return {
    all: Number(row?.all_count || 0),
    unread: Number(row?.unread_count || 0),
    defect: Number(row?.defect_count || 0),
    collab: Number(row?.collab_count || 0),
    system: Number(row?.system_count || 0),
  };
}

export async function listNotifications(
  options: NotificationListOptions,
  paging: NotificationPageOptions,
  database: AsyncQueryable = asyncDb,
): Promise<NotificationRow[]> {
  const filter = buildNotificationFilter(options);
  // 游标分页：已读状态变化会改变分类集合，offset 分页会跳条，按 id 倒序游标天然稳定。
  const pagination = paging.beforeId
    ? { sql: 'AND n.id < ? ORDER BY n.id DESC LIMIT ?', params: [paging.beforeId, paging.pageSize] as Array<string | number> }
    : { sql: 'ORDER BY n.id DESC LIMIT ? OFFSET ?', params: [paging.pageSize, (paging.page - 1) * paging.pageSize] as Array<string | number> };
  return database.all<NotificationRow>(`
    SELECT n.*, d.defect_no, d.title AS defect_title, p.name AS project_name,
           CASE WHEN n.type = 'api_case_generation' THEN (SELECT CAST(JSON_EXTRACT(t.scope_json, '$.definition_id') AS INTEGER) FROM requirement_extraction_tasks t WHERE t.id = n.case_task_id) ELSE NULL END AS definition_id
    FROM notifications n
    LEFT JOIN defects d ON d.id = n.defect_id
    LEFT JOIN projects p ON p.id = n.project_id
    WHERE ${filter.sql} ${pagination.sql}`, [...filter.params, ...pagination.params]);
}

export async function listPollNotifications(
  userId: number,
  afterId: number,
  preferences: NotificationPreferenceValues,
  database: AsyncQueryable = asyncDb,
): Promise<NotificationRow[]> {
  const preference = buildNotificationPreferenceFilter(preferences);
  const preferenceSql = preference.sql ? `AND ${preference.sql}` : '';
  // 首次建立水位线（after_id=0）只取最新一批，避免把历史积压当成新消息逐批弹卡片；
  // 已有水位线时按 id 升序取，超过 20 条时下一轮继续取，不丢推送。
  const order = afterId > 0 ? 'ASC' : 'DESC';
  return database.all<NotificationRow>(`
    SELECT n.*, d.defect_no, d.title AS defect_title, p.name AS project_name,
           CASE WHEN n.type = 'api_case_generation' THEN (SELECT CAST(JSON_EXTRACT(t.scope_json, '$.definition_id') AS INTEGER) FROM requirement_extraction_tasks t WHERE t.id = n.case_task_id) ELSE NULL END AS definition_id
    FROM notifications n
    LEFT JOIN defects d ON d.id = n.defect_id
    LEFT JOIN projects p ON p.id = n.project_id
    WHERE n.user_id = ? AND n.id > ? ${preferenceSql} ORDER BY n.id ${order} LIMIT 20`, [userId, afterId, ...preference.params]);
}

export async function insertNotification(
  input: InsertNotificationRow,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO notifications (
      user_id, project_id, defect_id, case_id, requirement_id, automation_run_id,
      case_task_id, annotation_id, version_id, round_id, review_id, type, title, content, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.userId,
      input.projectId,
      input.defectId,
      input.caseId,
      input.requirementId,
      input.automationRunId,
      input.caseTaskId,
      input.annotationId,
      input.versionId,
      input.roundId,
      input.reviewId,
      input.type,
      input.title,
      input.content,
      input.createdAt,
    ],
  );
  return result.lastInsertRowid;
}

export async function findNotificationForUser(
  id: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<NotificationIdentityRow | undefined> {
  return database.get<NotificationIdentityRow>(
    `SELECT id, user_id, defect_id, round_id, type FROM notifications WHERE id = ? AND user_id = ?`,
    [id, userId],
  );
}

export async function markNotificationRead(
  id: number,
  userId: number,
  readAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?`,
    [readAt, id, userId],
  );
  return result.changes;
}

export async function markNotificationUnread(
  id: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE notifications SET read_at = NULL WHERE id = ? AND user_id = ?`,
    [id, userId],
  );
  return result.changes;
}

export async function deleteNotification(
  id: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM notifications WHERE id = ? AND user_id = ?`, [id, userId]);
  return result.changes;
}

export async function deleteReadNotifications(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM notifications WHERE user_id = ? AND read_at IS NOT NULL`, [userId]);
  return result.changes;
}

export async function markAllNotificationsRead(
  userId: number,
  readAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE user_id = ? AND read_at IS NULL`,
    [readAt, userId],
  );
  return result.changes;
}

export async function listDueReminderCandidates(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DueReminderRow[]> {
  return database.all<DueReminderRow>(`
    SELECT DISTINCT d.id, d.project_id, d.defect_no, d.title, d.target_fix_date,
      CASE WHEN date(d.target_fix_date) < date('now','localtime') THEN 'overdue' ELSE 'due_soon' END AS reminder_type
    FROM defects d
    LEFT JOIN defect_watchers dw ON dw.defect_id = d.id AND dw.user_id = ?
    WHERE d.deleted_at IS NULL
      AND d.status IN ('new', 'pending_confirmation', 'in_progress', 'resolved', 'pending_verification', 'reopened')
      AND d.target_fix_date IS NOT NULL
      AND date(d.target_fix_date) <= date('now','localtime','+3 day')
      AND (d.assignee_user_id = ? OR d.verifier_user_id = ? OR dw.user_id IS NOT NULL)
  `, [userId, userId, userId]);
}

/** 存在未读提醒、或今天已提醒过 → 不再新增，仅刷新内容（计划日期可能调整）。 */
export async function findActiveOrTodayReminder(
  userId: number,
  defectId: number,
  type: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; read_at: string | null } | undefined> {
  return database.get<{ id: number; read_at: string | null }>(
    `SELECT id, read_at FROM notifications WHERE user_id = ? AND defect_id = ? AND type = ?
       AND (read_at IS NULL OR date(created_at) = date('now','localtime')) ORDER BY id DESC LIMIT 1`,
    [userId, defectId, type],
  );
}

/**
 * 一次扫描取回候选缺陷的提醒状态：未读提醒与今天已读提醒都阻止重建。
 * 单候选版本保留给其他调用方；候选批量查询按 user_id 限定，避免跨用户读取。
 */
export async function listActiveOrTodayReminders(
  userId: number,
  candidates: Array<{ defectId: number; type: string }>,
  database: AsyncQueryable = asyncDb,
): Promise<Map<string, { id: number; read_at: string | null }>> {
  const result = new Map<string, { id: number; read_at: string | null }>();
  if (!candidates.length) return result;
  const pairs = [...new Map(candidates.map((candidate) => [
    `${candidate.defectId}:${candidate.type}`,
    candidate,
  ])).values()];
  // MySQL/SQLite 均支持行值 IN；参数仍全部绑定，避免候选缺陷拼接进 SQL。
  const values = pairs.map(() => '(?, ?)').join(',');
  const rows = await database.all<{ id: number; defect_id: number; type: string; read_at: string | null }>(`
    SELECT n.id, n.defect_id, n.type, n.read_at
    FROM notifications n
    JOIN (
      SELECT defect_id, type, MAX(id) AS id
      FROM notifications
      WHERE user_id = ? AND (read_at IS NULL OR date(created_at) = date('now','localtime'))
      GROUP BY defect_id, type
    ) latest ON latest.id = n.id
    WHERE (n.defect_id, n.type) IN (${values})
  `, [userId, ...pairs.flatMap((candidate) => [candidate.defectId, candidate.type])]);
  for (const row of rows) {
    result.set(`${row.defect_id}:${row.type}`, { id: row.id, read_at: row.read_at });
  }
  return result;
}

/** 一次取回当天墓碑键，候选缺陷不在结果中才允许新建提醒。 */
export async function listReminderDismissalsForToday(
  userId: number,
  candidates: Array<{ defectId: number; type: string }>,
  database: AsyncQueryable = asyncDb,
): Promise<Set<string>> {
  const result = new Set<string>();
  if (!candidates.length) return result;
  const pairs = [...new Map(candidates.map((candidate) => [
    `${candidate.defectId}:${candidate.type}`,
    candidate,
  ])).values()];
  const values = pairs.map(() => '(?, ?)').join(',');
  const rows = await database.all<{ defect_id: number; type: string }>(`
    SELECT DISTINCT defect_id, type FROM notification_reminder_dismissals
    WHERE user_id = ? AND dismissed_on = date('now','localtime')
      AND (defect_id, type) IN (${values})
  `, [userId, ...pairs.flatMap((candidate) => [candidate.defectId, candidate.type])]);
  for (const row of rows) result.add(`${row.defect_id}:${row.type}`);
  return result;
}

export async function updateNotificationContent(
  id: number,
  content: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`UPDATE notifications SET content = ? WHERE id = ?`, [content, id]);
  return result.changes;
}

/** 同一用户提醒只保留最新一条未读；批量写入，避免逐候选查询或逐条更新。 */
export async function deleteDuplicateUnreadReminders(
  userId: number,
  candidates: Array<{ defectId: number; type: string }>,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!candidates.length) return 0;
  const pairs = [...new Map(candidates.map((candidate) => [
    `${candidate.defectId}:${candidate.type}`,
    candidate,
  ])).values()];
  const values = pairs.map(() => '(?, ?)').join(',');
  const result = await database.run(`
    DELETE FROM notifications
    WHERE user_id = ? AND type IN ('overdue', 'due_soon') AND read_at IS NULL
      AND (defect_id, type) IN (${values})
      AND id NOT IN (
        SELECT id FROM (
          SELECT MAX(id) AS id FROM notifications
          WHERE user_id = ? AND type IN ('overdue', 'due_soon') AND read_at IS NULL
          GROUP BY defect_id, type
        ) AS keep
      )
  `, [userId, ...pairs.flatMap((candidate) => [candidate.defectId, candidate.type]), userId]);
  return result.changes;
}

/** 删除提醒前写「当天已忽略」墓碑：当天其余轮询不再重建，次日仍可正常提醒。 */
export async function insertReminderDismissalIgnore(
  input: { userId: number; defectId: number; type: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO notification_reminder_dismissals (user_id, defect_id, type, dismissed_on)
     VALUES (?, ?, ?, date('now','localtime'))`,
    [input.userId, input.defectId, input.type],
  );
}

/** 清空已读前先为其中的提醒写墓碑，避免清空后 15 秒被轮询重新生成。 */
export async function insertReadReminderDismissals(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO notification_reminder_dismissals (user_id, defect_id, type, dismissed_on)
     SELECT user_id, defect_id, type, date('now','localtime')
     FROM notifications
     WHERE user_id = ? AND read_at IS NOT NULL AND defect_id IS NOT NULL
       AND type IN ('overdue', 'due_soon')`,
    [userId],
  );
}

export async function hasReminderDismissal(
  userId: number,
  defectId: number,
  type: string,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return Boolean(await database.get(
    `SELECT 1 FROM notification_reminder_dismissals
     WHERE user_id = ? AND defect_id = ? AND type = ? AND dismissed_on = date('now','localtime')
     LIMIT 1`,
    [userId, defectId, type],
  ));
}

export async function insertRoundDismissalIgnore(
  input: { userId: number; roundId: number; type: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO notification_round_dismissals (user_id, round_id, type, dismissed_on)
     VALUES (?, ?, ?, date('now','localtime'))`,
    [input.userId, input.roundId, input.type],
  );
}

export async function insertReadRoundDismissals(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO notification_round_dismissals (user_id, round_id, type, dismissed_on)
     SELECT user_id, round_id, type, date('now','localtime')
     FROM notifications
     WHERE user_id = ? AND read_at IS NOT NULL AND round_id IS NOT NULL
       AND type IN ('round_due_soon', 'round_overdue')`,
    [userId],
  );
}

export async function hasRoundDismissal(
  userId: number,
  roundId: number,
  type: string,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return Boolean(await database.get(
    `SELECT 1 FROM notification_round_dismissals
     WHERE user_id = ? AND round_id = ? AND type = ? AND dismissed_on = date('now','localtime')
     LIMIT 1`,
    [userId, roundId, type],
  ));
}

/** 墓碑只需覆盖最近几天；过期数据清掉，避免表无限增长。 */
export async function pruneDismissals(
  cutoff: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  const before = cutoffFromSqliteModifier(cutoff).slice(0, 10);
  await database.run(`DELETE FROM notification_reminder_dismissals WHERE dismissed_on < ?`, [before]);
  await database.run(`DELETE FROM notification_round_dismissals WHERE dismissed_on < ?`, [before]);
}

/** 只删除已读且早于截止时间的通知；返回值用于日志/测试。 */
export async function deleteReadNotificationsBefore(
  cutoff: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM notifications
     WHERE read_at IS NOT NULL AND created_at < ?`,
    [cutoffFromSqliteModifier(cutoff)],
  );
  return result.changes;
}
