/** 飞书机器人管理数据访问：绑定、项目范围与消息镜像；只含 SQL 与行映射。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { cutoffFromSqliteModifier } from '../db/time.js';

export interface FeishuBindingRow {
  id: number;
  scope: string;
  project_id: number | null;
  chat_type: string;
  chat_id: string;
  chat_name: string;
  enabled: number;
  ai_qa_enabled: number;
  created_at: string;
  updated_at: string;
  project_name?: string | null;
}

export async function listBindings(database: AsyncQueryable = asyncDb): Promise<FeishuBindingRow[]> {
  return database.all<FeishuBindingRow>(`
    SELECT b.id, b.scope, b.project_id, b.chat_type, b.chat_id, b.chat_name, b.enabled, b.ai_qa_enabled, b.created_at, b.updated_at,
           p.name AS project_name
    FROM feishu_bindings b
    LEFT JOIN projects p ON p.id = b.project_id
    ORDER BY b.id
  `);
}

export { findProjectsByIds } from '../modules/projects/index.js';

export async function upsertBinding(
  input: { scope: string; projectId: number | null; chatType: string; chatId: string; chatName: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    INSERT INTO feishu_bindings (scope, project_id, chat_type, chat_id, chat_name, enabled, ai_qa_enabled, from_event_id, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, 1, (SELECT IFNULL(MAX(id), 0) FROM feishu_events), datetime('now','localtime'))
    ON CONFLICT(chat_id) DO UPDATE SET scope = excluded.scope, project_id = excluded.project_id, chat_type = excluded.chat_type,
      chat_name = excluded.chat_name, enabled = 1, from_event_id = excluded.from_event_id, updated_at = datetime('now','localtime')
  `, [input.scope, input.projectId, input.chatType, input.chatId, input.chatName]);
}

export async function findBindingIdByChatId(
  chatId: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(`SELECT id FROM feishu_bindings WHERE chat_id = ?`, [chatId]);
}

export async function insertBindingProject(
  bindingId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT OR IGNORE INTO feishu_binding_projects (binding_id, project_id) VALUES (?, ?)`, [bindingId, projectId]);
}

export async function findBindingById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; enabled: number; ai_qa_enabled: number } | undefined> {
  return database.get<{ id: number; enabled: number; ai_qa_enabled: number }>(
    `SELECT id, enabled, ai_qa_enabled FROM feishu_bindings WHERE id = ?`,
    [id],
  );
}

export async function updateBinding(
  id: number,
  enabled: number,
  qaEnabled: number,
  reopened: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    UPDATE feishu_bindings
    SET enabled = ?, ai_qa_enabled = ?,
        from_event_id = CASE WHEN ? = 1 THEN (SELECT IFNULL(MAX(id), 0) FROM feishu_events) ELSE from_event_id END,
        updated_at = datetime('now','localtime')
    WHERE id = ?
  `, [enabled, qaEnabled, reopened, id]);
}

export async function deleteBinding(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM feishu_bindings WHERE id = ?`, [id]);
  return result.changes;
}

export async function countMessages(
  chatId: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const where = `WHERE channel = 'feishu'${chatId ? ' AND chat_id = ?' : ''}`;
  const params = chatId ? [chatId] : [];
  const row = await database.get<{ count: number }>(`SELECT COUNT(*) AS count FROM bot_messages ${where}`, params);
  return Number(row?.count || 0);
}

export async function listMessages(
  chatId: string,
  limit: number,
  offset: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  const where = `WHERE channel = 'feishu'${chatId ? ' AND chat_id = ?' : ''}`;
  const params = chatId ? [chatId] : [];
  return database.all(`
    SELECT id, direction, chat_type, chat_id, sender_wxid, sender_name, project_id, kind, content, status, detail, latency_ms, created_at
    FROM bot_messages
    ${where}
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `, [...params, limit, offset]);
}

/* ---------- 入站会话绑定 ---------- */

export interface FeishuChatBindingRow {
  id: number;
  scope: string;
  project_id: number | null;
  ai_qa_enabled: number;
  project_name: string | null;
}

export async function findEnabledBindingByChatId(
  chatId: string,
  database: AsyncQueryable = asyncDb,
): Promise<FeishuChatBindingRow | undefined> {
  return database.get<FeishuChatBindingRow>(`
    SELECT b.id, b.scope, b.project_id, b.ai_qa_enabled, p.name AS project_name
    FROM feishu_bindings b
    LEFT JOIN projects p ON p.id = b.project_id
    WHERE b.chat_id = ? AND b.enabled = 1
  `, [chatId]);
}

