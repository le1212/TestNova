/**
 * 自动化运行发起数据访问：环境解析、场景快照与运行/运行项落库。
 * 执行引擎在 automationRuns.ts，定时任务在 automationSchedule.ts，场景/环境在 automation.ts。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

/** 运行发起用场景快照 SQL：仅 active 场景，取最新版本；异步/同步共用。 */
function launchScenarioSql(placeholderCount: number): string {
  return `
    SELECT s.id, r.id AS revision_id, r.source AS source_snapshot
    FROM automation_scenarios s
    JOIN automation_scenario_revisions r ON r.id=(SELECT id FROM automation_scenario_revisions WHERE scenario_id=s.id ORDER BY version_no DESC LIMIT 1)
    WHERE s.project_id=? AND s.status='active' AND s.id IN (${new Array(placeholderCount).fill('?').join(',')})
  `;
}

const DEFAULT_ENVIRONMENT_NAME_SQL =
  `SELECT name FROM automation_environments WHERE project_id=? AND base_url<>'' ORDER BY id LIMIT 1`;
const ENVIRONMENT_BY_NAME_SQL =
  `SELECT name FROM automation_environments WHERE project_id=? AND name=? AND base_url<>''`;
const INSERT_RUN_ITEM_FROM_SCENARIO_SQL = `
  INSERT INTO automation_scenario_run_items (run_id, scenario_id, revision_id, format, source_snapshot)
  SELECT ?, s.id, ?, s.format, ? FROM automation_scenarios s WHERE s.id=?`;

/** 环境解析：显式名称按名匹配，缺省取项目第一个已配置基础地址的环境。 */
export async function findLaunchEnvironment(
  projectId: number,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ name: string } | undefined> {
  return name
    ? database.get<{ name: string }>(ENVIRONMENT_BY_NAME_SQL, [projectId, name])
    : database.get<{ name: string }>(DEFAULT_ENVIRONMENT_NAME_SQL, [projectId]);
}

export interface LaunchScenarioRow {
  id: number;
  revision_id: number;
  source_snapshot: string;
}

/** 发起运行用场景快照：仅 active 场景，取最新版本。 */
export async function listLaunchScenarios(
  projectId: number,
  scenarioIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<LaunchScenarioRow[]> {
  if (!scenarioIds.length) return [];
  return database.all<LaunchScenarioRow>(launchScenarioSql(scenarioIds.length), [projectId, ...scenarioIds]);
}

/** 运行明细：按场景行补 format 与源码快照（保持场景在 run 中的冻结语义）。 */
export async function insertScenarioRunItemFromScenario(
  input: { runId: number; scenarioId: number; revisionId: number | null; sourceSnapshot: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    INSERT_RUN_ITEM_FROM_SCENARIO_SQL,
    [input.runId, input.revisionId, input.sourceSnapshot, input.scenarioId],
  );
  return result.lastInsertRowid;
}

