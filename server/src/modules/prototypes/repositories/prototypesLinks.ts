/** 原型章节↔画板绑定与走查记录。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';
import { LINK_SELECT, type BoardBasicRow, type ConsistencyRunRow, type LinkProjectRow, type ProjectBoardRow, type RequirementBoardLinkRow } from './prototypesTypes.js';

export async function listProjectBoardsByIds(
  projectId: number,
  boardIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<ProjectBoardRow[]> {
  if (!boardIds.length) return [];
  const placeholders = boardIds.map(() => '?').join(',');
  return database.all<ProjectBoardRow>(
    `SELECT b.id, b.name, p.id AS prototype_id FROM prototype_boards b JOIN prototypes p ON p.id = b.prototype_id WHERE p.project_id = ? AND b.id IN (${placeholders})`,
    [projectId, ...boardIds],
  );
}

export async function updateLinkSectionTitle(
  requirementId: number,
  sectionId: string,
  title: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirement_board_links SET section_title = ? WHERE requirement_id = ? AND section_id = ?`,
    [title, requirementId, sectionId],
  );
  return result.changes;
}

export async function updateAnnotationSectionTitle(
  requirementId: number,
  sectionId: string,
  title: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirement_annotations SET section_title = ? WHERE requirement_id = ? AND section_id = ?`,
    [title, requirementId, sectionId],
  );
  return result.changes;
}

export async function repointBoardLink(
  input: { requirementId: number; boardId: number; sectionId: string; sectionTitle: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirement_board_links SET section_id = ?, section_title = ? WHERE requirement_id = ? AND COALESCE(board_id, -1) = COALESCE(?, -1) AND section_id != ?`,
    [input.sectionId, input.sectionTitle, input.requirementId, input.boardId, input.sectionId],
  );
  return result.changes;
}

export async function insertBoardLinkIfAbsent(
  input: {
    requirementId: number;
    prototypeId: number;
    boardId: number;
    boardName: string;
    sectionId: string;
    sectionTitle: string;
    userId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirement_board_links (requirement_id, prototype_id, board_id, board_name, section_id, section_title, bound_by_user_id)
     SELECT ?, ?, ?, ?, ?, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM requirement_board_links WHERE requirement_id = ? AND COALESCE(board_id, -1) = COALESCE(?, -1) AND section_id = ?)`,
    [
      input.requirementId, input.prototypeId, input.boardId, input.boardName, input.sectionId, input.sectionTitle, input.userId,
      input.requirementId, input.boardId, input.sectionId,
    ],
  );
  return result.changes;
}

/* ---------- 一致性走查缓存 ---------- */

export async function insertConsistencyRun(
  input: {
    requirementId: number;
    projectId: number;
    prototypeId: number;
    walkSnapshot: string;
    sourceHash: string;
    diffsJson: string;
    warningsJson: string;
    failuresJson: string;
    groupCount: number;
    boardCount: number;
    model: string;
    createdByUserId: number | null;
    createdAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO proto_consistency_runs (requirement_id, project_id, prototype_id, walk_snapshot, source_hash, diffs_json, warnings_json, failures_json, group_count, board_count, model, created_by_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.requirementId, input.projectId, input.prototypeId, input.walkSnapshot, input.sourceHash,
      input.diffsJson, input.warningsJson, input.failuresJson, input.groupCount, input.boardCount,
      input.model, input.createdByUserId, input.createdAt,
    ],
  );
  return result.lastInsertRowid;
}

export async function findLatestConsistencyRun(
  requirementId: number,
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ConsistencyRunRow | undefined> {
  return database.get<ConsistencyRunRow>(
    `SELECT * FROM proto_consistency_runs WHERE requirement_id = ? AND prototype_id = ? ORDER BY id DESC LIMIT 1`,
    [requirementId, prototypeId],
  );
}

export async function findUserDisplayName(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string | null> {
  const row = await database.get<{ display_name: string }>(`SELECT display_name FROM users WHERE id = ?`, [userId]);
  return row?.display_name || null;
}

/* ---------- 章节 ↔ 画板绑定 ---------- */

export async function listLinks(
  input: { requirementId?: number; boardId?: number; projectId?: number },
  database: AsyncQueryable = asyncDb,
): Promise<RequirementBoardLinkRow[]> {
  if (input.requirementId) {
    return database.all<RequirementBoardLinkRow>(`${LINK_SELECT} WHERE l.requirement_id = ? ORDER BY l.id ASC`, [input.requirementId]);
  }
  if (input.boardId) {
    return database.all<RequirementBoardLinkRow>(`${LINK_SELECT} WHERE l.board_id = ? ORDER BY l.id ASC`, [input.boardId]);
  }
  if (input.projectId) {
    return database.all<RequirementBoardLinkRow>(`${LINK_SELECT} WHERE p.project_id = ? ORDER BY l.id ASC`, [input.projectId]);
  }
  return [];
}

export async function findBoardBasic(
  boardId: number,
  database: AsyncQueryable = asyncDb,
): Promise<BoardBasicRow | undefined> {
  return database.get<BoardBasicRow>(
    `SELECT b.id, b.name, p.id AS prototype_id, p.project_id FROM prototype_boards b JOIN prototypes p ON p.id = b.prototype_id WHERE b.id = ?`,
    [boardId],
  );
}

export async function findExistingBoardLink(
  requirementId: number,
  boardId: number,
  sectionId: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM requirement_board_links WHERE requirement_id = ? AND COALESCE(board_id, -1) = COALESCE(?, -1) AND section_id = ?`,
    [requirementId, boardId, sectionId],
  );
}

export async function insertBoardLink(
  input: {
    requirementId: number;
    prototypeId: number;
    boardId: number;
    boardName: string;
    sectionId: string;
    sectionTitle: string;
    userId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirement_board_links (requirement_id, prototype_id, board_id, board_name, section_id, section_title, bound_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      input.requirementId, input.prototypeId, input.boardId, input.boardName,
      input.sectionId, input.sectionTitle, input.userId,
    ],
  );
  return result.lastInsertRowid;
}

export async function findLinkById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementBoardLinkRow | undefined> {
  return database.get<RequirementBoardLinkRow>(`${LINK_SELECT} WHERE l.id = ?`, [id]);
}

export async function findLinkProject(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<LinkProjectRow | undefined> {
  return database.get<LinkProjectRow>(
    `SELECT l.id, p.project_id FROM requirement_board_links l JOIN prototypes p ON p.id = l.prototype_id WHERE l.id = ?`,
    [id],
  );
}

export async function updateLink(
  id: number,
  input: { sectionId?: string; sectionTitle?: string; clearDrift?: boolean },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const clauses: string[] = [];
  const params: SqlParam[] = [];
  if (input.sectionId !== undefined) { clauses.push('section_id = ?'); params.push(input.sectionId); }
  if (input.sectionTitle !== undefined) { clauses.push('section_title = ?'); params.push(input.sectionTitle); }
  if (input.clearDrift) clauses.push('drifted = 0');
  if (!clauses.length) return 0;
  params.push(id);
  const result = await database.run(`UPDATE requirement_board_links SET ${clauses.join(', ')} WHERE id = ?`, params);
  return result.changes;
}

export async function deleteLink(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM requirement_board_links WHERE id = ?`, [id]);
  return result.changes;
}

/* ---------- 原型导入 / 版本更替 / 同步（异步） ---------- */
