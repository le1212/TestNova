/** AI 能力：缺陷修改建议（结构化草稿，需人工审核后应用）。 */
import { jsonCompletion } from '../client.js';
import { hasPermissionAsync } from '../../rbac.js';
import { getDefectDetail } from '../../modules/defects/index.js';

import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition } from './types.js';
import { findDefectProjectId, insertDefectAiSuggestion } from '../../modules/ai/index.js';

export const defectDraftCapability: AiCapabilityDefinition = {
  id: 'defect-draft',
  label: '缺陷 AI 修改建议',
  description: '基于缺陷资料生成标题、描述、严重程度、优先级等结构化修改建议，只生成草稿。',
  inputSchema: {
    type: 'object',
    properties: { defect_id: { type: 'integer', description: '缺陷 ID' } },
    required: ['defect_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findDefectProjectId(Number(input.defect_id), database);
    if (!row) throw new CapabilityError(404, 'defect_not_found', '缺陷不存在');
    return Number(row.project_id) || null;
  },
  authorize: async (ctx) => {
    if (!await hasPermissionAsync(ctx.userKey, 'bug.read', ctx.projectId, ctx.database)) {
      throw new CapabilityError(403, 'permission_denied', '缺少权限：bug.read');
    }
  },
  run: async (ctx) => {
    const defectId = Number(ctx.payload.defect_id);
    const detail = await getDefectDetail(defectId);
    if (!detail) throw new CapabilityError(404, 'defect_not_found', '缺陷不存在');
    const prompt = `请基于以下测试缺陷资料生成可审核的修改建议，只返回 JSON：{"title":"","description":"","severity":"critical|high|medium|low","priority":"P0|P1|P2|P3","missing_information":[],"suggestions":[]}。不要编造资料。\n当前缺陷：${JSON.stringify({ title: detail.title, description: detail.description, severity: detail.severity, priority: detail.priority, snapshot: detail.snapshot, cases: detail.cases, executions: detail.executions.map((item: any) => ({ result: item.result, note: item.note, snapshot: item.snapshot })) })}`;
    const output = await jsonCompletion(prompt, {
      system: '你是资深测试工程师，输出结构化、可审阅的缺陷修改建议。',
      max_tokens: 2400,
      signal: ctx.signal,
    });
    const id = await insertDefectAiSuggestion({
      defectId,
      projectId: ctx.projectId,
      suggestionType: 'optimize',
      inputSnapshot: JSON.stringify(detail.snapshot),
      outputJson: JSON.stringify(output || {}),
      model: null,
      createdByUserId: ctx.userKey || null,
    }, ctx.database);
    return { data: { id, output } };
  },
  timeoutMs: 120_000,
  auditAction: 'ai_defect_draft',
};
