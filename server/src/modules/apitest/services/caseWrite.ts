/**
 * 接口用例/定义共享写入服务（REST 路由与 MCP 写工具的单一事实源）。
 * 从 routes/apitest.ts 与 routes/apitestDefinitions.ts 抽出核心写入逻辑，避免两套校验/事务。
 * 定义契约指纹 definitionContentHash 复用迁移 124 单一来源，禁止另立算法。
 *
 * 三条纪律：
 * - database 注入：全部导出函数带 database 尾参（默认全局单例），MCP 侧传 ctx.database，
 *   避免「鉴权在注入库、写入在全局库」的分裂脑；
 * - 项目归属校验：写入前校验资源归属本项目（IDOR 收口，REST 与 MCP 同时受益）；
 * - partial 语义：updateApiCase 支持部分更新（MCP 只传要改的字段），REST 全量提交走 partial=false，
 *   两者共用同一归一逻辑。
 */
import { asyncDb, now } from '../../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import { definitionContentHash } from '../../../db/migrations/124-api-definition-sync.js';
import { logAuditAsync } from '../../platform/public.js';
import {
  apiCaseNameExists,
  findApiCaseById,
  findApiDefinitionByMethodPath,
  findApiDefinitionById,
  findApiDefinitionContract,
  findApiDefinitionForLink,
  insertApiCase,
  insertApiCaseFolder,
  insertApiDefinition,
  insertSpawnedApiCase,
  reactivateApiDefinition,
  updateApiCaseById,
  updateApiCaseFromDefinition,
  updateApiDefinitionRow,
} from '../repositories/cases.js';

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'] as const;
const BODY_TYPES = ['none', 'json', 'text', 'xml', 'html', 'form', 'multipart'] as const;

export class ApiWriteError extends Error {
  /**
   * @param detail 可回带的结构化信息（如查重命中的既有定义 ID），路由据此拼装响应体；
   *   只有服务层持有归一后的查询条件，路由不要用原始请求体重新查一遍。
   */
  constructor(message: string, public code: string = 'invalid_input', public detail: { definitionId?: number } = {}) {
    super(message);
    this.name = 'ApiWriteError';
  }
}

/** 显式传值判定：undefined/null 一律视为「未传」（清空字段请传空串）。 */
function provided(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/* ---------- 校验与归一 ---------- */

/**
 * 请求方法归一：白名单外**报错**而非静默回落为 GET——
 * 静默回落会把 PROPFIND 等自定义方法改成 GET，改变请求语义（D6）。
 */
export function normalizeMethod(raw: unknown): string {
  const method = String(raw || 'GET').trim().toUpperCase();
  if ((METHODS as readonly string[]).includes(method)) return method;
  throw new ApiWriteError(`请求方法无效：${method}（支持 ${METHODS.join(' / ')}）`);
}

export function normalizePath(raw: unknown): string {
  const path = String(raw || '/').trim();
  if (!path) return '/';
  return path.startsWith('/') ? path : `/${path}`;
}

export function normalizeFolder(raw: unknown): string {
  return String(raw || '').split('/').map((segment) => segment.trim()).filter(Boolean).join('/');
}

function normalizeHeaders(raw: unknown): string {
  if (raw === undefined || raw === null || String(raw).trim() === '') return '[]';
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) throw new ApiWriteError('headers 必须是数组');
    return JSON.stringify(parsed);
  } catch (error) {
    if (error instanceof ApiWriteError) throw error;
    throw new ApiWriteError('headers 必须是合法 JSON 数组');
  }
}

/** 库里存 JSON 字符串的数组列（assertions/headers）解析回数组；非法值回落空数组。 */
function parseJsonArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * 请求体类型归一：白名单外**报错**而非静默回落——
 * 静默回落会把「urlencoded 等非标准取值」改成 none，导致请求体被静默丢弃（D6）。
 */
function normalizeBodyType(raw: unknown): string {
  const type = String(raw || 'none');
  if ((BODY_TYPES as readonly string[]).includes(type)) return type;
  throw new ApiWriteError(`请求体类型无效：${type}（支持 ${BODY_TYPES.join(' / ')}）`);
}

export interface ApiCaseInput {
  name?: unknown;
  method?: unknown;
  url?: unknown;
  headers?: unknown;
  body?: unknown;
  body_type?: unknown;
  assertions?: unknown;
  scripts?: unknown;
  description?: unknown;
  folder?: unknown;
  definition_id?: unknown;
}

