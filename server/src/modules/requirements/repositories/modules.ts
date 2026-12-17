/**
 * 需求分类 → 模块树的数据访问：统计/候选/建树排序/回填与审计。
 * 从 requirements 仓储拆出，模块建树与需求文档读取是两类变更原因。
 */
import { asyncDb } from '../../../db.js';
import { findMaxModuleSort } from '../../modtree/public.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type { CaseModuleCandidateRow, CategoryGroupRow, ProjectModuleRow } from './requirements.js';

export async function countModulesByProject(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM modules WHERE project_id = ?`,
    [projectId],
  );
  return Number(row?.c) || 0;
}

export async function listRequirementCategoryGroups(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CategoryGroupRow[]> {
  return database.all<CategoryGroupRow>(
    `SELECT p.endpoint_id, e.name AS endpoint_name, e.sort AS endpoint_sort, p.category, COUNT(*) AS point_count
       FROM requirement_points p
       JOIN requirements r ON r.id = p.requirement_id
       LEFT JOIN project_endpoints e ON e.id = p.endpoint_id
       WHERE r.project_id = ? AND COALESCE(TRIM(p.category), '') <> ''
       GROUP BY p.endpoint_id, p.category
       ORDER BY COALESCE(e.sort, 9999), p.endpoint_id, point_count DESC, p.category`,
    [projectId],
  );
}

export async function findModuleByParentAndName(
  projectId: number,
  parentId: number | null,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM modules WHERE project_id = ? AND COALESCE(parent_id, 0) = COALESCE(?, 0) AND name = ?`,
    [projectId, parentId, name],
  );
}

export async function nextModuleSort(
  projectId: number,
  parentId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  return (await findMaxModuleSort(projectId, parentId, database)) + 1;
}

export async function listProjectModuleRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectModuleRow[]> {
  return database.all<ProjectModuleRow>(
    `SELECT m.id, m.name, parent.name AS parent_name
       FROM modules m LEFT JOIN modules parent ON parent.id = m.parent_id
       WHERE m.project_id = ?`,
    [projectId],
  );
}

export async function listCasesMissingModule(
  projectId: number,
  caseIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<CaseModuleCandidateRow[]> {
  const scoped = caseIds.length
    ? `AND c.id IN (${caseIds.map(() => '?').join(',')})`
    : '';
  return database.all<CaseModuleCandidateRow>(
    `SELECT c.id, e.name AS endpoint_name, p.category
       FROM cases c
       JOIN requirement_points p ON p.id = c.requirement_point_id
       JOIN requirements r ON r.id = p.requirement_id
       LEFT JOIN project_endpoints e ON e.id = p.endpoint_id
       WHERE r.project_id = ? AND c.deleted_at IS NULL AND c.module_id IS NULL ${scoped}`,
    [projectId, ...caseIds],
  );
}

export async function assignCaseModule(
  caseId: number,
  moduleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE cases SET module_id = ?, updated_at = datetime('now', 'localtime')
       WHERE id = ? AND module_id IS NULL`,
    [moduleId, caseId],
  );
  return Number(result.changes) || 0;
}

/** 需求分类建树的审计留痕（与建树同事务写入）。 */
export async function insertModuleBootstrapAudit(
  input: { user: string; projectId: number; detail: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO audit_logs (user, action, target, detail, created_at)
       VALUES (?, 'module_bootstrap', ?, ?, datetime('now', 'localtime'))`,
    [input.user, `project:${input.projectId}`, input.detail],
  );
}
