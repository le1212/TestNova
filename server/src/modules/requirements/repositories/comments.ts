/** 需求点留言数据访问：req_comments 的读取与写入。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface RequirementPointCommentRow {
  id: number;
  point_id: number;
  author: string;
  content: string;
  created_at: string;
  [_key: string]: unknown;
}

export interface RequirementPointAccessRow {
  requirement_id: number;
  project_id: number;
}

export async function findRequirementPointAccess(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointAccessRow | undefined> {
  return database.get<RequirementPointAccessRow>(
    `SELECT p.requirement_id, r.project_id FROM requirement_points p
     JOIN requirements r ON r.id = p.requirement_id WHERE p.id = ?`,
    [pointId],
  );
}

export async function listRequirementPointComments(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointCommentRow[]> {
  return database.all<RequirementPointCommentRow>(
    `SELECT * FROM req_comments WHERE point_id = ? ORDER BY id ASC`,
    [pointId],
  );
}

export async function insertRequirementPointComment(
  pointId: number,
  author: string,
  content: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO req_comments (point_id, author, content) VALUES (?, ?, ?)`,
    [pointId, author, content],
  );
  return Number(result.lastInsertRowid);
}
