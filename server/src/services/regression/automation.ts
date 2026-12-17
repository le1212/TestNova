/**
 * 回归批次自动执行适配层（P1）：
 * 批次内的用例若挂接了自动化场景（automation_case_links），可一键批量触发场景运行，
 * 运行完成由既有队列回调写 automation_scenario_runs；本模块只负责「挑场景 + 发起 + 进度读取」，
 * 不复制任何执行器逻辑。API 用例（api_cases）暂不接入：执行器语义不同，避免伪闭环。
 */
import { asyncDb } from '../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../db/async.js';
import * as regressionRepo from '../../repositories/regression.js';
import {
  findLaunchEnvironment,
  insertScenarioRun,
  insertScenarioRunItemFromScenario,
  listLaunchScenarios,
} from '../../modules/automation/index.js';

export interface BatchScenarioSummary {
  case_count: number;
  scenario_count: number;
  scenarios: Array<{ scenario_id: number; name: string; format: string; case_title: string }>;
  executable: boolean;
  missing_environment: boolean;
}

/** 批次内可自动执行的场景清单：active 场景且存在最新可执行版本。 */
export async function batchScenarioSummary(
  batchId: number,
  database: AsyncQueryable = asyncDb,
): Promise<BatchScenarioSummary> {
  const summary = await regressionRepo.findBatchScenarioSummary(batchId, database);
  if (!summary) throw new Error('回归批次不存在');
  return summary;
}

export interface LaunchBatchRunResult {
  run_id: number | null;
  scenario_count: number;
  queued: boolean;
  message: string;
}

/** 发起批次场景运行：与 routes/automation.ts POST /runs 保持同一落库形态；入队由路由层完成以便捕获队列拒绝。 */
export async function launchBatchScenarioRun(
  batchId: number,
  userId: number | null,
  options: { environment?: string } = {},
  database: AsyncDatabase = asyncDb,
): Promise<LaunchBatchRunResult> {
  return database.tx(async (tx) => {
    const summary = await batchScenarioSummary(batchId, tx);
    if (!summary.scenario_count) {
      return { run_id: null, scenario_count: 0, queued: false, message: '批次内没有挂接自动化场景的用例' };
    }
    if (summary.missing_environment) {
      return {
        run_id: null,
        scenario_count: summary.scenario_count,
        queued: false,
        message: '请先在「自动化测试 → 环境管理」中为项目配置基础地址',
      };
    }
    const scenarioIds = summary.scenarios.map((item) => item.scenario_id);
    const batch = await regressionRepo.findBatchProjectId(batchId, tx);
    if (!batch) throw new Error('回归批次不存在');
    const projectId = Number(batch.project_id);
    const environmentName = String(options.environment || '').trim()
      || String((await findLaunchEnvironment(projectId, '', tx))?.name || '');
    const scenarios = await listLaunchScenarios(projectId, scenarioIds, tx);
    if (!scenarios.length) {
      return { run_id: null, scenario_count: 0, queued: false, message: '所选场景没有可执行版本' };
    }
    const runId = await insertScenarioRun({
      projectId,
      triggerType: 'batch',
      continueOnFailure: 1,
      environmentName,
      totalCount: scenarios.length,
      createdByUserId: userId,
    }, tx);
    for (const scenario of scenarios) {
      await insertScenarioRunItemFromScenario({
        runId,
        scenarioId: scenario.id,
        revisionId: scenario.revision_id,
        sourceSnapshot: scenario.source_snapshot,
      }, tx);
    }
    // 入队在调用方（路由层）完成：本模块只负责事务内落库，便于路由捕获队列拒绝（409）
    return { run_id: runId, scenario_count: scenarios.length, queued: true, message: 'ok' };
  });
}
