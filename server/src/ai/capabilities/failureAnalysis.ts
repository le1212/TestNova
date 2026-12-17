/** AI 能力：失败分析（按轮次生成缺陷建议，只产出建议，不建缺陷）。 */
import { analyzeFailures } from '../agent.js';
import { hasPermissionAsync } from '../../rbac.js';
import { findRoundWithProject } from '../../modules/execution/public.js';
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition } from './types.js';

export const failureAnalysisCapability: AiCapabilityDefinition = {
  id: 'failure-analysis',
  label: '失败用例 AI 分析',
  description: '分析轮次失败用例并生成缺陷建议与失败归因，只产出建议，不改执行记录。',
  inputSchema: {
    type: 'object',
    properties: { round_id: { type: 'integer', description: '执行轮次 ID' } },
    required: ['round_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findRoundWithProject(Number(input.round_id), database);
    if (!row) throw new CapabilityError(404, 'round_not_found', '轮次不存在');
    return Number(row.project_id) || null;
  },
  authorize: async (ctx) => {
    if (!await hasPermissionAsync(ctx.userKey, 'execution.read', ctx.projectId, ctx.database)) {
      throw new CapabilityError(403, 'permission_denied', '缺少权限：execution.read');
    }
  },
  run: async (ctx) => ({
    data: await analyzeFailures(ctx.projectId, Number(ctx.payload.round_id)),
  }),
  timeoutMs: 300_000,
  auditAction: 'ai_analyze_failures',
};
