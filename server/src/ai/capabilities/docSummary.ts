/** AI 能力：需求文档理解摘要（缓存优先，手动重算才计费）。 */
import { generateDocSummary, getDocSummary } from '../docSummary.js';
import { findRequirementRowAsync } from '../../modules/requirements/public.js';
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';

async function readSummary(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const requirementId = Number(ctx.payload.requirement_id);
  const { status, summary, row } = await getDocSummary(requirementId, ctx.database as any);
  return {
    data: {
      exists: status !== 'none',
      status,
      summary,
      updated_at: row?.updated_at || null,
    },
    cached: status === 'completed',
  };
}

async function runSummary(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const requirementId = Number(ctx.payload.requirement_id);
  try {
    const summary = await generateDocSummary(requirementId, ctx.userKey ?? null, ctx.database as any);
    return { data: { exists: true, status: 'completed', summary } };
  } catch (error) {
    if (error instanceof Error && error.message.includes('正在生成')) {
      throw new CapabilityError(409, 'running', error.message);
    }
    throw error;
  }
}

export const docSummaryCapability: AiCapabilityDefinition = {
  id: 'doc-summary',
  label: '需求文档 AI 理解摘要',
  description: '生成需求文档的主题、章节与关键规则摘要，供测试点提取与用例生成共享。',
  inputSchema: {
    type: 'object',
    properties: { requirement_id: { type: 'integer', description: '需求文档 ID' } },
    required: ['requirement_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findRequirementRowAsync(Number(input.requirement_id), database);
    if (!row) throw new CapabilityError(404, 'requirement_not_found', '需求文档不存在');
    return Number(row.project_id) || null;
  },
  read: readSummary,
  run: runSummary,
  timeoutMs: 120_000,
  auditAction: 'ai_doc_summary',
};
