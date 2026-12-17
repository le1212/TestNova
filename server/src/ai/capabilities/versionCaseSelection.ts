/** AI 能力：按自然语言筛选版本用例（只返回候选，不写版本）。 */
import { selectVersionCases } from '../agent.js';

import type { AiCapabilityDefinition } from './types.js';
import { listCaseSummariesByIds } from '../../modules/ai/index.js';

export const versionCaseSelectionCapability: AiCapabilityDefinition = {
  id: 'version-case-selection',
  label: '版本用例 AI 筛选',
  description: '按自然语言需求从用例库筛选版本候选用例，返回用例清单与筛选理由。',
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'integer', description: '项目 ID' },
      description: { type: 'string', description: '筛选需求描述' },
      version_id: { type: 'integer', description: '版本 ID（仅用于调用方展示，不参与筛选）' },
    },
    required: ['project_id', 'description'],
  },
  resolveProjectId: (input) => Number(input.project_id),
  run: async (ctx) => {
    const { case_ids, reason } = await selectVersionCases({
      projectId: ctx.projectId,
      description: String(ctx.payload.description || ''),
    });
    // 模型给出的 ID 不可信：只回传当前项目内真实存在且未删除的用例，避免跨项目信息泄露
    const rows = await listCaseSummariesByIds(case_ids, ctx.projectId, ctx.database);
    return { data: { case_ids: rows.map((row) => Number(row.id)), reason, cases: rows } };
  },
  timeoutMs: 180_000,
  auditAction: 'ai_select_version_cases',
};
