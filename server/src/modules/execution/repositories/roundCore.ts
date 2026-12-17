/** 轮次核心读取：轮次行与轮次汇总（执行模块与轮次服务共用的叶子查询）。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface RoundRow {
  id: number;
  version_id: number;
  name: string;
  status: string;
  scope_endpoints?: string | null;
  scope_source?: string | null;
  [_key: string]: unknown;
}

export async function findRoundById(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RoundRow | undefined> {
  return database.get<RoundRow>(`SELECT * FROM rounds WHERE id = ?`, [roundId]);
}

export async function summarizeRound(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any> {
  return database.get(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN COALESCE(rce.result, 'unexecuted') = 'unexecuted' THEN 1 ELSE 0 END) AS unexecuted,
      SUM(CASE WHEN rce.result = 'passed' THEN 1 ELSE 0 END) AS passed,
      SUM(CASE WHEN rce.result = 'failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN rce.result = 'blocked' THEN 1 ELSE 0 END) AS blocked,
      SUM(CASE WHEN rce.result = 'skipped' THEN 1 ELSE 0 END) AS skipped,
      SUM(CASE WHEN rce.result = 'failed' AND rce.defect_id IS NULL THEN 1 ELSE 0 END) AS failed_without_defect
    FROM round_cases rc
    LEFT JOIN round_case_execution rce ON rce.round_id = rc.round_id AND rce.case_id = rc.case_id
    WHERE rc.round_id = ?
  `, [roundId]);
}
