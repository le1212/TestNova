/** 原型/画板/需求文档与需求点核心读写。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';
import { LIST_SELECT } from './prototypesTypes.js';
import type {
  BoardServeRow, DraftBoardRow,
  PrototypeBoardRow, PrototypeListRow,
  RequirementDocRow, RequirementPointRow, RequirementTargetRow, SectionRemap, VisionBoardRow,
} from './prototypesTypes.js';

export async function listPrototypes(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeListRow[]> {
  return database.all<PrototypeListRow>(`${LIST_SELECT} WHERE p.project_id = ? ORDER BY p.id DESC`, [projectId]);
}

export async function findPrototypeById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeListRow | undefined> {
  return database.get<PrototypeListRow>(`${LIST_SELECT} WHERE p.id = ?`, [id]);
}

export async function listPrototypeBoards(
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeBoardRow[]> {
  return database.all<PrototypeBoardRow>(
    `SELECT id, name, external_guid, width, height, image_path, thumb_path, sort_order
     FROM prototype_boards WHERE prototype_id = ? ORDER BY sort_order ASC, id ASC`,
    [prototypeId],
  );
}

export async function insertLinkPrototype(
  input: { projectId: number; name: string; linkUrl: string; note: string; userId: number | null },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO prototypes (project_id, name, source_type, link_url, note, uploaded_by_user_id) VALUES (?, ?, 'link', ?, ?, ?)`,
    [input.projectId, input.name, input.linkUrl, input.note, input.userId],
  );
  return result.lastInsertRowid;
}

export async function updatePrototype(
  id: number,
  input: { name?: string; note?: string; versionLabel?: string; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const clauses: string[] = [];
  const params: SqlParam[] = [];
  if (input.name !== undefined) { clauses.push('name = ?'); params.push(input.name); }
  if (input.note !== undefined) { clauses.push('note = ?'); params.push(input.note); }
  if (input.versionLabel !== undefined) { clauses.push('version_label = ?'); params.push(input.versionLabel); }
  clauses.push('updated_at = ?');
  params.push(input.updatedAt, id);
  const result = await database.run(`UPDATE prototypes SET ${clauses.join(', ')} WHERE id = ?`, params);
  return result.changes;
}

export async function findBoardForServe(
  prototypeId: number,
  boardId: number,
  database: AsyncQueryable = asyncDb,
): Promise<BoardServeRow | undefined> {
  return database.get<BoardServeRow>(
    `SELECT b.*, p.storage_path, p.project_id FROM prototype_boards b
     JOIN prototypes p ON p.id = b.prototype_id WHERE b.id = ? AND b.prototype_id = ?`,
    [boardId, prototypeId],
  );
}

/* ---------- 需求文档与视觉分组 ---------- */

