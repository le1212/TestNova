/** 接口定义库用例：定义读取、删除退役、引用关系、执行历史与 OpenAPI 导入。 */
import { asyncDb, now } from '../../../db.js';
import { definitionContentHash } from '../../../db/migrations/124-api-definition-sync.js';
import { logAudit } from '../../platform/public.js';
import { findApiDefinitionById, insertApiDefinition, listApiCaseFolderNames } from '../repositories/cases.js';
import {
  countApiCasesLinkedToDefinition,
  findApiDefinitionForImport,
  listApiCaseReferencesForDefinition,
  listApiCasesForDefinition,
  listApiDefinitionRows,
  listApiHistoryForDefinition,
  listApiScenariosForDefinitionReferences,
  retireApiDefinition,
  unlinkApiCasesFromDefinition,
  updateImportedApiDefinition,
  type ApiDefinitionListRow,
} from '../repositories/definitions.js';

/** 定义契约指纹（单一来源）：与迁移 124 回填共用同一算法，改动必须两处同步或收敛到一处。 */
export function computeDefinitionHash(def: { method: string; path: string; headers: string; body_type: string; body: string }): string {
  return definitionContentHash(def);
}

export async function getApiDefinition(id: number): Promise<ApiDefinitionListRow | undefined> {
  const row = await findApiDefinitionById(id);
  return row as ApiDefinitionListRow | undefined;
}

export async function listApiDefinitions(projectId: number, keyword: string) {
  const rows = await listApiDefinitionRows(projectId, keyword);
  const folders = await listApiCaseFolderNames(projectId);
  return { definitions: rows, folders };
}

/** 删除定义：用例保留但解除挂接，定义软删为 retired。 */
export async function retireApiDefinitionWithCases(
  definition: ApiDefinitionListRow,
  actorName: string,
): Promise<{ unlinked_cases: number }> {
  const linkedCases = await countApiCasesLinkedToDefinition(definition.id);
  await asyncDb.tx(async (tx) => {
    // ON DELETE SET NULL 生效：用例保留、引用回置，删除前显式置 NULL 保持语义清晰
    await unlinkApiCasesFromDefinition(definition.id, tx);
    await retireApiDefinition(definition.id, now(), tx);
  });
  logAudit(actorName, 'api_definition_delete', `api_definition:${definition.id}`,
    `删除接口定义 ${definition.method} ${definition.path}${linkedCases ? `（${linkedCases} 条用例保留为未挂接）` : ''}`);
  return { unlinked_cases: linkedCases };
}

export async function listApiDefinitionCases(definition: ApiDefinitionListRow) {
  const rows = await listApiCasesForDefinition(definition.project_id, definition.id);
  // 待同步判定单一来源：仅对持有快照（definition_hash 非空）的用例比对当前定义指纹
  const currentHash = definition.content_hash || computeDefinitionHash(definition);
  const cases = rows.map((row) => ({
    ...(row as Record<string, unknown>),
    sync_state: !(row as { definition_hash?: string }).definition_hash
      ? 'unknown'
      : (row as { definition_hash: string }).definition_hash === currentHash ? 'synced' : 'stale',
  }));
  return { cases, definition_hash: currentHash };
}

/** 从场景 source JSON 中递归收集 definition_id 引用（支持树形步骤：loop/condition 的 children 嵌套）。 */
export function collectDefinitionIds(node: unknown, acc: Set<number>, depth = 0): void {
  if (depth > 8 || !node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectDefinitionIds(item, acc, depth + 1);
    return;
  }
  const record = node as Record<string, unknown>;
  const definitionId = Number(record.definition_id);
  if (Number.isInteger(definitionId) && definitionId > 0) acc.add(definitionId);
  const children = record.children ?? record.steps;
  if (children !== undefined) collectDefinitionIds(children, acc, depth + 1);
}

export async function listApiDefinitionReferences(definition: ApiDefinitionListRow) {
  const cases = await listApiCaseReferencesForDefinition(definition.project_id, definition.id);
  const scenarioRows = await listApiScenariosForDefinitionReferences(definition.project_id);
  const scenarios: Array<{ id: number; name: string; updated_at: string }> = [];
  for (const row of scenarioRows) {
    let source: unknown;
    try { source = JSON.parse(row.source); } catch { continue; }
    const referenced = new Set<number>();
    collectDefinitionIds(source, referenced);
    if (referenced.has(definition.id)) scenarios.push({ id: row.id, name: row.name, updated_at: row.updated_at });
  }
  return { cases, scenarios };
}

