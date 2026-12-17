/** AI 知识索引数据访问：知识源读取、分块写入与检索索引元数据。只含 SQL 与行映射。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';

export type SourceType = 'requirement' | 'requirement_point' | 'requirement_point_analysis' | 'case' | 'api_case' | 'memory';

export interface AiSourceDocument {
  projectId: number;
  sourceType: SourceType;
  sourceId: number;
  title: string;
  content: string;
}

export interface ProjectKnowledgeSources {
  requirement: AiSourceDocument[];
  requirement_point: AiSourceDocument[];
  requirement_point_analysis: AiSourceDocument[];
  case: AiSourceDocument[];
  api_case: AiSourceDocument[];
}

export interface AiChunkInsert {
  projectId: number;
  sourceType: SourceType;
  sourceId: number;
  sourceKey: string;
  title: string;
  content: string;
  chunkIndex: number;
  contentHash: string;
}

export interface AiChunkFingerprintRow {
  source_key: string;
  content_hash: string;
  title: string;
}

export interface ProjectAiChunkFingerprintRow extends AiChunkFingerprintRow {
  source_type: SourceType;
  source_id: number;
}

export interface IndexedAiChunkRow {
  id: number;
  source_type: SourceType;
  source_id: number;
  title: string | null;
  content: string | null;
  content_hash: string;
  embedding: string | null;
  embedding_vec: Uint8Array | null;
  embedding_model: string | null;
  embedding_status: string;
}

export interface AiChunkMetaRow {
  id: number;
  title: string | null;
  content_hash: string;
  embedding_model: string | null;
  embedding_status: string;
}

interface RequirementSourceRow {
  id: number;
  name: string;
  version: string | null;
  description: string | null;
  raw_content: string | null;
}

interface RequirementPointSourceRow {
  id: number;
  title: string;
  description: string | null;
  category: string | null;
  priority: string | null;
  status: string | null;
  requirement_name: string;
}

interface CaseSourceRow {
  id: number;
  title: string;
  priority: string | null;
  type: string | null;
  tags: string | null;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
  status: string | null;
  module_name: string | null;
}

interface ApiCaseSourceRow {
  id: number;
  name: string;
  method: string | null;
  url: string | null;
  folder: string | null;
  description: string | null;
}

interface AnalysisSourceRow {
  id: number;
  code: string;
  analysis_type: string;
  category: string;
  content_json: string;
  point_id: number;
  point_title: string;
  requirement_name: string;
}

function parseJson(value: string | null | undefined, fallback: any): any {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function toRequirementSource(projectId: number, row: RequirementSourceRow): AiSourceDocument {
  return {
    projectId,
    sourceType: 'requirement',
    sourceId: row.id,
    title: row.name,
    content: [row.name, row.version ? `Version: ${row.version}` : '', row.raw_content || row.description || ''].filter(Boolean).join('\n\n'),
  };
}

/** 需求点的索引正文含所属需求名，单源与全量两条路径共用同一份列清单 */
const REQUIREMENT_POINT_SOURCE_SELECT = `SELECT p.id, p.title, p.description, p.category, p.priority, p.status, r.name AS requirement_name
   FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id`;

function toRequirementPointSource(projectId: number, row: RequirementPointSourceRow): AiSourceDocument {
  return {
    projectId,
    sourceType: 'requirement_point',
    sourceId: row.id,
    title: row.title,
    content: [
      `Requirement: ${row.requirement_name}`,
      `Title: ${row.title}`,
      row.category ? `Category: ${row.category}` : '',
      row.priority ? `Priority: ${row.priority}` : '',
      row.status ? `Status: ${row.status}` : '',
      row.description || '',
    ].filter(Boolean).join('\n'),
  };
}

/** 用例的索引正文含模块名，单源与全量两条路径共用同一份列清单 */
const CASE_SOURCE_SELECT = `SELECT c.id, c.title, c.priority, c.type, c.tags, c.precondition, c.steps, c.expected, c.status, m.name AS module_name
   FROM cases c LEFT JOIN modules m ON m.id = c.module_id`;

