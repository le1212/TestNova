/** 用例内容相似度查重的数据访问：项目指纹行、挖掘行与相似分组用例行。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface SimilarityCaseRow {
  id: number;
  external_id: string | null;
  title: string;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
}

export interface SimilarityFingerprintRow extends SimilarityCaseRow {
  module1_name: string | null;
  module2_name: string | null;
  module3_name: string | null;
}

export interface SimilarGroupCaseRow {
  id: number;
  external_id: string | null;
  title: string;
  priority: string;
  created_at: string;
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

/** 项目内未删除用例的相似度指纹来源；excludeIds 在建索引时排除，供编辑场景排除自身。 */
export async function listCaseSimilarityRows(
  projectId: number,
  excludeIds: readonly number[] = [],
  database: AsyncQueryable = asyncDb,
): Promise<SimilarityFingerprintRow[]> {
  const excluded = [...excludeIds];
  const excludeSql = excluded.length ? ` AND c.id NOT IN (${placeholders(excluded)})` : '';
  return database.all<SimilarityFingerprintRow>(
    `SELECT c.id, c.external_id, c.title, c.precondition, c.steps, c.expected,
        m1.name AS module1_name, m2.name AS module2_name, m3.name AS module3_name
       FROM cases c
       ${MODULE_PATH_JOINS}
       WHERE c.project_id = ? AND c.deleted_at IS NULL${excludeSql}`,
    [projectId, ...excluded],
  );
}

/** 全项目两两相似挖掘所需的轻量行（不带模块路径）。 */
export async function listCaseSimilarityMiningRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<SimilarityCaseRow[]> {
  return database.all<SimilarityCaseRow>(
    `SELECT c.id, c.external_id, c.title, c.precondition, c.steps, c.expected
       FROM cases c
       WHERE c.project_id = ? AND c.deleted_at IS NULL AND TRIM(c.title) != ''`,
    [projectId],
  );
}

/** 相似分组展示行：含模块路径与时间字段。 */
export async function listCasesForSimilarGroups(
  ids: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<SimilarGroupCaseRow[]> {
  if (!ids.length) return [];
  return database.all<SimilarGroupCaseRow>(
    `SELECT c.id, c.external_id, c.title, c.priority, c.created_at, c.updated_at,
        m1.name AS module1_name, m2.name AS module2_name, m3.name AS module3_name
       FROM cases c
       ${MODULE_PATH_JOINS}
       WHERE c.id IN (${placeholders(ids)})`,
    [...ids],
  );
}
