/** AI 能力：体检驱动的需求点修复计划（拆分/合并/改名/分类/伪点删除）。 */
import { buildQualityFixPlanWithAudit, listRequirementPointsFullAsync } from '../../modules/requirements/index.js';
import { findRequirementRowAsync } from '../../modules/requirements/public.js';
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition } from './types.js';

export const qualityFixPlanCapability: AiCapabilityDefinition = {
  id: 'quality-fix-plan',
  label: '需求体检 AI 修复计划',
  description: '以需求点体检报告为输入生成可审阅的修复计划，应用仍走人工确认。',
  inputSchema: {
    type: 'object',
    properties: {
      requirement_id: { type: 'integer', description: '需求文档 ID' },
      force: { type: 'boolean', description: '忽略缓存重新生成' },
    },
    required: ['requirement_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findRequirementRowAsync(Number(input.requirement_id), database);
    if (!row) throw new CapabilityError(404, 'requirement_not_found', '需求文档不存在');
    return Number(row.project_id) || null;
  },
  run: async (ctx) => {
    const requirementId = Number(ctx.payload.requirement_id);
    const doc = await findRequirementRowAsync(requirementId, ctx.database);
    if (!doc) throw new CapabilityError(404, 'requirement_not_found', '需求文档不存在');
    const pointCount = (await listRequirementPointsFullAsync(requirementId, ctx.database)).length;
    if (!pointCount) {
      throw new CapabilityError(400, 'no_points', '该文档暂无需求点');
    }
    const built = await buildQualityFixPlanWithAudit(requirementId, ctx.userName || '', {
      force: ctx.payload.force === true,
    });
    return { data: { requirement_id: requirementId, name: doc.name, plan: built.plan, audit: built.report } };
  },
  timeoutMs: 180_000,
  auditAction: 'ai_quality_fix_plan',
};