export interface NormalizedApiCase {
  name: string;
  method: string;
  url: string;
  headers: string;
  body: string;
  body_type: string;
  assertions: string;
  scripts: string;
  description: string;
  folder: string;
  definition_id: number | null;
}

/** 校验 + 归一接口用例载荷；失败抛 ApiWriteError。 */
export function normalizeApiCaseInput(input: ApiCaseInput): NormalizedApiCase {
  const name = String(input.name || '').trim();
  const url = String(input.url || '').trim();
  if (!name) throw new ApiWriteError('接口用例名称必填');
  if (!url) throw new ApiWriteError('请求地址必填');
  if (Buffer.byteLength(String(input.body || ''), 'utf8') > 2 * 1024 * 1024) throw new ApiWriteError('请求体过大（上限 2MB）');
  // 挂接目标 ID 必须是正整数：NaN 会被 SQLite 当 NULL 静默丢掉挂接，这里提前报错
  let definitionId: number | null = null;
  if (provided(input.definition_id) && String(input.definition_id).trim() !== '') {
    definitionId = Number(input.definition_id);
    if (!Number.isInteger(definitionId) || definitionId <= 0) throw new ApiWriteError('接口定义 ID 无效');
  }
  return {
    name: name.slice(0, 500),
    method: normalizeMethod(input.method),
    url,
    headers: normalizeHeaders(input.headers),
    body: String(input.body || ''),
    body_type: normalizeBodyType(input.body_type),
    assertions: JSON.stringify(Array.isArray(input.assertions) ? input.assertions.slice(0, 20) : []),
    scripts: String(input.scripts || ''),
    description: String(input.description || ''),
    folder: normalizeFolder(input.folder),
    definition_id: definitionId,
  };
}

export interface ApiDefinitionInput {
  name?: unknown;
  method?: unknown;
  path?: unknown;
  folder?: unknown;
  headers?: unknown;
  body?: unknown;
  body_type?: unknown;
  response_definition?: unknown;
  description?: unknown;
}

export interface NormalizedApiDefinition {
  name: string;
  method: string;
  path: string;
  folder: string;
  headers: string;
  body: string;
  body_type: string;
  response_definition: string;
  description: string;
}

/** 校验 + 归一接口定义载荷；失败抛 ApiWriteError。 */
export function normalizeApiDefinitionInput(input: ApiDefinitionInput): NormalizedApiDefinition {
  const name = String(input.name || '').trim();
  if (!name) throw new ApiWriteError('接口名称必填');
  if (Buffer.byteLength(String(input.body || ''), 'utf8') > 2 * 1024 * 1024) throw new ApiWriteError('请求体过大（上限 2MB）');
  return {
    name: name.slice(0, 500),
    method: normalizeMethod(input.method),
    path: normalizePath(input.path),
    folder: normalizeFolder(input.folder),
    headers: normalizeHeaders(input.headers),
    body: String(input.body || ''),
    body_type: normalizeBodyType(input.body_type),
    response_definition: String(input.response_definition || ''),
    description: String(input.description || ''),
  };
}

/* ---------- 接口用例 CRUD ---------- */

/** 写入后的回查兜底：正常路径必然存在，缺失说明数据被并发删除。 */
function requireApiCase(row: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!row) throw new ApiWriteError('接口用例不存在', 'case_not_found');
  return row;
}

function requireApiDefinition(row: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!row) throw new ApiWriteError('接口定义不存在', 'definition_not_found');
  return row;
}

export async function apiCaseById(id: number, database: AsyncQueryable = asyncDb): Promise<Record<string, unknown> | undefined> {
  return findApiCaseById(id, database);
}

/**
 * 创建接口用例：definition_id 挂接时回填 definition_hash（进同步链）。
 * 挂接的定义必须是本项目的 active 定义（软删定义挂接会产出永远无法同步的死数据）。
 */
export async function createApiCase(projectId: number, input: ApiCaseInput, actorName: string, database: AsyncQueryable = asyncDb): Promise<Record<string, unknown>> {
  const normalized = normalizeApiCaseInput(input);
  let definitionHash = '';
  if (normalized.definition_id) {
    const definition = await findApiDefinitionForLink(normalized.definition_id, projectId, database);
    if (!definition) throw new ApiWriteError('接口定义不存在或不属于当前项目', 'definition_not_found');
    if (definition.status && definition.status !== 'active') throw new ApiWriteError('接口定义已删除，无法挂接', 'definition_retired');
    definitionHash = definitionContentHash(definition as any);
  }
  const id = await insertApiCase(projectId, normalized, definitionHash, database);
  await logAuditAsync(actorName, 'api_case_create', `case:${id}`, normalized.name, database);
  return requireApiCase(await apiCaseById(id, database));
}

