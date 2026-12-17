/**
 * 模块域数据访问：模块路径解析、模块树、合并与增删改的 SQL 与行映射。
 * 只包含 SQL 与行映射，不含业务规则与 HTTP 语义；每个函数最后一个参数可注入连接。
 *
 * 全部函数使用 AsyncQueryable；事务由调用方经 asyncDb.tx 开启并传入 tx。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ModuleBriefRow {
  id: number;
  name: string;
  code: string;
  parent_id: number | null;
}

export interface ModuleIdParentRow {
  id: number;
  parent_id: number | null;
}

export interface ModuleNameParentRow {
  id: number;
  name: string;
  parent_id: number | null;
}

export interface ModuleTreeRow {
  id: number;
  name: string;
  code: string | null;
  parent_id: number | null;
  sort: number;
  case_count: number;
}

/* ---------- 异步（modules 服务） ---------- */

/** AI 提示词模块目录：项目内模块 id/名称/父级，用于构造可读路径。 */
export async function listModuleCatalogRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; name: string; parent_id: number | null }>> {
  return database.all(
    `SELECT id, name, code, parent_id, sort FROM modules WHERE project_id = ? ORDER BY sort, id`,
    [projectId],
  );
}

/** 项目内模块简要行（id/名称/父级）：缺陷、MCP 上下文等只读投影的唯一实现。 */
const PROJECT_MODULE_BRIEF_ROWS_SQL = `SELECT id, name, parent_id FROM modules WHERE project_id = ? ORDER BY sort, id`;

export async function listProjectModuleBriefRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ModuleNameParentRow[]> {
  return database.all<ModuleNameParentRow>(PROJECT_MODULE_BRIEF_ROWS_SQL, [projectId]);
}

export async function findModuleInProject(
  moduleId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(`SELECT id FROM modules WHERE project_id = ? AND id = ?`, [projectId, moduleId]);
}

/** NULL 安全比较统一用 COALESCE：MySQL 不支持 `col IS ?`（SQLite 可用）。 */
export async function findModuleByParentAndName(
  projectId: number,
  parentId: number | null,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<ModuleBriefRow | undefined> {
  return database.get<ModuleBriefRow>(
    `SELECT id, name, code, parent_id FROM modules WHERE project_id = ? AND COALESCE(parent_id, 0) = COALESCE(?, 0) AND name COLLATE NOCASE = ? LIMIT 1`,
    [projectId, parentId, name],
  );
}

export async function findMaxModuleSort(
  projectId: number,
  parentId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ sort: number }>(
    `SELECT COALESCE(MAX(sort), 0) AS sort FROM modules WHERE project_id = ? AND COALESCE(parent_id, 0) = COALESCE(?, 0)`,
    [projectId, parentId],
  );
  return Number(row?.sort || 0);
}

export async function insertModule(
  input: { projectId: number; name: string; code: string; sort: number; parentId: number | null },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO modules (project_id, name, code, sort, parent_id) VALUES (?, ?, ?, ?, ?)`,
    [input.projectId, input.name, input.code, input.sort, input.parentId],
  );
  return Number(result.lastInsertRowid);
}

export async function findModuleBriefById(
  moduleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ModuleBriefRow | undefined> {
  return database.get<ModuleBriefRow>(`SELECT id, name, code, parent_id FROM modules WHERE id = ?`, [moduleId]);
}

/** 模块归属项目（不存在返回 undefined）；按 id 寻址的写入守卫共用。 */
export async function findModuleProjectId(
  moduleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number | undefined> {
  const row = await database.get<{ project_id: number | null }>(`SELECT project_id FROM modules WHERE id = ?`, [moduleId]);
  return row?.project_id == null ? undefined : Number(row.project_id);
}

const BUSINESS_DOMAIN_BY_ID_SQL = `SELECT id FROM business_domains WHERE id = ? AND project_id = ?`;

export async function findBusinessDomainById(
  domainId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(BUSINESS_DOMAIN_BY_ID_SQL, [domainId, projectId]);
}

export async function listModuleIdParents(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ModuleIdParentRow[]> {
  return database.all<ModuleIdParentRow>(`SELECT id, parent_id FROM modules WHERE project_id = ?`, [projectId]);
}

export async function moveCasesToModule(
  targetModuleId: number,
  sourceModuleId: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE cases SET module_id = ?, updated_at = ? WHERE module_id = ?`,
    [targetModuleId, updatedAt, sourceModuleId],
  );
  return Number(result.changes);
}

export async function updateModuleCode(
  moduleId: number,
  code: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE modules SET code = ? WHERE id = ?`, [code, moduleId]);
}

/** 模块树行：含每节点直接用例数（树形拼装在服务层完成）。 */
export async function listModuleTreeRows(projectId: number, database: AsyncQueryable = asyncDb): Promise<ModuleTreeRow[]> {
  return database.all<ModuleTreeRow>(
    `SELECT m.id, m.name, m.code, m.parent_id, m.sort,
       (SELECT COUNT(*) FROM cases c WHERE c.module_id = m.id AND c.deleted_at IS NULL) AS case_count
     FROM modules m WHERE m.project_id = ? ORDER BY m.sort, m.id`,
    [projectId],
  );
}

export async function moduleInUse(moduleId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM cases WHERE module_id = ? LIMIT 1`, [moduleId]));
}

export async function moduleHasChildren(moduleId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM modules WHERE parent_id = ? LIMIT 1`, [moduleId]));
}

export async function deleteModule(moduleId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM modules WHERE id = ?`, [moduleId]);
}

export async function updateModule(
  moduleId: number,
  input: { name: string; code: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE modules SET name = ?, code = ? WHERE id = ?`,
    [input.name, input.code, moduleId],
  );
  return Number(result.changes);
}
