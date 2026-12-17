/**
 * 自动化运行中断收敛：把 queued/running 运行落为 failed 终态（未完成项标 error）。
 * 队列溢出、任务异常、触发方显式补偿共用同一实现，避免多处复制终态口径。
 */
import { asyncDb, now } from '../../../db.js';
import * as automationRuns from '../repositories/runs.js';

/** 把一次运行落为「中断」终态：未完成项标 error，运行标 failed；仅对 queued/running 生效。 */
export async function markRunInterrupted(runId: number, reason: string): Promise<number> {
  return asyncDb.tx(async (tx) => {
    const current = await automationRuns.findRunStatusSummary(runId, tx);
    if (!current || (current.status !== 'queued' && current.status !== 'running')) return 0;
    const finishedAt = now();
    const changed = await automationRuns.failQueuedRunItems(runId, reason, finishedAt, tx);
    await automationRuns.markRunFailed(runId, changed, finishedAt, tx);
    return changed;
  });
}

/**
 * 队列已满时的失败补偿：把刚落库的 queued 运行收敛为失败终态（未完成项标 error），
 * 使拒绝结果不留「假 queued」孤儿。幂等：只有 queued/running 行会被改，重复调用零副作用；
 * 重试方须重新走完整触发流程（插入新运行），不会复用本 id 造成伪运行。
 * 供站内 REST 与开放 API 的 rejected 分支共用。
 */
export async function settleRejectedScenarioRun(runId: number, reason: string): Promise<void> {
  await markRunInterrupted(runId, reason);
}
