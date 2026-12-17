/** AI 能力：需求覆盖对账（原文→需求点→测试点→用例三级追溯，缓存按内容与算法版本失效）。 */
import { runCoverageReconciliation } from '../../services/coverageReconciliation.js';
import { findRequirementRowAsync } from '../../modules/requirements/public.js';
import { asyncDb } from '../../db.js';
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';

async function runReconciliation(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const requirementId = Number(ctx.payload.requirement_id);
  if (!Number.isInteger(requirementId) || requirementId <= 0) {
    throw new CapabilityError(400, 'requirement_required', '缺少需求文档 ID');
  }
  const doc = await findRequirementRowAsync(requirementId, ctx.database);
  if (!doc) throw new CapabilityError(404, 'requirement_not_found', '需求文档不存在');
  try {
    const result = await runCoverageReconciliation(asyncDb, Number(doc.project_id), requirementId, {
      signal: ctx.signal,
      force: ctx.payload.force === true,
      userKey: ctx.userKey ?? null,
    });
    return { data: result };
  } catch (error) {
    if (error instanceof Error && /不存在|还没有已保存的测试点/.test(error.message)) {
      throw new CapabilityError(400, 'audit_scope_invalid', error.message);
    }
    throw error;
  }
}

export const coverageReconciliationCapability: AiCapabilityDefinition = {
  id: 'coverage-reconciliation',
  label: '需求覆盖对账',
  description: '按「原文→需求点→测试点→用例」三级追溯对账：原文归属需求点、需求点是否有测试点、测试点是否有关联用例；结果按内容与算法版本缓存。',
  inputSchema: {
    type: 'object',
    properties: {
      requirement_id: { type: 'integer', description: '需求文档 ID' },
      force: { type: 'boolean', description: '跳过缓存强制重跑' },
    },
    required: ['requirement_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findRequirementRowAsync(Number(input.requirement_id), database);
    if (!row) throw new CapabilityError(404, 'requirement_not_found', '需求文档不存在');
    return Number(row.project_id) || null;
  },
  run: runReconciliation,
  // 同步能力：最坏规模 10 批 × 单批模型调用，叠加重试与全局门禁排队后总时长可能接近 10 分钟。
  // 前端 axios 与 Node requestTimeout 均为 300s，能力上限对齐 300s，避免「客户端已报错、服务端还在跑」的重复计费窗口。
  timeoutMs: 300_000,
  auditAction: 'ai_coverage_reconciliation',
};
