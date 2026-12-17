/** 用例复用与标题查重的数据访问：需求点已有用例、项目标题索引与标题命中候选。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ExistingCaseRow {
  id: number;
  title: string;
  priority: string;
  status: string;
  requirement_point_id: number;
  point_title: string;
}

export interface CaseTitleRow {
  id: number;
  title: string;
}

export interface TitleDuplicateCandidateRow {
  id: number;
  external_id: string | null;
  title: string;
  updated_at: string;
  module1_name: string | null;
  module2_name: string | null;
  module3_name: string | null;
}

const MODULE_PATH_JOINS = `LEFT JOIN modules m1 ON m1.id = c.module_id
       LEFT JOIN modules m2 ON m2.id = m1.parent_id
       LEFT JOIN modules m3 ON m3.id = m2.parent_id`;

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}

/** 点级复用预检：只查点级专项用例（scenario_id IS NULL）。 */
export async function listExistingCasesForPoints(
  projectId: number,
  pointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<ExistingCaseRow[]> {
  if (!pointIds.length) return [];
  return database.all<ExistingCaseRow>(
    `SELECT c.id, c.title, c.priority, c.status, c.requirement_point_id, p.title AS point_title
     FROM cases c
     JOIN requirement_points p ON p.id = c.requirement_point_id
     JOIN requirements r ON r.id = p.requirement_id
     WHERE r.project_id = ? AND c.deleted_at IS NULL AND c.scenario_id IS NULL
       AND c.requirement_point_id IN (${placeholders(pointIds)})
     ORDER BY c.requirement_point_id, c.id`,
    [projectId, ...pointIds],
  );
}

/** 项目内未删除用例的标题索引来源。 */
export async function listProjectCaseTitles(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseTitleRow[]> {
  return database.all<CaseTitleRow>(
    `SELECT id, title FROM cases WHERE project_id = ? AND deleted_at IS NULL`,
    [projectId],
  );
}

/** 标题查重候选：编辑场景排除自身，模块路径用于展示。 */
export async function listTitleDuplicateCandidates(
  projectId: number,
  excludeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<TitleDuplicateCandidateRow[]> {
  return database.all<TitleDuplicateCandidateRow>(
    `SELECT c.id, c.external_id, c.title, c.updated_at,
      m1.name AS module1_name, m2.name AS module2_name, m3.name AS module3_name
     FROM cases c
     ${MODULE_PATH_JOINS}
     WHERE c.project_id = ? AND c.deleted_at IS NULL AND c.id != ?`,
    [projectId, excludeId],
  );
}