/** 机器人「绑定」命令：不覆盖会话已配置的 chat_type / ai_qa_enabled，与既有交互一致。 */
export async function upsertBindingFromChat(
  input: { scope: string; projectId: number | null; chatType: string; chatId: string; chatName: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    INSERT INTO feishu_bindings (scope, project_id, chat_type, chat_id, chat_name, enabled, ai_qa_enabled, from_event_id, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, 1, (SELECT IFNULL(MAX(id), 0) FROM feishu_events), datetime('now','localtime'))
    ON CONFLICT(chat_id) DO UPDATE SET scope = excluded.scope, project_id = excluded.project_id, chat_name = excluded.chat_name, enabled = 1,
      from_event_id = excluded.from_event_id, updated_at = datetime('now','localtime')
  `, [input.scope, input.projectId, input.chatType, input.chatId, input.chatName]);
}

export async function deleteBindingByChatId(
  chatId: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM feishu_bindings WHERE chat_id = ?`, [chatId]);
  return result.changes;
}

/* ---------- 出站事件与 outbox ---------- */

export interface FeishuOutboxRow {
  id: number;
  chat_id: string;
  attempts: number;
  project_name: string | null;
  type: string;
  title: string;
  content: string;
  defect_id: number | null;
  case_id: number | null;
}

/** 把绑定水位之后的事件物化为投递行；返回本次插入行数。 */
export async function insertPendingFeishuOutbox(
  batchSize: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT OR IGNORE INTO feishu_outbox (event_id, project_id, chat_id)
    SELECT e.id, e.project_id, b.chat_id
    FROM feishu_events e
    JOIN feishu_bindings b
      ON b.enabled = 1 AND e.id > b.from_event_id
     AND (b.scope = 'all' OR b.project_id = e.project_id
          OR EXISTS (SELECT 1 FROM feishu_binding_projects bp WHERE bp.binding_id = b.id AND bp.project_id = e.project_id))
    LEFT JOIN feishu_outbox o ON o.event_id = e.id AND o.chat_id = b.chat_id
    WHERE o.id IS NULL
    ORDER BY e.id
    LIMIT ?
  `, [batchSize]);
  return result.changes;
}

/** 清理保留期外、且没有待投递行的事件；返回删除行数。 */
export async function pruneFeishuEvents(
  retentionDays: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    DELETE FROM feishu_events
    WHERE created_at < ?
      AND NOT EXISTS (SELECT 1 FROM feishu_outbox o WHERE o.event_id = feishu_events.id AND o.status = 'pending')
  `, [cutoffFromSqliteModifier(`-${retentionDays} days`)]);
  return result.changes;
}

export async function listPendingFeishuOutbox(
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<FeishuOutboxRow[]> {
  return database.all<FeishuOutboxRow>(`
    SELECT o.id, o.chat_id, o.attempts,
           e.type, e.title, e.content, e.defect_id, e.case_id,
           p.name AS project_name
    FROM feishu_outbox o
    JOIN feishu_events e ON e.id = o.event_id
    LEFT JOIN projects p ON p.id = o.project_id
    WHERE o.status = 'pending'
      AND (o.next_retry_at IS NULL OR o.next_retry_at <= datetime('now','localtime'))
    ORDER BY o.id
    LIMIT ?
  `, [limit]);
}

export async function markFeishuOutboxSent(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE feishu_outbox SET status = 'sent', sent_at = datetime('now','localtime'), last_error = '' WHERE id = ?`, [id]);
}

export async function markFeishuOutboxFailed(
  input: { id: number; attempts: number; status: 'pending' | 'failed'; lastError: string; nextRetryAt: string | null },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE feishu_outbox SET attempts = ?, status = ?, last_error = ?, next_retry_at = ? WHERE id = ?`, [
    input.attempts,
    input.status,
    input.lastError,
    input.nextRetryAt,
    input.id,
  ]);
}

const FEISHU_OUTBOX_STATUS_COUNTS_SQL = `SELECT status, COUNT(*) AS count FROM feishu_outbox GROUP BY status`;

export interface FeishuOutboxStatusCount {
  status: string;
  count: number;
}

export async function countFeishuOutboxByStatus(
  database: AsyncQueryable = asyncDb,
): Promise<FeishuOutboxStatusCount[]> {
  return database.all<FeishuOutboxStatusCount>(FEISHU_OUTBOX_STATUS_COUNTS_SQL);
}