/**
 * 更新接口用例：
 * - partial=true（MCP 语义）：未传（含 null）的字段保持原值；
 * - partial=false（REST 全量表单）：未传字段按归一默认值落库（与重构前一致）。
 * definition_hash 的重算规则：
 * - partial=false：每次编辑都按「定义当前 path + 提交的契约要素」重算（与重构前 PUT /cases/:id 同口径）；
 * - partial=true：仅当显式传了 method/headers/body_type/body 时才重算；只改名称/描述等
 *   实例化资产时保持快照不动（否则会用定义新路径 + 用例旧要素算出混合指纹，把 stale 洗成已同步）。
 */
export async function updateApiCase(
  id: number,
  input: ApiCaseInput,
  actorName: string,
  options: { partial?: boolean; database?: AsyncQueryable } = {},
): Promise<Record<string, unknown>> {
  const database = options.database || asyncDb;
  const partial = options.partial === true;
  const existing = await apiCaseById(id, database);
  if (!existing) throw new ApiWriteError('接口用例不存在', 'case_not_found');
  // 归属校验（IDOR 收口）：更新只能发生在用例所属项目内
  const existingProjectId = Number(existing.project_id);
  const normalized = partial
    ? normalizeApiCasePatch(input, existing)
    : normalizeApiCaseInput(input);
  const linkedId = (existing.definition_id as number | null) ?? null;
  // 指纹只在「契约要素」被动过时重算：MCP 只改名称/描述这类实例化资产时不动快照，
  // 否则会用定义的新路径 + 用例的旧要素算出一个混合指纹，把本应 stale 的用例洗成已同步。
  // REST 全量表单（partial=false）沿用重构前口径：每次编辑都重算。
  const touchesContract = !partial || (['method', 'headers', 'body_type', 'body'] as const)
    .some((key) => provided(input[key]));
  let nextHash: string | null = null;
  if (linkedId && touchesContract) {
    const definition = await findApiDefinitionContract(linkedId, database);
    if (definition) {
      nextHash = definitionContentHash({
        method: normalized.method, path: definition.path,
        headers: normalized.headers, body_type: normalized.body_type, body: normalized.body,
      } as any);
    }
  }
  await updateApiCaseById(id, existingProjectId, normalized, nextHash, now(), database);
  await logAuditAsync(actorName, 'api_case_update', `case:${id}`, normalized.name, database);
  return requireApiCase(await apiCaseById(id, database));
}

/**
 * 部分更新归一（MCP 语义）：只处理用户显式传入的字段，未传（含 null）的字段沿用既有原值。
 * 既有的非法 method/body_type 原样保留——存量数据不应因此无法编辑（归一只约束新输入）。
 */
function normalizeApiCasePatch(input: ApiCaseInput, existing: Record<string, unknown>): NormalizedApiCase {
  const pick = (explicit: unknown, fallback: unknown) => (provided(explicit) ? explicit : fallback);
  const name = String(pick(input.name, existing.name) || '').trim();
  const url = String(pick(input.url, existing.url) || '').trim();
  if (!name) throw new ApiWriteError('接口用例名称必填');
  if (!url) throw new ApiWriteError('请求地址必填');
  const body = String(pick(input.body, existing.body) || '');
  if (Buffer.byteLength(body, 'utf8') > 2 * 1024 * 1024) throw new ApiWriteError('请求体过大（上限 2MB）');
  return {
    name: name.slice(0, 500),
    method: provided(input.method) ? normalizeMethod(input.method) : String(existing.method || 'GET'),
    url,
    headers: provided(input.headers) ? normalizeHeaders(input.headers) : String(existing.headers || '[]'),
    body,
    body_type: provided(input.body_type) ? normalizeBodyType(input.body_type) : String(existing.body_type || 'none'),
    assertions: JSON.stringify(provided(input.assertions)
      ? (Array.isArray(input.assertions) ? input.assertions.slice(0, 20) : [])
      : parseJsonArray(existing.assertions)),
    scripts: String(pick(input.scripts, existing.scripts) || ''),
    description: String(pick(input.description, existing.description) || ''),
    folder: provided(input.folder) ? normalizeFolder(input.folder) : String(existing.folder || ''),
    // 部分更新不改挂接关系，回填当前值使返回值语义自洽（update 不写这一列）
    definition_id: existing.definition_id != null ? Number(existing.definition_id) : null,
  };
}