export async function findRequirementDoc(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementDocRow | undefined> {
  return database.get<RequirementDocRow>(`SELECT id, project_id FROM requirements WHERE id = ?`, [id]);
}

export async function findRequirementTarget(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementTargetRow | undefined> {
  return database.get<RequirementTargetRow>(
    `SELECT id, name, project_id, raw_content, endpoint_id FROM requirements WHERE id = ?`,
    [id],
  );
}

export async function listLinkedPrototypeIds(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ prototype_id: number }>(
    `SELECT DISTINCT prototype_id FROM requirement_board_links WHERE requirement_id = ?`,
    [requirementId],
  );
  return rows.map((row) => row.prototype_id);
}

export async function findVisionBoard(
  boardId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VisionBoardRow | undefined> {
  return database.get<VisionBoardRow>(
    `SELECT b.id, b.name, b.image_path, p.storage_path, p.name AS prototype_name, b.prototype_id
     FROM prototype_boards b JOIN prototypes p ON p.id = b.prototype_id WHERE b.id = ?`,
    [boardId],
  );
}

export async function listDraftBoards(
  projectId: number,
  boardIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<DraftBoardRow[]> {
  if (!boardIds.length) return [];
  const placeholders = boardIds.map(() => '?').join(',');
  return database.all<DraftBoardRow>(
    `SELECT b.id, b.name, b.prototype_id, b.image_path, p.storage_path, p.name AS prototype_name
     FROM prototype_boards b JOIN prototypes p ON p.id = b.prototype_id
     WHERE p.project_id = ? AND b.id IN (${placeholders})`,
    [projectId, ...boardIds],
  );
}

/* ---------- 草稿落库 ---------- */

export async function countAnnotations(
  requirementId: number,
  sectionIds: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!sectionIds.length) return 0;
  const placeholders = sectionIds.map(() => '?').join(',');
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM requirement_annotations WHERE requirement_id = ? AND section_id IN (${placeholders})`,
    [requirementId, ...sectionIds],
  );
  return Number(row?.n || 0);
}

export async function updateRequirementRawContent(
  input: { id: number; rawContent: string; endpointId: number; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirements SET raw_content = ?, endpoint_id = COALESCE(endpoint_id, ?), updated_at = ? WHERE id = ?`,
    [input.rawContent, input.endpointId, input.updatedAt, input.id],
  );
  return result.changes;
}

export async function insertRequirementDoc(
  input: {
    projectId: number;
    name: string;
    description: string;
    createdBy: string;
    endpointId: number;
    rawContent: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirements (project_id, name, version, description, created_by, endpoint_id, raw_content) VALUES (?, ?, '', ?, ?, ?, ?)`,
    [input.projectId, input.name, input.description, input.createdBy, input.endpointId, input.rawContent],
  );
  return result.lastInsertRowid;
}

/**
 * 章节序号重映射：两阶段改写（临时前缀 → 目标值），避免 s-3→s-4、s-4→s-5 这类链式
 * 映射在 UNIQUE(requirement_id, board_id, section_id) 上发生瞬时冲突。
 */
export async function remapSectionReferences(
  requirementId: number,
  remapped: readonly SectionRemap[],
  token: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!remapped.length) return;
  const fromIds = remapped.map((item) => item.from);
  const placeholders = fromIds.map(() => '?').join(',');
  const cases = remapped.map(() => 'WHEN ? THEN ?').join(' ');
  const prefixed = remapped.flatMap((item) => [`${token}${item.from}`, item.to]);
  for (const table of ['requirement_board_links', 'requirement_annotations'] as const) {
    await database.run(
      `UPDATE ${table} SET section_id = ? || section_id WHERE requirement_id = ? AND section_id IN (${placeholders})`,
      [token, requirementId, ...fromIds],
    );
    await database.run(
      `UPDATE ${table} SET section_id = CASE section_id ${cases} ELSE section_id END WHERE requirement_id = ? AND substr(section_id, 1, ?) = ?`,
      [...prefixed, requirementId, token.length, token],
    );
  }
}

export async function listRequirementPoints(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointRow[]> {
  return database.all<RequirementPointRow>(
    `SELECT id, title, sort FROM requirement_points WHERE requirement_id = ? ORDER BY sort, id`,
    [requirementId],
  );
}

export async function updateRequirementPoint(
  input: {
    id: number;
    title: string;
    description: string;
    priority: string;
    category: string;
    endpointId: number;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirement_points
     SET title = ?, description = ?,
         priority = CASE WHEN priority = 'P2' THEN ? ELSE priority END,
         category = CASE WHEN COALESCE(TRIM(category), '') = '' THEN NULLIF(?, '') ELSE category END,
         endpoint_id = COALESCE(endpoint_id, ?), updated_at = ?
     WHERE id = ?`,
    [input.title, input.description, input.priority, input.category, input.endpointId, input.updatedAt, input.id],
  );
  return result.changes;
}

export async function insertRequirementPoint(
  input: {
    requirementId: number;
    title: string;
    description: string;
    priority: string;
    category: string | null;
    endpointId: number;
    sort: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirement_points (requirement_id, title, description, priority, category, endpoint_id, status, sort) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
    [input.requirementId, input.title, input.description, input.priority, input.category, input.endpointId, input.sort],
  );
  return result.lastInsertRowid;
}

/** 文档级端是单原型文档的权威来源：未参与本次更新的存量需求点同样补齐。 */
export async function fillMissingPointEndpoints(
  input: { requirementId: number; endpointId: number; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirement_points SET endpoint_id = ?, updated_at = ? WHERE requirement_id = ? AND endpoint_id IS NULL`,
    [input.endpointId, input.updatedAt, input.requirementId],
  );
  return result.changes;
}
