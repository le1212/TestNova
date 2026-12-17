/** 执行中维护用例的公共入口校验：轮次/版本/用例存在性、项目归属与内容编辑资格。 */
import type { AppContext } from '../../../http/context.js';
import { hasPermissionAsync } from '../../../rbac.js';
import { canEditCaseUser } from '../../../modules/cases/index.js';
import { reply } from '../../../http/reply.js';
import {
  findCaseByIdAsync,
  findRoundWithProject,
  findVersionByIdAsync,
} from '../services/access.js';

/** 维护相关路由共用的路径参数校验；非法时已写 400。 */
export function parseMaintenanceIds(ctx: AppContext): { roundId: number; caseId: number } | null {
  const roundId = Number(ctx.params.roundId);
  const caseId = Number(ctx.params.caseId);
  if (!Number.isInteger(roundId) || roundId <= 0 || !Number.isInteger(caseId) || caseId <= 0) {
    reply(ctx, 400, { error: '轮次或用例 ID 非法' });
    return null;
  }
  return { roundId, caseId };
}

export interface MaintenanceTarget {
  user: NonNullable<AppContext['state']['user']>;
  round: any;
  version: any;
  caseRow: any;
}

/**
 * 校验通过返回目标上下文；不通过时已写响应并返回 null。
 * 权限口径：execution.write（执行中操作）+ case.write 且为用例负责人/管理员（内容修改）。
 */
export async function guardMaintenanceTarget(ctx: AppContext, roundId: number, caseId: number
): Promise<MaintenanceTarget | null> {
  const user = ctx.state.user;
  if (!user) {
    reply(ctx, 401, { error: '未登录' });
    return null;
  }
  const round = await findRoundWithProject(roundId);
  if (!round) {
    reply(ctx, 404, { error: '轮次不存在' });
    return null;
  }
  const version = await findVersionByIdAsync(round.version_id);
  if (!version) {
    reply(ctx, 404, { error: '版本不存在' });
    return null;
  }
  if (!await hasPermissionAsync(user.id, 'execution.write', version.project_id)) {
    reply(ctx, 403, { error: 'permission_denied', permission: 'execution.write' });
    return null;
  }
  const caseRow = await findCaseByIdAsync(caseId);
  if (!caseRow) {
    reply(ctx, 404, { error: 'case_not_found' });
    return null;
  }
  if (Number(caseRow.project_id) !== Number(version.project_id)) {
    reply(ctx, 400, { error: '用例不属于该版本所在项目' });
    return null;
  }
  if (!await hasPermissionAsync(user.id, 'case.write', version.project_id)) {
    reply(ctx, 403, { error: 'permission_denied', permission: 'case.write' });
    return null;
  }
  if (!(await canEditCaseUser(user, caseRow.author))) {
    reply(ctx, 403, { error: '仅用例负责人或管理员可编辑该用例，可通过留言反馈问题' });
    return null;
  }
  return { user, round, version, caseRow };
}