function toCaseSource(projectId: number, row: CaseSourceRow): AiSourceDocument {
  const tags = parseJson(row.tags, []) as string[];
  const steps = parseJson(row.steps, []) as string[];
  return {
    projectId,
    sourceType: 'case',
    sourceId: row.id,
    title: row.title,
    content: [
      `Test case: ${row.title}`,
      row.module_name ? `Module: ${row.module_name}` : '',
      row.type ? `Type: ${row.type}` : '',
      row.priority ? `Priority: ${row.priority}` : '',
      row.status ? `Status: ${row.status}` : '',
      ...tags.length ? `Tags: ${tags.join(', ')}` : '',
      row.precondition ? `Precondition: ${row.precondition}` : '',
      ...steps.map((step, index) => `Step ${index + 1}: ${step}`),
      row.expected ? `Expected: ${row.expected}` : '',
    ].filter(Boolean).join('\n'),
  };
}

/** 接口用例只索引名称/方法/地址/集合路径/描述；headers/body/断言/脚本是大段 JSON 与代码，不进索引 */
const API_CASE_SOURCE_SELECT = `SELECT id, name, method, url, folder, description FROM api_cases`;

function toApiCaseSource(projectId: number, row: ApiCaseSourceRow): AiSourceDocument {
  return {
    projectId,
    sourceType: 'api_case',
    sourceId: row.id,
    title: row.name,
    content: [
      `API case: ${row.name}`,
      row.method ? `Method: ${row.method}` : '',
      row.url ? `URL: ${row.url}` : '',
      row.folder ? `Folder: ${row.folder}` : '',
      row.description || '',
    ].filter(Boolean).join('\n'),
  };
}

const ANALYSIS_SOURCE_SELECT = `SELECT a.id, a.code, a.analysis_type, a.category, a.content_json,
      p.id AS point_id, p.title AS point_title, r.name AS requirement_name
   FROM requirement_point_ai_analysis a
   JOIN requirement_points p ON p.id = a.requirement_point_id
   JOIN requirements r ON r.id = a.requirement_id`;

function toAnalysisSource(projectId: number, row: AnalysisSourceRow): AiSourceDocument {
  return {
    projectId,
    sourceType: 'requirement_point_analysis',
    sourceId: Number(row.point_id),
    title: `${row.code} ${row.point_title}`,
    content: [
      `Code: ${row.code}`,
      `Type: ${row.analysis_type}`,
      `Category: ${row.category}`,
      `Requirement: ${row.requirement_name}`,
      `Requirement point: ${row.point_title}`,
      `Analysis: ${row.content_json}`,
    ].join('\n'),
  };
}

