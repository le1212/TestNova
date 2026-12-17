/** 缺陷评论数据访问：评论写入与 @提及用户查找。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export async function insertDefectComment(
  input: { defectId: number; userId: number | null; content: string; attachments: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO defect_comments (defect_id, user_id, content, attachments) VALUES (?, ?, ?, ?)`,
    [input.defectId, input.userId, input.content, input.attachments],
  );
  return result.lastInsertRowid;
}

/** @提及解析：用户名或显示名精确命中（取第一条）。 */
export async function findUserByMention(
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM users WHERE username = ? OR display_name = ? LIMIT 1`,
    [name, name],
  );
}
