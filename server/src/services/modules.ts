/** 模块路径解析：为页面回填与 AI 写入提供同一套「复用已有节点、按需创建缺失节点」语义。 */
import { asyncDb, now } from '../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../db/async.js';
import { buildModuleCode } from '../modules/cases/public.js';
import {
  deleteModuleById,
} from '../modules/projects/index.js';
import {
  findMaxModuleSort,
  findModuleBriefById,
  findModuleByParentAndName,
  findModuleInProject,
  insertModule,
  listModuleIdParents,
  moveCasesToModule,
} from '../modules/modtree/public.js';

export interface ModulePathResult {
  module_id: number | null;
  /** 路径上各级模块节点（含复用与新建），顺序与输入一致。 */
  modules: Array<{ id: number; name: string; code: string; parent_id: number | null }>;
}

/** 解析模块名称路径（最多 3 级）；已有节点按名称复用（忽略大小写），只创建缺失节点。 */
export async function ensureModulePath(projectId: number, names: unknown[], database: AsyncDatabase = asyncDb): Promise<ModulePathResult> {
  const cleaned = names.map((name) => String(name || '').trim()).filter(Boolean).slice(0, 3);
  if (!cleaned.length) return { module_id: null, modules: [] };
  const modules = await database.tx(async (tx) => {
    const resolved: ModulePathResult['modules'] = [];
    let parentId: number | null = null;
    for (const name of cleaned) {
      const found = await findModuleByParentAndName(projectId, parentId, name, tx);
      let node = found;
      if (!node) {
        const sort = await findMaxModuleSort(projectId, parentId, tx) + 1;
        const moduleId = await insertModule(
          { projectId, name, code: buildModuleCode(name), sort, parentId },
          tx,
        );
        node = (await findModuleBriefById(moduleId, tx))!;
      }
      resolved.push(node);
      parentId = Number(node.id);
    }
    return resolved;
  });
  return { module_id: modules.length ? modules[modules.length - 1].id : null, modules };
}

/** 收集模块及其全部子孙模块的 ID（用于删除/合并时的批量操作）。 */
export async function collectModuleSubtree(projectId: number, rootId: number, database: AsyncQueryable = asyncDb): Promise<number[]> {
  const rows = await listModuleIdParents(projectId, database);
  const childrenOf = new Map<number, number[]>();
  for (const row of rows) {
    const parent = row.parent_id == null ? 0 : Number(row.parent_id);
    childrenOf.set(parent, [...(childrenOf.get(parent) || []), Number(row.id)]);
  }
  const out: number[] = [];
  const walk = (id: number) => {
    out.push(id);
    for (const child of childrenOf.get(id) || []) walk(child);
  };
  if (rows.some((row) => Number(row.id) === rootId)) walk(rootId);
  return out;
}

/**
 * 模块合并：源模块（含其子模块）下的全部用例并入目标模块，随后删除源模块子树。
 * 返回受影响的用例数与被删除的模块 ID。
 */
export async function mergeModules(projectId: number, sourceId: number, targetId: number, database: AsyncDatabase = asyncDb): Promise<{ moved_cases: number; removed_modules: number[] }> {
  if (Number(sourceId) === Number(targetId)) throw new Error('源模块与目标模块相同');
  if (!await findModuleInProject(sourceId, projectId, database)) throw new Error('源模块不存在或不属于当前项目');
  if (!await findModuleInProject(targetId, projectId, database)) throw new Error('目标模块不存在或不属于当前项目');
  const subtree = await collectModuleSubtree(projectId, sourceId, database);
  if (subtree.includes(targetId)) throw new Error('目标模块位于源模块的子树内，无法合并');
  let movedCases = 0;
  await database.tx(async (tx) => {
    for (const moduleId of subtree) {
      movedCases += await moveCasesToModule(targetId, moduleId, now(), tx);
      await deleteModuleById(moduleId, tx);
    }
  });
  return { moved_cases: movedCases, removed_modules: subtree };
}
