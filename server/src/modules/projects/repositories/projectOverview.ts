/**
 * 项目概览读模型：最新版本与轮次同查；轮次面板只计算一次 latest_records，
 * 再用 UNION 输出统计、风险、未执行与模块聚合，避免四遍扫描执行记录。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type {
  LatestVersionRow,
  RoundRow,
} from './projectTypes.js';

export interface LatestVersionWithRoundRow extends LatestVersionRow {
  latest_round_id?: number | null;
  latest_round_name?: string | null;
  round_id: number | null;
  round_name: string | null;
  round_status: string | null;
  round_created_by: string | null;
  round_created_at: string | null;
  round_phase_type: string | null;
  round_goal: string | null;
  round_start_at: string | null;
  round_end_at: string | null;
  round_exit_criteria: string | null;
  round_scope_endpoints: string | null;
  round_scope_source: string | null;
}

export interface LatestRoundStats {
  total: number;
  executed: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
}

export type LatestRoundPanelRow = {
  kind: 'stats';
  total: number;
  executed: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
} | {
  kind: 'risk';
  case_id: number;
  id?: number;
  external_id: string | null;
  title: string;
  priority: string;
  module_name: string | null;
  result: string | null;
  executed_at: string | null;
  version_name: string | null;
  round_name: string | null;
} | {
  kind: 'unexecuted';
  case_id: number;
  id?: number;
  external_id: string | null;
  title: string;
  priority: string;
  module_name: string | null;
} | {
  kind: 'module';
  module_id: number | null;
  module_name: string;
  total: number;
  executed: number;
  passed: number;
  failed: number;
};

const EMPTY_ROUND_STATS: LatestRoundStats = {
  total: 0,
  executed: 0,
  passed: 0,
  failed: 0,
  blocked: 0,
  skipped: 0,
};

export function emptyLatestRoundStats(): LatestRoundStats {
  return { ...EMPTY_ROUND_STATS };
}

/** 最新版本与最新轮次同查；轮次按原 created_at DESC, id DESC 口径选取。 */
export async function findLatestVersionWithRound(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<LatestVersionWithRoundRow | undefined> {
  return database.get<LatestVersionWithRoundRow>(`WITH latest_version AS (
         SELECT v.*,
           (SELECT COUNT(*) FROM version_cases vc JOIN cases cx ON cx.id = vc.case_id
             WHERE vc.version_id = v.id AND cx.deleted_at IS NULL) AS case_count
         FROM versions v WHERE v.project_id = ? ORDER BY created_at DESC, id DESC LIMIT 1
       ), latest_round AS (
         SELECT r.* FROM rounds r JOIN latest_version v ON v.id = r.version_id
         ORDER BY r.created_at DESC, r.id DESC LIMIT 1
       )       SELECT v.*,
         r.id AS latest_round_id, r.name AS latest_round_name,
         r.id AS round_id, r.name AS round_name, r.status AS round_status,
         r.created_by AS round_created_by, r.created_at AS round_created_at,
         r.phase_type AS round_phase_type, r.goal AS round_goal,
         r.start_at AS round_start_at, r.end_at AS round_end_at,
         r.exit_criteria AS round_exit_criteria, r.scope_endpoints AS round_scope_endpoints,
         r.scope_source AS round_scope_source
       FROM latest_version v LEFT JOIN latest_round r ON 1 = 1`, [projectId]);
}

/** 拆出嵌套轮次，保持 latest_version 与 latest_round 原响应字段互不污染。 */
export function splitLatestVersionRound(row: LatestVersionWithRoundRow): {
  latestVersion: LatestVersionRow;
  latestRound: RoundRow | null;
} {
  const {
    round_id, round_name, round_status, round_created_by, round_created_at,
    round_phase_type, round_goal, round_start_at, round_end_at,
    round_exit_criteria, round_scope_endpoints, round_scope_source,
    ...latestVersion
  } = row;
  return {
    latestVersion,
    latestRound: round_id == null ? null : {
      id: Number(round_id),
      version_id: Number(latestVersion.id),
      name: String(round_name),
      status: String(round_status),
      created_by: round_created_by,
      created_at: String(round_created_at),
      phase_type: round_phase_type,
      goal: round_goal,
      start_at: round_start_at,
      end_at: round_end_at,
      exit_criteria: round_exit_criteria,
      scope_endpoints: round_scope_endpoints ?? undefined,
      scope_source: round_scope_source,
    },
  };
}

/**
 * 单次 latest_records 计算供四类结果复用。UNION 行携带类型，避免驱动相关的 JSON 聚合语法；
 * 风险查询保留原口径（最新失败/阻塞记录，不要求仍在 round_cases 中）。
 */
export async function getLatestRoundPanel(
  projectId: number,
  roundId: number,
  riskLimit: number,
  unexecutedLimit: number,
  moduleLimit: number,
  database: AsyncQueryable = asyncDb,
): Promise<LatestRoundPanelRow[]> {
  return database.all<LatestRoundPanelRow>(`WITH latest_records AS (
         SELECT er.* FROM exec_records er
         JOIN (
           SELECT case_id, MAX(id) AS id FROM exec_records WHERE round_id = ? GROUP BY case_id
         ) newest ON newest.id = er.id
       ), panel_cases AS (
         SELECT c.id, c.external_id, c.title, c.priority, c.module_id, m.name AS module_name,
           lr.id AS record_id, lr.result, lr.executed_at
         FROM round_cases rc JOIN cases c ON c.id = rc.case_id
         LEFT JOIN modules m ON m.id = c.module_id
         LEFT JOIN latest_records lr ON lr.case_id = rc.case_id
         WHERE rc.round_id = ? AND c.deleted_at IS NULL
       )
       SELECT 'stats' AS kind, COUNT(pc.id) AS total, COUNT(pc.record_id) AS executed,
         COALESCE(SUM(CASE WHEN pc.result = 'passed' THEN 1 ELSE 0 END), 0) AS passed,
         COALESCE(SUM(CASE WHEN pc.result = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
         COALESCE(SUM(CASE WHEN pc.result = 'blocked' THEN 1 ELSE 0 END), 0) AS blocked,
         COALESCE(SUM(CASE WHEN pc.result = 'skipped' THEN 1 ELSE 0 END), 0) AS skipped,
         NULL AS case_id, NULL AS external_id, NULL AS title, NULL AS priority, NULL AS module_name,
         NULL AS result, NULL AS executed_at, NULL AS version_name, NULL AS round_name,
         NULL AS module_id
       FROM panel_cases pc
       UNION ALL
       SELECT 'risk', NULL, NULL, NULL, NULL, NULL, NULL,
         id, external_id, title, priority, module_name, result, executed_at, version_name, round_name, NULL
       FROM (
         SELECT c.id, c.external_id, c.title, c.priority, m.name AS module_name,
           lr.result, lr.executed_at, v.name AS version_name, r.name AS round_name,
           ROW_NUMBER() OVER (
             ORDER BY CASE c.priority WHEN 'P0' THEN 0 ELSE 1 END, lr.executed_at DESC
           ) AS rn
         FROM latest_records lr JOIN cases c ON c.id = lr.case_id
         JOIN rounds r ON r.id = lr.round_id JOIN versions v ON v.id = r.version_id
         LEFT JOIN modules m ON m.id = c.module_id
         WHERE c.project_id = ? AND c.deleted_at IS NULL AND lr.result IN ('failed', 'blocked') AND c.priority IN ('P0', 'P1')
       ) ranked WHERE rn <= ?
       UNION ALL
       SELECT 'unexecuted', NULL, NULL, NULL, NULL, NULL, NULL,
         id, external_id, title, priority, module_name, NULL, NULL, NULL, NULL, NULL
       FROM (
         SELECT pc.id, pc.external_id, pc.title, pc.priority, pc.module_name,
           ROW_NUMBER() OVER (
             ORDER BY CASE pc.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END, pc.id
           ) AS rn
         FROM panel_cases pc WHERE record_id IS NULL
       ) ranked WHERE rn <= ?
       UNION ALL
       SELECT 'module', total, executed, passed, failed, NULL, NULL,
         NULL, NULL, NULL, NULL, module_name, NULL, NULL, NULL, NULL, ranked_module_id
       FROM (
         SELECT module_id AS ranked_module_id, COALESCE(module_name, '未分类') AS module_name,
           COUNT(*) AS total, COUNT(record_id) AS executed,
           COALESCE(SUM(CASE WHEN result = 'passed' THEN 1 ELSE 0 END), 0) AS passed,
           COALESCE(SUM(CASE WHEN result = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
           ROW_NUMBER() OVER (
             ORDER BY COALESCE(SUM(CASE WHEN result = 'failed' THEN 1 ELSE 0 END), 0) DESC,
               COUNT(*) DESC,
               CASE WHEN module_id IS NULL THEN 0 ELSE module_id END
           ) AS rn
         FROM panel_cases GROUP BY module_id, COALESCE(module_name, '未分类')
       ) ranked WHERE rn <= ?`,
    [roundId, roundId, projectId, riskLimit, unexecutedLimit, moduleLimit]);
}
