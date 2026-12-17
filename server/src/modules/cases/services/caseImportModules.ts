/** 用例导入的模块解析与项目上下文预载。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { buildCaseSimilarityIndex, type CaseSimilarityIndex } from './caseSimilarity.js';
import {
  findMaxModuleSort,
  findModuleByParentAndName,
  insertModule,
  listProjectModuleBriefRows,
} from '../../modtree/public.js';
import {
  listImportCaseRows,
  listImportEndpointRows,
  listImportRequirementPointRows,
} from '../repositories/caseImport.js';
import { toHalfWidth } from '../../../lib/importNormalize.js';
import { normalizeModulePath } from './caseImportParsing.js';

export async function findOrCreateModule(
  projectId: number,
  name: string,
  parentId: number | null,
  database: AsyncQueryable = asyncDb,
  createdOut?: number[],
): Promise<number> {
  const found = await findModuleByParentAndName(projectId, parentId, name, database);
  if (found) return found.id;
  const maxSort = await findMaxModuleSort(projectId, parentId, database);
  const id = await insertModule({ projectId, name, code: '', sort: maxSort + 1, parentId }, database);
  createdOut?.push(id);
  return id;
}

export async function resolveModuleId(
  projectId: number,
  moduleName?: string,
  moduleHint?: string,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  const path = normalizeModulePath(moduleName || moduleHint);
  if (!path) return null;
  let parentId: number | null = null;
  for (const level of path.split('/')) parentId = await findOrCreateModule(projectId, level, parentId, database);
  return parentId;
}

/* -------------------------------------------------------------- 校验管线 */

export interface DbContext {
  caseByExternal: Map<string, number>;
  caseByTitleModule: Map<string, number>;
  moduleByKey: Map<string, number>;
  endpointIds: Map<string, number>;
  requirementPoints: Array<{ id: number; title: string }>;
  /** 库内用例内容相似度指纹；null（测试注入的上下文未携带）时跳过相似度标记 */
  similarIndex: CaseSimilarityIndex | null;
}

/** 预载项目内的用例 / 模块 / 端 / 需求点，逐行校验不再打库（大文件从 O(N) 查询降为 5 次查询） */
export async function loadDbContext(projectId: number): Promise<DbContext> {
  const caseByExternal = new Map<string, number>();
  const caseByTitleModule = new Map<string, number>();
  for (const row of await listImportCaseRows(projectId)) {
    const external = String(row.external_id ?? '').trim();
    if (external && !caseByExternal.has(external)) caseByExternal.set(external, Number(row.id));
    const key = `${String(row.title ?? '').trim()}\u0000${row.module_id ?? ''}`;
    if (!caseByTitleModule.has(key)) caseByTitleModule.set(key, Number(row.id));
  }
  const moduleByKey = new Map<string, number>();
  for (const row of await listProjectModuleBriefRows(projectId)) {
    moduleByKey.set(`${row.parent_id ?? ''}|${String(row.name).trim()}`, Number(row.id));
  }
  const endpointIds = new Map<string, number>();
  for (const row of await listImportEndpointRows(projectId)) {
    const key = String(row.name ?? '').trim().toLowerCase();
    if (key && !endpointIds.has(key)) endpointIds.set(key, Number(row.id));
  }
  const requirementPoints = await listImportRequirementPointRows(projectId);
  return { caseByExternal, caseByTitleModule, moduleByKey, endpointIds, requirementPoints, similarIndex: await buildCaseSimilarityIndex(asyncDb, projectId) };
}

export async function resolveOrCreateModule(
  projectId: number,
  path: string,
  moduleByKey: Map<string, number>,
  createdOut: number[],
  database: AsyncQueryable,
): Promise<number | null> {
  if (!path) return null;
  let parentId: number | null = null;
  for (const level of path.split('/')) {
    const key = `${parentId ?? ''}|${level}`;
    const hit = moduleByKey.get(key);
    if (hit !== undefined) {
      parentId = hit;
      continue;
    }
    parentId = await findOrCreateModule(projectId, level, parentId, database, createdOut);
    moduleByKey.set(key, parentId);
  }
  return parentId;
}

export function matchEndpoints(endpointIds: Map<string, number>, names: string[]): { ids: number[]; unmatched: string[] } {
  const ids: number[] = [];
  const unmatched: string[] = [];
  for (const name of names) {
    const id = endpointIds.get(name.trim().toLowerCase());
    if (id) ids.push(id);
    else unmatched.push(name);
  }
  return { ids: [...new Set(ids)], unmatched };
}

/** 需求点受控匹配（token 级）：按 ,，、;;/空白 拆分并剥掉首尾括号引号后逐个匹配，编号精确 > 标题精确 > 归一化唯一；歧义与未命中都不落链 */
export function matchRequirementRefs(
  text: string,
  points: Array<{ id: number; code?: string | null; title: string }>
): { ids: number[]; unresolved: string[] } {
  const unwrap = (token: string) =>
    token.replace(/^[\s[（(【"'「『]+/, '').replace(/[\s）)】"'」』\]]+$/, '').trim();
  const tokens = String(text ?? '')
    .split(/[,，、;；/\s]+/)
    .map(unwrap)
    .filter(Boolean);
  if (!tokens.length || !points.length) return { ids: [], unresolved: [] };
  const normalize = (value: string) => toHalfWidth(String(value ?? '')).toLowerCase().replace(/\s+/g, '');
  /** 单引用三级匹配：编号精确 > 标题精确 > 归一化唯一；命中 0 个或歧义都返回 null */
  const matchOne = (token: string): number | null => {
    const wanted = normalize(token);
    const byCode = points.filter((point) => point.code && normalize(point.code) === wanted);
    if (byCode.length === 1) return byCode[0].id;
    if (byCode.length > 1) return null;
    const byTitle = points.filter((point) => String(point.title ?? '').trim() === token);
    if (byTitle.length === 1) return byTitle[0].id;
    if (byTitle.length > 1) return null;
    const fuzzy = points.filter((point) => normalize(point.title) === wanted);
    return fuzzy.length === 1 ? fuzzy[0].id : null;
  };
  const ids = new Set<number>();
  const unresolved = new Set<string>();
  for (const token of tokens) {
    const id = matchOne(token);
    if (id) ids.add(id);
    else unresolved.add(token);
  }
  // 整串回退：标题/编号本身含空白（如「login flow」）会被逐 token 拆散，全部未命中时按原文整串再试一次
  if (!ids.size && unresolved.size && tokens.length > 1) {
    const whole = matchOne(unwrap(String(text ?? '').trim()));
    if (whole) return { ids: [whole], unresolved: [] };
  }
  return { ids: [...ids], unresolved: [...unresolved] };
}

