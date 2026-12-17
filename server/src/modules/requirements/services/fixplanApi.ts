/** 纠偏计划的路由用例层：文档校验、构建/应用编排与索引刷新；算法在 services/requirements/fixplan.ts。 */
import { logAudit } from '../../platform/public.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { findRequirementRowAsync } from '../repositories/requirements.js';
import { countRequirementPoints, listRequirementPointsFullAsync } from '../repositories/pointQueries.js';
import { applyFixPlan, buildFixPlan, type ApplyResult, type FixPlan } from './fixplan.js';

/** 纠偏计划构建的参数/状态错误：路由据此保留原 404/400 文案。 */
export class RequirementFixPlanError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '纠偏计划失败'));
    this.name = 'RequirementFixPlanError';
  }
}

/** 文档存在性前置校验：写路由必须先 404 再校验请求体，保持既有守卫顺序。 */
export async function assertRequirementFixPlanTarget(requirementId: number): Promise<void> {
  if (!(await findRequirementRowAsync(requirementId))) {
    throw new RequirementFixPlanError(404, { error: 'requirement_not_found', message: '需求文档不存在' });
  }
}

export async function buildRequirementFixPlan(
  requirementId: number,
  options: { force?: boolean; userName?: string } = {},
): Promise<{ requirement_id: number; name: unknown; plan: FixPlan }> {
  const doc = await findRequirementRowAsync(requirementId);
  if (!doc) {
    throw new RequirementFixPlanError(404, { error: 'requirement_not_found', message: '需求文档不存在' });
  }
  if (!String(doc.raw_content || '').trim()) {
    throw new RequirementFixPlanError(400, { error: '该文档没有保存原文，无法做 AI 纠偏（仅支持带原文导入的文档）' });
  }
  const points = await listRequirementPointsFullAsync(requirementId);
  if (!points.length) throw new RequirementFixPlanError(400, { error: '该文档暂无需求点' });
  const force = options.force === true;
  const plan = await buildFixPlan(points as any, String(doc.raw_content), { requirementId: Number(doc.id), force });
  logAudit(
    options.userName,
    'req_fix_plan_build',
    `req:${doc.id}`,
    `构建纠偏计划${force ? '（强制重建）' : ''}${plan.summary.cached ? '（命中缓存）' : ''}：更新 ${plan.summary.updates}、合并 ${plan.summary.merges}、新增 ${plan.summary.creates}、删除 ${plan.summary.deletes}`,
  );
  return { requirement_id: Number(doc.id), name: doc.name, plan };
}

/** 应用纠偏计划：文档不存在返回 404；其余事务、审计在 applyFixPlan 内。 */
export async function applyRequirementFixPlan(
  requirementId: number,
  ops: any[],
  userName: string,
): Promise<{ result: ApplyResult; point_count: number }> {
  const doc = await findRequirementRowAsync(requirementId);
  if (!doc) {
    throw new RequirementFixPlanError(404, { error: 'requirement_not_found', message: '需求文档不存在' });
  }
  const result = await applyFixPlan(Number(doc.id), ops, userName);
  scheduleProjectIndex(Number(doc.project_id));
  return { result, point_count: await countRequirementPoints(requirementId) };
}