export async function listProjectKnowledgeSources(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectKnowledgeSources> {
  const requirements = await database.all<RequirementSourceRow>(
    `SELECT id, name, version, description, raw_content FROM requirements WHERE project_id = ?`,
    [projectId],
  );
  const points = await database.all<RequirementPointSourceRow>(
    `${REQUIREMENT_POINT_SOURCE_SELECT} WHERE r.project_id = ?`,
    [projectId],
  );
  const analyses = await database.all<AnalysisSourceRow>(
    `${ANALYSIS_SOURCE_SELECT} WHERE a.project_id = ? AND a.status = 'completed'`,
    [projectId],
  );
  const cases = await database.all<CaseSourceRow>(
    `${CASE_SOURCE_SELECT} WHERE c.project_id = ? AND c.deleted_at IS NULL`,
    [projectId],
  );
  const apiCases = await database.all<ApiCaseSourceRow>(
    `${API_CASE_SOURCE_SELECT} WHERE project_id = ?`,
    [projectId],
  );
  return {
    requirement: requirements.map((row) => toRequirementSource(projectId, row)),
    requirement_point: points.map((row) => toRequirementPointSource(projectId, row)),
    requirement_point_analysis: analyses.map((row) => toAnalysisSource(projectId, row)),
    case: cases.map((row) => toCaseSource(projectId, row)),
    api_case: apiCases.map((row) => toApiCaseSource(projectId, row)),
  };
}

/** 读取单个知识源；源已不存在（用例被删、分析结果不再完成）返回 null，由调用方清理其分块。 */
export async function findKnowledgeSource(
  projectId: number,
  sourceType: SourceType,
  sourceId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AiSourceDocument | null> {
  switch (sourceType) {
    case 'requirement': {
      const row = await database.get<RequirementSourceRow>(
        `SELECT id, name, version, description, raw_content FROM requirements WHERE id = ? AND project_id = ?`,
        [sourceId, projectId],
      );
      return row ? toRequirementSource(projectId, row) : null;
    }
    case 'requirement_point': {
      const row = await database.get<RequirementPointSourceRow>(
        `${REQUIREMENT_POINT_SOURCE_SELECT} WHERE p.id = ? AND r.project_id = ?`,
        [sourceId, projectId],
      );
      return row ? toRequirementPointSource(projectId, row) : null;
    }
    case 'case': {
      const row = await database.get<CaseSourceRow>(
        `${CASE_SOURCE_SELECT} WHERE c.id = ? AND c.project_id = ? AND c.deleted_at IS NULL`,
        [sourceId, projectId],
      );
      return row ? toCaseSource(projectId, row) : null;
    }
    case 'api_case': {
      const row = await database.get<ApiCaseSourceRow>(
        `${API_CASE_SOURCE_SELECT} WHERE id = ? AND project_id = ?`,
        [sourceId, projectId],
      );
      return row ? toApiCaseSource(projectId, row) : null;
    }
    case 'requirement_point_analysis': {
      const row = await database.get<AnalysisSourceRow>(
        `${ANALYSIS_SOURCE_SELECT} WHERE a.requirement_point_id = ? AND a.project_id = ? AND a.status = 'completed'`,
        [sourceId, projectId],
      );
      return row ? toAnalysisSource(projectId, row) : null;
    }
    default:
      return null;
  }
}

export async function listAnalysisKnowledgeSources(
  projectId: number,
  pointId?: number,
  database: AsyncQueryable = asyncDb,
): Promise<AiSourceDocument[]> {
  const filter = pointId === undefined ? '' : ' AND a.requirement_point_id = ?';
  const rows = await database.all<AnalysisSourceRow>(
    `${ANALYSIS_SOURCE_SELECT} WHERE a.project_id = ? AND a.status = 'completed'${filter}`,
    pointId === undefined ? [projectId] : [projectId, pointId],
  );
  return rows.map((row) => toAnalysisSource(projectId, row));
}

export async function upsertAiChunk(input: AiChunkInsert, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `INSERT INTO ai_chunks (project_id, source_type, source_id, source_key, title, content, chunk_index, content_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_key) DO UPDATE SET
       project_id = excluded.project_id,
       title = excluded.title,
       content = excluded.content,
       content_hash = excluded.content_hash,
       embedding = CASE WHEN ai_chunks.content_hash = excluded.content_hash THEN ai_chunks.embedding ELSE NULL END,
       embedding_vec = CASE WHEN ai_chunks.content_hash = excluded.content_hash THEN ai_chunks.embedding_vec ELSE NULL END,
       embedding_model = CASE WHEN ai_chunks.content_hash = excluded.content_hash THEN ai_chunks.embedding_model ELSE NULL END,
       embedding_status = CASE WHEN ai_chunks.content_hash = excluded.content_hash THEN ai_chunks.embedding_status ELSE 'pending' END,
       embedding_error = CASE WHEN ai_chunks.content_hash = excluded.content_hash THEN ai_chunks.embedding_error ELSE NULL END,
       updated_at = datetime('now','localtime')`,
    [input.projectId, input.sourceType, input.sourceId, input.sourceKey, input.title, input.content, input.chunkIndex, input.contentHash],
  );
}

export interface AiChunkDeleteScope {
  sourceId?: number;
  keepSourceIds?: readonly number[];
  keepKeys?: readonly string[];
}

export async function deleteAiChunks(
  projectId: number,
  sourceType: SourceType,
  scope: AiChunkDeleteScope = {},
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const where = ['project_id = ?', 'source_type = ?'];
  const params: SqlParam[] = [projectId, sourceType];
  if (scope.sourceId !== undefined) {
    where.push('source_id = ?');
    params.push(scope.sourceId);
  }
  if (scope.keepKeys?.length) {
    where.push(`source_key NOT IN (${scope.keepKeys.map(() => '?').join(',')})`);
    params.push(...scope.keepKeys);
  } else if (scope.keepSourceIds?.length) {
    where.push(`source_id NOT IN (${scope.keepSourceIds.map(() => '?').join(',')})`);
    params.push(...scope.keepSourceIds);
  }
  const result = await database.run(`DELETE FROM ai_chunks WHERE ${where.join(' AND ')}`, params);
  return Number(result.changes);
}

export async function listAiChunkFingerprints(
  projectId: number,
  sourceType: SourceType,
  sourceId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AiChunkFingerprintRow[]> {
  // 必须带 project_id：否则用不上 idx_ai_chunks_lookup，退化为全表扫描（实测 4796 分块 67ms）
  return database.all<AiChunkFingerprintRow>(
    `SELECT source_key, content_hash, title FROM ai_chunks WHERE project_id = ? AND source_type = ? AND source_id = ?`,
    [projectId, sourceType, sourceId],
  );
}

export async function listProjectAiChunkFingerprints(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectAiChunkFingerprintRow[]> {
  return database.all<ProjectAiChunkFingerprintRow>(
    `SELECT source_type, source_id, source_key, content_hash, title FROM ai_chunks WHERE project_id = ?`,
    [projectId],
  );
}

export async function countProjectAiChunks(projectId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ count: number }>(`SELECT COUNT(*) AS count FROM ai_chunks WHERE project_id = ?`, [projectId]);
  return Number(row?.count || 0);
}

export async function hasProjectAiChunks(projectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM ai_chunks WHERE project_id = ? LIMIT 1`, [projectId]));
}

export async function listDirtyAiSources(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ source_type: SourceType; source_id: number }>> {
  return database.all<{ source_type: SourceType; source_id: number }>(
    `SELECT source_type, source_id FROM ai_chunk_dirty WHERE project_id = ? LIMIT ?`,
    [projectId, limit],
  );
}

export async function deleteDirtyAiSource(
  projectId: number,
  sourceType: SourceType,
  sourceId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `DELETE FROM ai_chunk_dirty WHERE project_id = ? AND source_type = ? AND source_id = ?`,
    [projectId, sourceType, sourceId],
  );
}

const INDEXED_CHUNK_COLUMNS = `id, source_type, source_id, title, content, content_hash, embedding, embedding_vec, embedding_model, embedding_status`;

export async function listProjectIndexedChunks(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<IndexedAiChunkRow[]> {
  return database.all<IndexedAiChunkRow>(
    `SELECT ${INDEXED_CHUNK_COLUMNS} FROM ai_chunks WHERE project_id = ? ORDER BY source_type, source_id, chunk_index`,
    [projectId],
  );
}

export async function findIndexedAiChunk(id: number, database: AsyncQueryable = asyncDb): Promise<IndexedAiChunkRow | undefined> {
  return database.get<IndexedAiChunkRow>(`SELECT ${INDEXED_CHUNK_COLUMNS} FROM ai_chunks WHERE id = ?`, [id]);
}

export async function listProjectAiChunkMetas(projectId: number, database: AsyncQueryable = asyncDb): Promise<AiChunkMetaRow[]> {
  return database.all<AiChunkMetaRow>(
    `SELECT id, title, content_hash, embedding_model, embedding_status
     FROM ai_chunks WHERE project_id = ?`,
    [projectId],
  );
}

export interface EndpointKnowledgeSourceIds {
  cases: number[];
  points: number[];
  requirements: number[];
}

/** 端隔离的允许集合：用例按 case_endpoints，需求点按「点级端 → 文档端」兜底。 */
export async function listEndpointKnowledgeSourceIds(
  projectId: number,
  endpointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<EndpointKnowledgeSourceIds> {
  const cases = await database.all<{ id: number }>(
    `SELECT c.id FROM cases c
     WHERE c.project_id = ? AND c.deleted_at IS NULL
       AND (NOT EXISTS (SELECT 1 FROM case_endpoints ce WHERE ce.case_id = c.id)
         OR EXISTS (SELECT 1 FROM case_endpoints ce WHERE ce.case_id = c.id AND ce.endpoint_id = ?))`,
    [projectId, endpointId],
  );
  const points = await database.all<{ id: number }>(
    `SELECT p.id FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
     WHERE r.project_id = ?
       AND (COALESCE(p.endpoint_id, r.endpoint_id) IS NULL OR COALESCE(p.endpoint_id, r.endpoint_id) = ?)`,
    [projectId, endpointId],
  );
  const requirements = await database.all<{ id: number }>(
    `SELECT id FROM requirements WHERE project_id = ? AND (endpoint_id IS NULL OR endpoint_id = ?)`,
    [projectId, endpointId],
  );
  return {
    cases: cases.map((row) => Number(row.id)),
    points: points.map((row) => Number(row.id)),
    requirements: requirements.map((row) => Number(row.id)),
  };
}
