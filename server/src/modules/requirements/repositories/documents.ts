/**
 * 需求文档查询数据访问：列表聚合、端归属审查、导入落库与思维导图。
 * 需求文档基础读写仍保留在 repositories/requirements.ts。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { pointCaseExistsSql, pointLinkCoveredSql } from './coverage.js';

/* ---------- 需求文档列表与端归属审查 ---------- */

export interface RequirementDocumentListRow {
  id: number;
  name: string;
  version: string | null;
  endpoint_id: number | null;
  endpoint_name: string | null;
  updated_at: string;
  point_count: number;
  covered_count: number;
  link_covered_count: number;
  case_count: number;
  annotation_count: number;
  prototype_ids?: string | null;
  [key: string]: unknown;
}

export async function listRequirementDocumentsLite(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementDocumentListRow[]> {
  return database
    .all<RequirementDocumentListRow>(
      `SELECT r.id, r.name, r.version, r.endpoint_id, e.name AS endpoint_name, r.updated_at,
        COALESCE(pc.point_count, 0) AS point_count,
        COALESCE(pc.covered_count, 0) AS covered_count,
        COALESCE(pc.link_covered_count, 0) AS link_covered_count,
        COALESCE(pc.case_count, 0) AS case_count,
        COALESCE(ac.annotation_count, 0) AS annotation_count,
        (SELECT GROUP_CONCAT(DISTINCT l.prototype_id) FROM requirement_board_links l WHERE l.requirement_id = r.id) AS prototype_ids
       FROM requirements r
       LEFT JOIN project_endpoints e ON e.id = r.endpoint_id
       LEFT JOIN (
         SELECT p.requirement_id,
           COUNT(*) AS point_count,
           SUM(CASE WHEN ${pointCaseExistsSql('p.id')} THEN 1 ELSE 0 END) AS covered_count,
           SUM(CASE WHEN ${pointLinkCoveredSql('p.id')} THEN 1 ELSE 0 END) AS link_covered_count,
           SUM((SELECT COUNT(*) FROM cases c WHERE c.requirement_point_id = p.id AND c.deleted_at IS NULL)) AS case_count
         FROM requirement_points p GROUP BY p.requirement_id
       ) pc ON pc.requirement_id = r.id
       LEFT JOIN (
         SELECT requirement_id, COUNT(*) AS annotation_count
         FROM requirement_annotations GROUP BY requirement_id
       ) ac ON ac.requirement_id = r.id
       WHERE r.project_id = ? ORDER BY r.updated_at DESC, r.id DESC`,
    [projectId],
  );
}

export async function listRequirementDocumentsFull(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementDocumentListRow[]> {
  return database
    .all<RequirementDocumentListRow>(
      `SELECT r.*, e.name AS endpoint_name,
        (SELECT COUNT(*) FROM requirement_points p WHERE p.requirement_id = r.id) AS point_count,
        (SELECT COUNT(*) FROM requirement_points p WHERE p.requirement_id = r.id
          AND ${pointCaseExistsSql('p.id')}) AS covered_count,
        (SELECT COUNT(*) FROM requirement_points p WHERE p.requirement_id = r.id
          AND ${pointLinkCoveredSql('p.id')}) AS link_covered_count,
        (SELECT COUNT(*) FROM cases c JOIN requirement_points p ON p.id = c.requirement_point_id
          WHERE p.requirement_id = r.id AND c.deleted_at IS NULL) AS case_count,
        (SELECT COUNT(*) FROM requirement_annotations a WHERE a.requirement_id = r.id) AS annotation_count
       FROM requirements r LEFT JOIN project_endpoints e ON e.id = r.endpoint_id
       WHERE r.project_id = ? ORDER BY r.updated_at DESC, r.id DESC`,
    [projectId],
  );
}

export interface RequirementEndpointReviewDocRow {
  id: number;
  name: string;
  endpoint_id: number | null;
  point_total: number;
}

export interface RequirementEndpointDerivedRow {
  requirement_id: number;
  endpoint_id: number;
  endpoint_name: string;
  point_count: number;
}

export async function listRequirementEndpointReviewDocs(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementEndpointReviewDocRow[]> {
  return database.all<RequirementEndpointReviewDocRow>(
    `SELECT r.id, r.name, r.endpoint_id, COUNT(p.id) AS point_total
     FROM requirements r LEFT JOIN requirement_points p ON p.requirement_id = r.id
     WHERE r.project_id = ? GROUP BY r.id ORDER BY r.id DESC`,
    [projectId],
  );
}

export async function listRequirementEndpointDerived(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementEndpointDerivedRow[]> {
  return database.all<RequirementEndpointDerivedRow>(
    `SELECT p.requirement_id, cep.endpoint_id, e.name AS endpoint_name, COUNT(DISTINCT p.id) AS point_count
     FROM requirement_points p
     JOIN cases c ON c.requirement_point_id = p.id AND c.deleted_at IS NULL
     JOIN case_endpoints cep ON cep.case_id = c.id
     JOIN project_endpoints e ON e.id = cep.endpoint_id JOIN requirements r ON r.id = p.requirement_id
     WHERE r.project_id = ? GROUP BY p.requirement_id, cep.endpoint_id ORDER BY point_count DESC`,
    [projectId],
  );
}

export async function listRequirementEndpointConflicts(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all<Record<string, unknown>>(
    `SELECT p.id AS point_id, p.title AS point_title, r.id AS requirement_id, r.name AS requirement_name,
      de.name AS document_endpoint, GROUP_CONCAT(DISTINCT ce.name) AS case_endpoints
     FROM requirement_points p
     JOIN requirements r ON r.id = p.requirement_id JOIN project_endpoints de ON de.id = r.endpoint_id
     JOIN cases c ON c.requirement_point_id = p.id AND c.deleted_at IS NULL
     JOIN case_endpoints cep ON cep.case_id = c.id JOIN project_endpoints ce ON ce.id = cep.endpoint_id
     WHERE r.project_id = ? AND ce.id != de.id
     GROUP BY p.id ORDER BY r.id DESC, p.id LIMIT 200`,
    [projectId],
  );
}

/* ---------- 需求导入、导出与思维导图 ---------- */

export async function insertRequirementForImport(
  input: { projectId: number; name: string; sourceFile: string; createdBy: string; rawContent: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirements (project_id, name, source_file, created_by, raw_content) VALUES (?, ?, ?, ?, ?)`,
    [input.projectId, input.name, input.sourceFile, input.createdBy, input.rawContent || null],
  );
  return Number(result.lastInsertRowid);
}

export async function insertRequirementPointForImport(
  input: {
    requirementId: number;
    title: string;
    description: string;
    priority: string;
    category: string;
    code: string | null;
    endpointId: number | null;
    sort: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO requirement_points (requirement_id, title, description, priority, category, code, endpoint_id, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.requirementId,
      input.title,
      input.description,
      input.priority,
      input.category,
      input.code,
      input.endpointId,
      input.sort,
    ],
  );
}

export async function updateRequirementRawContent(
  requirementId: number,
  rawContent: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE requirements SET raw_content = ?, updated_at = ? WHERE id = ?`,
    [rawContent, updatedAt, requirementId],
  );
}

export interface RequirementMindmapPointRow {
  id: number;
  title: string;
  description: string | null;
  priority: string;
  status: string;
  category: string | null;
  ai_code: string | null;
  ai_type: string | null;
  ai_category: string | null;
  ai_source_hash: string | null;
  ai_content_json: string | null;
  ai_status: string | null;
  ai_schema_version: string | null;
  ai_updated_at: string | null;
  case_count: number;
  scenario_count: number;
  [key: string]: unknown;
}

export async function listRequirementMindmapPoints(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementMindmapPointRow[]> {
  return database.all<RequirementMindmapPointRow>(
    `SELECT p.*, a.code AS ai_code, a.analysis_type AS ai_type, a.category AS ai_category,
         a.source_hash AS ai_source_hash, a.content_json AS ai_content_json, a.status AS ai_status, a.schema_version AS ai_schema_version, a.updated_at AS ai_updated_at,
         (SELECT COUNT(*) FROM cases c WHERE c.requirement_point_id = p.id AND c.deleted_at IS NULL) AS case_count,
         (SELECT COUNT(DISTINCT i.scenario_id) FROM requirement_scenario_items i WHERE i.requirement_point_id = p.id) AS scenario_count
     FROM requirement_points p
     LEFT JOIN requirement_point_ai_analysis a ON a.requirement_point_id = p.id
     WHERE p.requirement_id = ? ORDER BY p.sort, p.id`,
    [requirementId],
  );
}
