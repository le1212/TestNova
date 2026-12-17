/** 原型导入落库、版本同步与自动同步扫描。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';
import { countAnnotations } from './prototypesCore.js';
export interface PrototypeWorkRow {
  id: number;
  project_id: number;
  name: string;
  source_type: string;
  storage_path: string;
  version_label: string;
  sync_source_path: string;
  sync_parent_path: string;
  sync_keyword: string;
  sync_status: string;
  synced_at: string | null;
  sync_error: string;
  sync_fingerprint: string;
  figma_file_key: string;
  figma_node_id: string;
  [_key: string]: unknown;
}

export interface PrototypeFigmaSourceRow {
  id: number;
  name: string;
  figma_file_key: string;
  figma_node_id: string;
  version_label: string;
}

export interface PrototypeBoardIdRow {
  id: number;
  name: string;
}

export interface PrototypeBoardBindingRow {
  id: number;
  requirement_id: number;
  board_name: string;
}

export async function insertImportedPrototype(
  input: {
    projectId: number;
    userId: number | null;
    name: string;
    sourceType: string;
    linkUrl: string;
    storagePath: string;
    versionLabel: string;
    note: string;
    syncSourcePath: string;
    syncParentPath: string;
    syncKeyword: string;
    figmaFileKey: string;
    figmaNodeId: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO prototypes (project_id, name, source_type, link_url, storage_path, version_label, note, uploaded_by_user_id, sync_source_path, sync_parent_path, sync_keyword, figma_file_key, figma_node_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId, input.name, input.sourceType, input.linkUrl, input.storagePath,
      input.versionLabel, input.note, input.userId, input.syncSourcePath,
      input.syncParentPath, input.syncKeyword, input.figmaFileKey, input.figmaNodeId,
    ],
  );
  return result.lastInsertRowid;
}

export async function insertPrototypeBoard(
  input: {
    prototypeId: number;
    name: string;
    externalGuid: string;
    width: number;
    height: number;
    imagePath: string;
    thumbPath: string;
    sortOrder: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO prototype_boards (prototype_id, name, external_guid, width, height, image_path, thumb_path, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.prototypeId, input.name, input.externalGuid, input.width, input.height,
      input.imagePath, input.thumbPath, input.sortOrder,
    ],
  );
  return result.lastInsertRowid;
}

export async function touchPrototypeUpdatedAt(
  prototypeId: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE prototypes SET updated_at = ? WHERE id = ?`, [updatedAt, prototypeId]);
}

export async function deletePrototypeBoards(
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM prototype_boards WHERE prototype_id = ?`, [prototypeId]);
  return result.changes;
}

export async function listPrototypeBoardIdsByName(
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeBoardIdRow[]> {
  return database.all<PrototypeBoardIdRow>(
    `SELECT id, name FROM prototype_boards WHERE prototype_id = ?`,
    [prototypeId],
  );
}

export async function listPrototypeBoardBindings(
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeBoardBindingRow[]> {
  return database.all<PrototypeBoardBindingRow>(
    `SELECT id, requirement_id, board_name FROM requirement_board_links WHERE prototype_id = ?`,
    [prototypeId],
  );
}

export async function updatePrototypeBoardLink(
  bindingId: number,
  boardId: number | null,
  drifted: boolean,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirement_board_links SET board_id = ?, drifted = ? WHERE id = ?`,
    [boardId, drifted ? 1 : 0, bindingId],
  );
  return result.changes;
}

/** 版本更替：主版本字段与同步来源字段一次写入；未传入的同步字段保持原值。 */
export async function updatePrototypeVersionAndSync(
  input: {
    prototypeId: number;
    versionLabel: string;
    updatedAt: string;
    syncSourcePath?: string;
    syncParentPath?: string;
    syncKeyword?: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const clauses = ['version_label = ?', 'updated_at = ?'];
  const params: SqlParam[] = [input.versionLabel, input.updatedAt];
  if (input.syncSourcePath !== undefined) { clauses.push('sync_source_path = ?'); params.push(input.syncSourcePath); }
  if (input.syncParentPath !== undefined) { clauses.push('sync_parent_path = ?'); params.push(input.syncParentPath); }
  if (input.syncKeyword !== undefined) { clauses.push('sync_keyword = ?'); params.push(input.syncKeyword); }
  params.push(input.prototypeId);
  const result = await database.run(`UPDATE prototypes SET ${clauses.join(', ')} WHERE id = ?`, params);
  return result.changes;
}

export async function findPrototypeWorkRow(
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeWorkRow | undefined> {
  return database.get<PrototypeWorkRow>(`SELECT * FROM prototypes WHERE id = ?`, [prototypeId]);
}

export async function findPrototypeFigmaSource(
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeFigmaSourceRow | undefined> {
  return database.get<PrototypeFigmaSourceRow>(
    `SELECT id, name, figma_file_key, figma_node_id, version_label FROM prototypes WHERE id = ?`,
    [prototypeId],
  );
}

export async function updatePrototypeSyncOk(
  input: { prototypeId: number; syncedAt: string; fingerprint: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE prototypes SET sync_status = 'ok', synced_at = ?, sync_error = '', sync_fingerprint = ? WHERE id = ?`,
    [input.syncedAt, input.fingerprint, input.prototypeId],
  );
}

export async function updatePrototypeSyncError(
  prototypeId: number,
  message: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE prototypes SET sync_status = 'error', sync_error = ? WHERE id = ?`,
    [message, prototypeId],
  );
}

export async function deletePrototypeById(
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM prototypes WHERE id = ?`, [prototypeId]);
  return result.changes;
}

/* ---------- 自动同步 ---------- */

export interface PrototypeSyncWatchRow {
  id: number;
  name: string;
  project_id: number;
  sync_parent_path: string;
  sync_keyword: string;
  sync_fingerprint: string;
}

export async function listAutoSyncPrototypes(database: AsyncQueryable = asyncDb): Promise<PrototypeSyncWatchRow[]> {
  return database.all<PrototypeSyncWatchRow>(
    `SELECT id, name, project_id, sync_parent_path, sync_keyword, sync_fingerprint
     FROM prototypes WHERE sync_parent_path != '' AND sync_keyword != ''`,
  );
}

export async function listAdminUserIds(database: AsyncQueryable = asyncDb): Promise<number[]> {
  const rows = await database.all<{ id: number }>(`SELECT id FROM users WHERE role = 'admin'`);
  return rows.map((row) => Number(row.id));
}

/** 失败通知去重：同一（类型, 标题）当日已发过即视为已通知。 */
export async function hasNotificationSince(
  type: string,
  title: string,
  today: string,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return Boolean(await database.get(
    `SELECT 1 FROM notifications WHERE type = ? AND title = ? AND substr(created_at, 1, 10) >= ? LIMIT 1`,
    [type, title, today],
  ));
}

/* ---------- 草稿目标归属守卫 ---------- */

export interface DraftTaskScopeRow {
  project_id: number;
  created_by_user_id: number | null;
  kind: string;
  scope_json: string | null;
}

export interface PrototypeRefRow {
  id: number;
  name: string;
}

export interface CandidateDocumentRow {
  id: number;
  name: string;
  prototype_count: number;
}

export async function findDraftTaskScope(
  taskId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DraftTaskScopeRow | undefined> {
  return database.get<DraftTaskScopeRow>(
    `SELECT project_id, created_by_user_id, kind, scope_json FROM requirement_extraction_tasks WHERE id = ?`,
    [taskId],
  );
}

export async function listPrototypeRefsOfBoards(
  projectId: number,
  boardIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeRefRow[]> {
  if (!boardIds.length) return [];
  return database.all<PrototypeRefRow>(
    `SELECT DISTINCT p.id, p.name
     FROM prototype_boards b JOIN prototypes p ON p.id = b.prototype_id
     WHERE p.project_id = ? AND b.id IN (${boardIds.map(() => '?').join(',')})
     ORDER BY p.id`,
    [projectId, ...boardIds],
  );
}

export async function listPrototypeRefsOfDocument(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeRefRow[]> {
  return database.all<PrototypeRefRow>(
    `SELECT DISTINCT p.id, p.name
     FROM requirement_board_links l JOIN prototypes p ON p.id = l.prototype_id
     WHERE l.requirement_id = ?
     ORDER BY p.id`,
    [requirementId],
  );
}

export async function listCandidateDocumentsForPrototype(
  projectId: number,
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CandidateDocumentRow[]> {
  return database.all<CandidateDocumentRow>(
    `SELECT r.id, r.name,
      (SELECT COUNT(DISTINCT l2.prototype_id) FROM requirement_board_links l2 WHERE l2.requirement_id = r.id) AS prototype_count
     FROM requirements r
     WHERE r.project_id = ?
       AND EXISTS (SELECT 1 FROM requirement_board_links l WHERE l.requirement_id = r.id AND l.prototype_id = ?)
     ORDER BY r.updated_at DESC, r.id DESC`,
    [projectId, prototypeId],
  );
}

/* ---------- 原型端归属 ---------- */

export interface ProjectEndpointRefRow {
  id: number;
  name: string;
}

export interface PrototypeEndpointStateRow {
  id: number;
  name: string;
  endpoint_id: number | null;
}

export interface PrototypeDocumentRow {
  id: number;
  endpoint_id: number | null;
  prototype_count: number;
}

export async function listProjectEndpointRefs(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectEndpointRefRow[]> {
  return database.all<ProjectEndpointRefRow>(
    `SELECT id, name FROM project_endpoints WHERE project_id = ? ORDER BY sort, id`,
    [projectId],
  );
}

export async function findProjectEndpointRef(
  projectId: number,
  endpointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectEndpointRefRow | undefined> {
  return database.get<ProjectEndpointRefRow>(
    `SELECT id, name FROM project_endpoints WHERE id = ? AND project_id = ?`,
    [endpointId, projectId],
  );
}

export async function findPrototypeEndpointState(
  prototypeId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeEndpointStateRow | undefined> {
  return database.get<PrototypeEndpointStateRow>(
    `SELECT id, name, endpoint_id FROM prototypes WHERE id = ? AND project_id = ?`,
    [prototypeId, projectId],
  );
}

export async function listDerivedDocumentEndpoints(
  projectId: number,
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectEndpointRefRow[]> {
  return database.all<ProjectEndpointRefRow>(
    `SELECT DISTINCT r.endpoint_id AS id, e.name
     FROM requirements r
     JOIN requirement_board_links l ON l.requirement_id = r.id
     JOIN project_endpoints e ON e.id = r.endpoint_id
     WHERE r.project_id = ? AND l.prototype_id = ? AND r.endpoint_id IS NOT NULL
       AND (SELECT COUNT(DISTINCT l2.prototype_id) FROM requirement_board_links l2 WHERE l2.requirement_id = r.id) = 1`,
    [projectId, prototypeId],
  );
}

export async function updatePrototypeEndpointId(
  prototypeId: number,
  endpointId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE prototypes SET endpoint_id = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
    [endpointId, prototypeId],
  );
}

export async function listPrototypeDocuments(
  projectId: number,
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeDocumentRow[]> {
  return database.all<PrototypeDocumentRow>(
    `SELECT r.id, r.endpoint_id,
       (SELECT COUNT(DISTINCT l2.prototype_id) FROM requirement_board_links l2 WHERE l2.requirement_id = r.id) AS prototype_count
     FROM requirements r
     WHERE r.project_id = ?
       AND EXISTS (SELECT 1 FROM requirement_board_links l WHERE l.requirement_id = r.id AND l.prototype_id = ?)`,
    [projectId, prototypeId],
  );
}

export async function updateRequirementEndpointId(
  requirementId: number,
  endpointId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE requirements SET endpoint_id = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
    [endpointId, requirementId],
  );
}

/** 需求点只补 NULL / 旧端：点级人工归属优先。 */
export async function updateDocumentPointEndpoints(
  requirementId: number,
  endpointId: number | null,
  previousEndpointId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirement_points SET endpoint_id = ?, updated_at = datetime('now','localtime')
     WHERE requirement_id = ? AND (endpoint_id IS NULL OR endpoint_id = ?)`,
    [endpointId, requirementId, previousEndpointId],
  );
  return Number(result.changes) || 0;
}

/* ---------- 需求写入过渡（仍由同步服务调用） ---------- */

/* ---------- 混装文档审计与清理 ---------- */

export interface RequirementPrototypeLinkRow {
  requirement_id: number;
  section_id: string;
  section_title: string;
  prototype_id: number;
  prototype_name: string;
  endpoint_id: number | null;
  endpoint_name: string | null;
}

export interface ProjectRequirementDocRow {
  requirement_id: number;
  name: string;
  endpoint_id: number | null;
  endpoint_name: string | null;
}

export interface ProjectBoardCountRow {
  requirement_id: number;
  prototype_id: number;
  board_count: number;
}

export async function listRequirementPrototypeLinkRows(
  projectId: number,
  requirementId?: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPrototypeLinkRow[]> {
  const filter = requirementId ? ' AND r.id = ?' : '';
  return database.all<RequirementPrototypeLinkRow>(
    `SELECT l.requirement_id, l.section_id, l.section_title, l.prototype_id AS prototype_id,
            p.name AS prototype_name, p.endpoint_id AS endpoint_id, e.name AS endpoint_name
     FROM requirement_board_links l
     JOIN requirements r ON r.id = l.requirement_id
     JOIN prototypes p ON p.id = l.prototype_id
     LEFT JOIN project_endpoints e ON e.id = p.endpoint_id
     WHERE r.project_id = ?${filter}
     ORDER BY l.requirement_id, l.section_id, l.prototype_id`,
    requirementId ? [projectId, requirementId] : [projectId],
  );
}

export async function listProjectRequirementDocs(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectRequirementDocRow[]> {
  return database.all<ProjectRequirementDocRow>(
    `SELECT r.id AS requirement_id, r.name, r.endpoint_id, e.name AS endpoint_name
     FROM requirements r LEFT JOIN project_endpoints e ON e.id = r.endpoint_id
     WHERE r.project_id = ? ORDER BY r.updated_at DESC, r.id DESC`,
    [projectId],
  );
}

export async function listProjectBoardCountsByPrototype(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectBoardCountRow[]> {
  return database.all<ProjectBoardCountRow>(
    `SELECT l.requirement_id, l.prototype_id, COUNT(DISTINCT l.board_id) AS board_count
     FROM requirement_board_links l JOIN requirements r ON r.id = l.requirement_id
     WHERE r.project_id = ? GROUP BY l.requirement_id, l.prototype_id`,
    [projectId],
  );
}

export async function findRequirementRawContent(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ raw_content: string | null }> {
  return (await database.get<{ raw_content: string | null }>(
    `SELECT raw_content FROM requirements WHERE id = ?`,
    [requirementId],
  )) || { raw_content: null };
}

export async function countAnnotationsForSections(
  requirementId: number,
  sectionIds: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  return countAnnotations(requirementId, sectionIds, database);
}

export async function countDistinctBoardIdsForPrototype(
  requirementId: number,
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n?: number }>(
    `SELECT COUNT(DISTINCT board_id) AS n FROM requirement_board_links WHERE requirement_id = ? AND prototype_id = ?`,
    [requirementId, prototypeId],
  );
  return Number(row?.n || 0);
}

export async function deleteBoardLinksBySection(
  requirementId: number,
  sectionId: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM requirement_board_links WHERE requirement_id = ? AND section_id = ?`,
    [requirementId, sectionId],
  );
  return Number(result.changes) || 0;
}

export async function deleteAnnotationsBySection(
  requirementId: number,
  sectionId: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM requirement_annotations WHERE requirement_id = ? AND section_id = ?`,
    [requirementId, sectionId],
  );
  return Number(result.changes) || 0;
}

export async function deleteForeignBoardLinks(
  requirementId: number,
  keepPrototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM requirement_board_links WHERE requirement_id = ? AND prototype_id != ?`,
    [requirementId, keepPrototypeId],
  );
  return Number(result.changes) || 0;
}

export async function updateRequirementRawAndEndpoint(
  input: { requirementId: number; rawContent: string; endpointId: number },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE requirements SET raw_content = ?, endpoint_id = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
    [input.rawContent, input.endpointId, input.requirementId],
  );
  return Number(result.changes) || 0;
}
