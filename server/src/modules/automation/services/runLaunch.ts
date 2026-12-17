import * as automationLaunch from '../repositories/launch.js';
import * as automationRuns from '../repositories/runs.js';
/**
 * 自动化运行发起的单一事实源：手动批量（POST /runs）与定时调度（automationSchedule）共用。
 * 职责 = 环境解析 → 场景快照 → 去重保序 → INSERT runs/items → 入队；
 * 路由层只做权限门禁与 HTTP 映射，调度层只做节拍与通知，两边都不复刻这段逻辑。
 * 查询函数首参收 database（仓库可测模式）；入队仍走全局队列（内存队列天然单例）。
 */
import type { AsyncDatabase } from '../../../db/async.js';
import { asyncDb } from '../../../db.js';
import * as automationRepo from '../repositories/scenarios.js';
import { enqueueScenarioRun } from './scenarioRunner.js';
import { settleRejectedScenarioRun } from './runInterrupt.js';

export type LaunchErrorCode = 'empty_scenario_ids' | 'environment_missing' | 'no_scenarios' | 'queue_full' | 'run_create_failed';

export type LaunchScenarioRunResult =
  | { ok: true; runId: number; totalCount: number; triggerType: 'single' | 'batch'; environmentName: string }
  | { ok: false; code: LaunchErrorCode; message: string; runId?: number };

export interface LaunchScenarioRunOptions {
  projectId: number;
  scenarioIds: number[];
  /** 显式环境名；空串回退项目第一个已配置基础地址的环境（与 POST /runs 原语义一致）。 */
  environment?: string;
  continueOnFailure?: boolean;
  /** 定时触发时传任务 id，运行中心据此显示「定时」标签；手动触发不传。 */
  scheduleId?: number | null;
  /** 运行归属人：定时任务传任务创建人，完成通知深链因此复用 notifyRunFinished。 */
  createdByUserId?: number | null;
}

export async function launchScenarioRun(options: LaunchScenarioRunOptions, database: AsyncDatabase = asyncDb): Promise<LaunchScenarioRunResult> {
  const projectId = options.projectId;
  const ids = [...new Set(options.scenarioIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return { ok: false, code: 'empty_scenario_ids', message: '请至少选择一个要执行的场景' };

  const environmentName = String(options.environment || '').trim();
  // 未显式指定环境时回退项目第一个已配置基础地址的环境，编辑器「执行」入口因此无需先选环境
  const environment = await automationLaunch.findLaunchEnvironment(projectId, environmentName, database);
  if (!environment) {
    return {
      ok: false,
      code: 'environment_missing',
      message: environmentName ? '指定的自动化环境不存在或未配置基础地址' : '请先在「自动化测试 → 环境管理」中为项目配置基础地址',
    };
  }

  const scenarios = await automationLaunch.listLaunchScenarios(projectId, ids, database);
  if (!scenarios.length) return { ok: false, code: 'no_scenarios', message: '所选场景不存在、已归档或没有可执行版本' };

  // 去重（UNIQUE(run_id, scenario_id) 防御）并按请求顺序执行
  const byId = new Map(scenarios.map((s) => [s.id, s]));
  const ordered = ids.map((id) => byId.get(id)).filter((s): s is automationLaunch.LaunchScenarioRow => Boolean(s));
  if (!ordered.length) return { ok: false, code: 'no_scenarios', message: '所选场景不存在、已归档或没有可执行版本' };

  const triggerType: 'single' | 'batch' = ordered.length === 1 ? 'single' : 'batch';
  // 运行头与明细同一事务：明细写入失败时整体回滚，不留「有 run 无 item」的孤儿运行
  // （孤儿运行会一直停在 queued，定时调度每拍都判定「上次未结束」而永久跳过该任务）。
  const runId = await database.tx(async (tx) => {
    const insertedRunId = await automationRuns.insertScenarioRunWithSchedule({
      projectId,
      triggerType,
      continueOnFailure: options.continueOnFailure === false ? 0 : 1,
      environmentName: environment.name,
      totalCount: ordered.length,
      createdByUserId: options.createdByUserId ?? null,
      scheduleId: options.scheduleId ?? null,
    }, tx);
    if (!insertedRunId) return 0;
    for (const scenario of ordered) {
      await automationLaunch.insertScenarioRunItemFromScenario({
        runId: insertedRunId,
        scenarioId: scenario.id,
        revisionId: scenario.revision_id,
        sourceSnapshot: scenario.source_snapshot,
      }, tx);
    }
    return insertedRunId;
  });
  if (!runId) return { ok: false, code: 'run_create_failed', message: '运行记录创建失败' };

  const enqueued = enqueueScenarioRun(runId);
  if (enqueued === 'rejected') {
    // 队列已达上限：显式落失败终态再回绝。onOverflow 回调是异步旁路，409 返回时可能尚未生效；
    // 补偿幂等（仅 queued/running 行生效），与回调双保险，确保拒绝结果不留假 queued 孤儿。
    await settleRejectedScenarioRun(runId, '自动化运行排队超出上限，已取消，可重新触发');
    return { ok: false, code: 'queue_full', message: '自动化运行排队已满，请稍后重试', runId };
  }
  return { ok: true, runId, totalCount: ordered.length, triggerType, environmentName: environment.name };
}