/* ---------- 接口定义 CRUD ---------- */

export async function apiDefinitionById(id: number, database: AsyncQueryable = asyncDb): Promise<Record<string, unknown> | undefined> {
  return findApiDefinitionById(id, database);
}

/**
 * 定义存在性 + 项目归属校验（不含 active 约束：软删定义仍允许编辑，与重构前一致）。
 */
async function ensureDefinitionExists(id: number, projectId: number, database: AsyncQueryable): Promise<Record<string, unknown>> {
  const definition = await apiDefinitionById(id, database);
  if (!definition || Number(definition.project_id) !== projectId) {
    throw new ApiWriteError('接口定义不存在或无权访问', 'definition_not_found');
  }
  return definition;
}

/** 定义必须 active（派生/同步场景用）。 */
async function ensureDefinitionActive(id: number, projectId: number, database: AsyncQueryable, retiredMessage: string): Promise<Record<string, unknown>> {
  const definition = await ensureDefinitionExists(id, projectId, database);
  if (definition.status !== 'active') throw new ApiWriteError(retiredMessage, 'definition_retired');
  return definition;
}

/**
 * 创建接口定义：method+path 项目内唯一（软删定义占唯一键 → 复用并激活该行）。
 * 复用口径与 OpenAPI 导入既有做法一致（导入遇到同 method+path 的 retired 行会重新激活）。
 */
export async function createApiDefinition(projectId: number, input: ApiDefinitionInput, actorName: string, database: AsyncDatabase = asyncDb): Promise<Record<string, unknown>> {
  const normalized = normalizeApiDefinitionInput(input);
  const duplicate = await findApiDefinitionByMethodPath(projectId, normalized.method, normalized.path, null, database);
  if (duplicate) {
    if (duplicate.status === 'active') {
      throw new ApiWriteError(
        `已存在同方法同路径的定义：${normalized.method} ${normalized.path}`,
        'duplicate_definition',
        { definitionId: duplicate.id },
      );
    }
    // 软删定义仍占唯一键：重新激活并按新内容覆盖（与 OpenAPI 导入既有口径一致）
    await database.tx(async (tx) => {
      await reactivateApiDefinition(duplicate.id, normalized, definitionContentHash(normalized as any), now(), tx);
      if (normalized.folder) {
        await insertApiCaseFolder(projectId, normalized.folder, tx);
      }
    });
    await logAuditAsync(actorName, 'api_definition_create', `api_definition:${duplicate.id}`, `创建接口定义 ${normalized.method} ${normalized.path}`, database);
    return requireApiDefinition(await apiDefinitionById(duplicate.id, database));
  }
  const id = await insertApiDefinition(projectId, normalized, definitionContentHash(normalized as any), database);
  if (normalized.folder) {
    await insertApiCaseFolder(projectId, normalized.folder, database);
  }
  await logAuditAsync(actorName, 'api_definition_create', `api_definition:${id}`, `创建接口定义 ${normalized.method} ${normalized.path}`, database);
  return requireApiDefinition(await apiDefinitionById(id, database));
}

