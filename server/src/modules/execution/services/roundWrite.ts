/**
 * 轮次管理服务：计划字段更新与关闭（准出门禁/豁免原因），REST 与 MCP 同源。
 * 权限口径：版本所属项目的 execution.write（与路由 mayManageRound 一致）。
 */
import { now } from '../../../db.js';
import { hasPermissionAsync } from '../../../rbac.js';
import { parseRoundPlanFields, evaluateRoundExitCriteria, type RoundPlanFields } from './rounds.js';
import type { AsyncQueryable } from '../../../db/async.js';
import {
  closeRound,
  updateRoundPlanFields,
  updateRoundStatus,
} from '../repositories/rounds.js';
import { findRoundById } from '../repositories/roundCore.js';
import { findVersionProjectId } from '../../versions/index.js';

export class RoundWriteError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '轮次更新失败'));
    this.name = 'RoundWriteError';
  }
}

export interface RoundActor {
  id?: number;
  username?: string;
  display_name?: string;
  role?: string;
}

export async function canManageRound(database: AsyncQueryable, round: any, actor: RoundActor | null | undefined): Promise<boolean> {
  if (!round || !actor) return false;
  const version = await findVersionProjectId(round.version_id, database);
  return Boolean(version && (await hasPermissionAsync(actor.id!, 'execution.write', version.project_id, database)));
}

/** 更新轮次计划字段与状态；关闭时执行准出门禁，未达标且无豁免原因返回 409 明细。 */
export async function updateRound(
  database: AsyncQueryable,
  roundId: number,
  patch: Record<string, unknown>,
  actor: RoundActor,
): Promise<Record<string, unknown>> {
  const status = patch.status;
  if (status !== undefined && !['running', 'closed'].includes(String(status))) {
    throw new RoundWriteError(400, { error: '轮次状态非法' });
  }
  let plan: Partial<RoundPlanFields> = {};
  try {
    plan = parseRoundPlanFields(patch);
  } catch (error) {
    throw new RoundWriteError(400, { error: error instanceof Error ? error.message : '轮次计划字段非法' });
  }
  let round = await findRoundById(roundId, database);
  if (!round) {
    throw new RoundWriteError(404, { error: '轮次不存在' });
  }
  if (!canManageRound(database, round, actor)) {
    throw new RoundWriteError(403, { error: '只有版本创建者或管理员可以管理执行轮次' });
  }
  const planKeys = Object.keys(plan) as Array<keyof RoundPlanFields>;
  if (planKeys.length) {
    await updateRoundPlanFields(round.id, plan, database);
    // 计划字段落库后重取行：同一请求可能既改准又关闭，门禁必须按新准则评估
    round = await findRoundById(round.id, database);
  }
  if (status === undefined) {
    if (!planKeys.length) {
      throw new RoundWriteError(400, { error: '缺少需要更新的轮次字段' });
    }
    return { ok: true };
  }
  if (status === 'closed' && round!.status !== 'closed') {
    const evaluation = await evaluateRoundExitCriteria(database, round!);
    const exceptions = String(patch.exception_reason || '').trim();
    if (evaluation.gaps.length && !exceptions) {
      throw new RoundWriteError(409, {
        error: '轮次未达准出准则，如需强制关闭请填写豁免原因',
        summary: evaluation.summary,
        metrics: evaluation.metrics,
        gaps: evaluation.gaps,
        criteria: evaluation.criteria,
      });
    }
    await closeRound(roundId, String(status), exceptions || null, now(), database);
    return { ok: true, summary: evaluation.summary, metrics: evaluation.metrics, gaps: evaluation.gaps, exception_reason: exceptions || null };
  }
  const changes = await updateRoundStatus(roundId, String(status), database);
  if (!Number(changes)) {
    throw new RoundWriteError(404, { error: '轮次不存在' });
  }
  return { ok: true };
}
