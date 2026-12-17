/** 覆盖域质量摘要只读聚合：运行轮次、近一日执行、未闭环缺陷、点覆盖与项目成员。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { wallClockNow } from '../../../db/time.js';
import { pointCaseExistsSql } from '../../requirements/public.js';

export interface DigestRoundRow {
  id: number;
  name: string;
  total: number;
  executed: number;
}

export async function listRunningRoundsForDigest(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DigestRoundRow[]> {
  return database.all<DigestRoundRow>(
    `SELECT r.id, r.name,
       (SELECT COUNT(*) FROM round_cases rc WHERE rc.round_id = r.id) AS total,
       (SELECT COUNT(DISTINCT er.case_id) FROM exec_records er WHERE er.round_id = r.id AND er.result != 'unexecuted') AS executed
     FROM rounds r JOIN versions v ON v.id = r.version_id
     WHERE v.project_id = ? AND r.status = 'running'
     ORDER BY r.id DESC LIMIT 3`,
    [projectId],
  );
}

export async function summarizeLastDayExecutions(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ failed: number | null; blocked: number | null } | undefined> {
  return database.get<{ failed: number | null; blocked: number | null }>(
    `SELECT
       SUM(CASE WHEN er.result = 'failed' THEN 1 ELSE 0 END) AS failed,
       SUM(CASE WHEN er.result = 'blocked' THEN 1 ELSE 0 END) AS blocked
     FROM exec_records er JOIN cases c ON c.id = er.case_id
     WHERE c.project_id = ? AND c.deleted_at IS NULL AND er.executed_at >= ?`,
    [projectId, wallClockNow(-86_400_000)],
  );
}

export async function listOpenDefectCounts(
  projectId: number,
  statuses: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ priority: string; n: number }>> {
  const placeholders = statuses.map(() => '?').join(',');
  return database.all<{ priority: string; n: number }>(
    `SELECT priority, COUNT(*) AS n FROM defects
     WHERE project_id = ? AND deleted_at IS NULL AND status IN (${placeholders})
     GROUP BY priority`,
    [projectId, ...statuses],
  );
}

export async function countRequirementPointCoverageForDigest(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; covered: number } | undefined> {
  return database.get<{ total: number; covered: number }>(
    `SELECT COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN ${pointCaseExistsSql('p.id')} THEN 1 ELSE 0 END), 0) AS covered
     FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
     WHERE r.project_id = ?`,
    [projectId],
  );
}

export async function listActiveProjectIds(database: AsyncQueryable = asyncDb): Promise<number[]> {
  const rows = await database.all<{ id: number }>(`SELECT id FROM projects ORDER BY id`);
  return rows.map((row) => Number(row.id));
}

export async function listActiveProjectMemberIds(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ user_id: number }>(
    `SELECT DISTINCT pm.user_id FROM project_members pm JOIN users u ON u.id = pm.user_id
     WHERE pm.project_id = ? AND u.status = 'active'`,
    [projectId],
  );
  return rows.map((row) => Number(row.user_id));
}
