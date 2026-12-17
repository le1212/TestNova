/** 机器人通道共用数据访问：绑定项目范围、问答项目解析与审计流水；只含 SQL 与行映射。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

export interface BotProjectRef {
  id: number;
  name: string;
}

export interface BotMessageInput {
  channel: string;
  direction: 'inbound' | 'outbound';
  chatType: string;
  chatId: string;
  senderWxid: string;
  senderName: string;
  projectId: number | null;
  kind: string;
  content: string;
  status: string;
  detail: string;
  latencyMs: number | null;
}

/** 多项目绑定的项目子表；调用方负责 scope 判定。 */
export async function listBindingProjectIds(
  bindingId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ project_id: number }>(
    `SELECT project_id FROM feishu_binding_projects WHERE binding_id = ? ORDER BY project_id`,
    [bindingId],
  );
  return rows.map((row) => Number(row.project_id));
}

/** 问答解析用的项目清单（id + 名称，按 id 稳定排序）。 */
export async function listBotProjectRefs(database: AsyncQueryable = asyncDb): Promise<BotProjectRef[]> {
  return database.all<BotProjectRef>(`SELECT id, name FROM projects ORDER BY id`);
}

export async function findBotProjectsByName(
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<BotProjectRef[]> {
  return database.all<BotProjectRef>(`SELECT id, name FROM projects WHERE name = ?`, [name]);
}

export async function searchBotProjectsByName(
  keyword: string,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<BotProjectRef[]> {
  return database.all<BotProjectRef>(
    `SELECT id, name FROM projects WHERE name LIKE ? ORDER BY id LIMIT ?`,
    [`%${keyword}%`, limit],
  );
}

/** 知识索引最多的项目：绑定范围未指定项目名时的默认工作项目。 */
export async function findBotProjectWithMostChunks(
  database: AsyncQueryable = asyncDb,
): Promise<BotProjectRef | undefined> {
  return database.get<BotProjectRef>(`
    SELECT c.project_id AS id, p.name AS name
    FROM ai_chunks c JOIN projects p ON p.id = c.project_id
    GROUP BY c.project_id ORDER BY COUNT(*) DESC LIMIT 1
  `);
}

export async function insertBotMessage(
  input: BotMessageInput,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    INSERT INTO bot_messages (channel, direction, chat_type, chat_id, sender_wxid, sender_name, project_id, kind, content, status, detail, latency_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    input.channel,
    input.direction,
    input.chatType,
    input.chatId,
    input.senderWxid,
    input.senderName,
    input.projectId,
    input.kind,
    input.content,
    input.status,
    input.detail,
    input.latencyMs,
  ]);
}