/** 更新接口定义：method+path 查重（排除自身）、folder 注册表同步、content_hash 重算。 */
export async function updateApiDefinition(
  id: number,
  projectId: number,
  input: ApiDefinitionInput,
  actorName: string,
  database: AsyncDatabase = asyncDb,
): Promise<Record<string, unknown>> {
  const existing = await ensureDefinitionExists(id, projectId, database);
  const normalized = normalizeApiDefinitionInput({
    name: input.name ?? existing.name,
    method: input.method ?? existing.method,
    path: input.path ?? existing.path,
    folder: input.folder ?? existing.folder,
    headers: input.headers ?? existing.headers,
    body: input.body ?? existing.body,
    body_type: input.body_type ?? existing.body_type,
  });
  // 查重不带 status：软删定义仍占 UNIQUE(project_id, method, path)，命中任何行都要拒绝
  // （否则 UPDATE 撞唯一键会抛未捕获的 SQLite 异常）
  const duplicate = await findApiDefinitionByMethodPath(projectId, normalized.method, normalized.path, id, database);
  if (duplicate) {
    const retiredHint = duplicate.status === 'retired' ? '（该定义处于已删除状态）' : '';
    throw new ApiWriteError(
      `已存在同方法同路径的定义：${normalized.method} ${normalized.path}${retiredHint}`,
      'duplicate_definition',
      { definitionId: duplicate.id },
    );
  }
  const writeInput = {
    ...normalized,
    response_definition: String(input.response_definition ?? existing.response_definition ?? ''),
    description: String(input.description ?? existing.description ?? ''),
  };
  await database.tx(async (tx) => {
    if (normalized.folder && normalized.folder !== String(existing.folder || '')) {
      await insertApiCaseFolder(projectId, normalized.folder, tx);
    }
    await updateApiDefinitionRow(id, projectId, writeInput, definitionContentHash(normalized as any), now(), tx);
  });
  await logAuditAsync(actorName, 'api_definition_update', `api_definition:${id}`, `更新接口定义 ${normalized.method} ${normalized.path}`, database);
  return requireApiDefinition(await apiDefinitionById(id, database));
}

/* ---------- 定义 → 用例（spawn / sync） ---------- */

/** 从定义派生接口用例：拷贝请求要素 + 回填 definition_id/definition_hash，同名加序号。 */
export async function spawnApiCaseFromDefinition(
  definitionId: number,
  projectId: number,
  name: string | undefined,
  actorName: string,
  database: AsyncDatabase = asyncDb,
): Promise<Record<string, unknown>> {
  const definition = await ensureDefinitionActive(definitionId, projectId, database, '定义已删除，无法生成用例');
  const baseName = String(name || String(definition.name)).trim().slice(0, 500);
  let caseName = baseName;
  let seq = 1;
  while (await apiCaseNameExists(projectId, caseName, database)) {
    seq += 1;
    caseName = `${baseName}-${seq}`;
    if (seq > 999) throw new ApiWriteError('同名用例过多，请指定不同的用例名称', 'name_conflict');
  }
  const definitionHash = definitionContentHash(definition as any);
  const id = await insertSpawnedApiCase({
    projectId,
    name: caseName,
    method: String(definition.method),
    path: String(definition.path),
    headers: String(definition.headers),
    body: String(definition.body),
    bodyType: String(definition.body_type),
    description: `由接口定义「${String(definition.name)}」派生${definition.description ? `：${String(definition.description)}` : ''}`,
    definitionId,
    definitionHash,
    folder: String(definition.folder || ''),
  }, database);
  await logAuditAsync(actorName, 'api_case_spawn', `case:${id}`, `从定义 ${String(definition.name)} 生成接口用例 ${caseName}`, database);
  return requireApiCase(await apiCaseById(id, database));
}

/**
 * 定义 → 用例同步：覆盖 method/headers/body_type/body（契约要素），保留 url/name/assertions
 * （用例实例化资产）；definition_hash 刷新为定义当前指纹（出 stale 态）。
 */
export async function syncApiCaseFromDefinition(
  definitionId: number,
  projectId: number,
  caseId: number,
  actorName: string,
  database: AsyncDatabase = asyncDb,
): Promise<Record<string, unknown>> {
  const definition = await ensureDefinitionActive(definitionId, projectId, database, '定义已删除，无法同步用例');
  const target = await apiCaseById(caseId, database);
  if (!target || Number(target.project_id) !== projectId) throw new ApiWriteError('接口用例不存在或不在当前项目', 'case_not_found');
  if (Number(target.definition_id) !== definitionId) throw new ApiWriteError('该用例未挂接到此接口定义，无法同步', 'case_not_linked');
  if (!target.definition_hash) throw new ApiWriteError('该用例无定义快照，请重新「生成用例」建立关联后再同步', 'no_snapshot');
  const definitionHash = String(definition.content_hash || '') || definitionContentHash(definition as any);
  await updateApiCaseFromDefinition(caseId, projectId, {
    method: String(definition.method),
    headers: String(definition.headers),
    body: String(definition.body),
    bodyType: String(definition.body_type),
    definitionHash,
  }, database);
  await logAuditAsync(actorName, 'api_case_sync', `case:${caseId}`, `同步接口定义 ${String(definition.name)} → 用例 ${String(target.name)}（method/headers/body_type/body 已按定义覆盖）`, database);
  return requireApiCase(await apiCaseById(caseId, database));
}