export async function listApiDefinitionHistory(definition: ApiDefinitionListRow, limit: number) {
  const rows = await listApiHistoryForDefinition(definition.project_id, definition.id, limit);
  return { history: rows };
}

interface OpenApiOperation {
  summary?: string;
  operationId?: string;
  description?: string;
}

interface OpenApiPathItem {
  get?: OpenApiOperation;
  post?: OpenApiOperation;
  put?: OpenApiOperation;
  delete?: OpenApiOperation;
  patch?: OpenApiOperation;
  head?: OpenApiOperation;
  options?: OpenApiOperation;
}

/** 解析 OpenAPI3 / Swagger2 文本为候选定义列表（JSON 必收，YAML 交给调用方预转换）。 */
export function parseOpenApiDocument(raw: string): { definitions: Array<{ name: string; method: string; path: string; description: string }> } {
  let doc: { paths?: Record<string, OpenApiPathItem> };
  try {
    doc = JSON.parse(raw) as { paths?: Record<string, OpenApiPathItem> };
  } catch {
    throw new Error('文件不是合法 JSON（YAML 请先转换为 JSON 或使用支持 YAML 的导入入口）');
  }
  const paths = doc.paths || {};
  const definitions: Array<{ name: string; method: string; path: string; description: string }> = [];
  for (const [path, item] of Object.entries(paths)) {
    if (!item || typeof item !== 'object') continue;
    for (const method of ['get', 'post', 'put', 'delete', 'patch', 'head', 'options'] as const) {
      const operation = item[method];
      if (!operation || typeof operation !== 'object') continue;
      // 命名兜底链：summary → operationId → METHOD path（与 MeterSphere 对无名接口的处理一致，不丢接口）
      const name = String(operation.summary || operation.operationId || `${method.toUpperCase()} ${path}`).trim();
      definitions.push({ name, method: method.toUpperCase(), path, description: String(operation.description || '') });
    }
  }
  return { definitions };
}

export interface OpenApiImportResult {
  status: number;
  body: Record<string, unknown>;
}

/** 批量导入 OpenAPI/Swagger：同 method+path 复用既有行（含软删），overwrite 时刷新名称/描述。 */
export async function importOpenApiDefinitions(
  projectId: number,
  raw: string,
  overwrite: boolean,
  actorName: string,
): Promise<OpenApiImportResult> {
  let parsed: ReturnType<typeof parseOpenApiDocument>;
  try {
    parsed = parseOpenApiDocument(raw);
  } catch (error) {
    return { status: 400, body: { error: 'invalid_document', message: String(error instanceof Error ? error.message : error) } };
  }
  if (!parsed.definitions.length) {
    return { status: 400, body: { error: 'empty_document', message: '文档中未解析到任何接口操作（paths 为空或全部缺 summary/operationId）' } };
  }
  const counts = { created: 0, updated: 0, skipped: 0 };
  await asyncDb.tx(async (tx) => {
    for (const item of parsed.definitions) {
      const existing = await findApiDefinitionForImport(projectId, item.method, item.path, tx);
      if (existing) {
        if (overwrite || existing.status !== 'active') {
          // 软删行在 overwrite=false 下也复用激活（接口本体回来了），但名称仍按文档刷新
          await updateImportedApiDefinition(existing.id, { name: item.name, description: item.description, updatedAt: now() }, tx);
          counts.updated += 1;
        } else {
          counts.skipped += 1;
        }
        continue;
      }
      const hashInput = { method: item.method, path: item.path, headers: '[]', body_type: 'none', body: '' };
      await insertApiDefinition(projectId, {
        name: item.name,
        method: item.method,
        path: item.path,
        folder: '',
        headers: hashInput.headers,
        body: hashInput.body,
        body_type: hashInput.body_type,
        response_definition: '',
        description: item.description,
      }, computeDefinitionHash(hashInput), tx);
      counts.created += 1;
    }
  });
  logAudit(actorName, 'api_openapi_import', `project:${projectId}`,
    `OpenAPI 导入：新建 ${counts.created}、更新 ${counts.updated}、跳过 ${counts.skipped}、共解析 ${parsed.definitions.length} 个操作`);
  return {
    status: 200,
    body: { ...counts, total: parsed.definitions.length },
  };
}
