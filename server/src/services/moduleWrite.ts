/**
 * 模块树读写服务：项目模块的创建、重命名与树形读取（REST 与 MCP 同源）。
 * 与既有 ensureModulePath / mergeModules 同属模块域；创建语义与原路由一致（父归属校验、排序追加、编码生成）。
 * SQL 全部位于 repositories/modules.ts。
 */
import { buildModuleCode } from '../modules/cases/public.js';
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import {
  findMaxModuleSort,
  findModuleInProject,
  insertModule,
  listModuleTreeRows,
  updateModule as updateModuleRow,
} from '../modules/modtree/public.js';

export class ModuleWriteError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '模块写入失败'));
    this.name = 'ModuleWriteError';
  }
}

export interface ModuleTreeNode {
  id: number;
  name: string;
  code: string | null;
  parent_id: number | null;
  sort: number;
  case_count: number;
  children: ModuleTreeNode[];
}

/** 模块树：含每节点直接用例数与子节点（客户端按树渲染/定位）。 */
export async function listModuleTree(database: AsyncQueryable = asyncDb, projectId: number): Promise<{ total: number; modules: ModuleTreeNode[] }> {
  const rows = await listModuleTreeRows(projectId, database);
  const byId = new Map<number, ModuleTreeNode>();
  for (const row of rows) {
    byId.set(Number(row.id), { ...row, id: Number(row.id), parent_id: row.parent_id == null ? null : Number(row.parent_id), sort: Number(row.sort), case_count: Number(row.case_count), children: [] });
  }
  const roots: ModuleTreeNode[] = [];
  for (const node of byId.values()) {
    if (node.parent_id != null && byId.has(node.parent_id)) byId.get(node.parent_id)!.children.push(node);
    else roots.push(node);
  }
  return { total: rows.length, modules: roots };
}

/** 新建模块：名称必填、父模块须同项目、同级排序追加、编码由名称生成。 */
export async function createModule(
  database: AsyncQueryable,
  projectId: number,
  input: { name?: unknown; code?: unknown; parent_id?: unknown },
): Promise<{ id: number }> {
  const name = String(input.name || '').trim();
  if (!name) {
    throw new ModuleWriteError(400, { error: '模块名称不能为空' });
  }
  const parentId = input.parent_id ? Number(input.parent_id) : null;
  if (parentId) {
    const parent = await findModuleInProject(parentId, projectId, database);
    if (!parent) {
      throw new ModuleWriteError(400, { error: '父模块不存在' });
    }
  }
  const sort = (await findMaxModuleSort(projectId, parentId, database)) + 1;
  const id = await insertModule({
    projectId,
    name,
    code: buildModuleCode(String(input.code || '').trim() || name),
    sort,
    parentId,
  }, database);
  return { id };
}

/** 重命名模块：名称必填，编码随名称重算（显式 code 优先）；不存在时 404。 */
export async function updateModule(
  database: AsyncQueryable,
  moduleId: number,
  input: { name?: unknown; code?: unknown },
): Promise<{ ok: true }> {
  const moduleName = typeof input.name === 'string' ? input.name.trim() : '';
  if (!moduleName) {
    throw new ModuleWriteError(400, { error: 'invalid_module', message: 'Module name is required' });
  }
  const changes = await updateModuleRow(moduleId, {
    name: moduleName,
    code: buildModuleCode(String(input.code || '').trim() || moduleName, moduleId),
  }, database);
  if (!changes) {
    throw new ModuleWriteError(404, { error: 'module_not_found', message: 'Module not found' });
  }
  return { ok: true };
}
