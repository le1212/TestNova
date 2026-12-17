/**
 * 执行页 AI 一键维护：一句话 → 字段级修改建议。
 * 只生成草稿供人工应用到表单，不直接写库；最终保存仍走执行页维护链路。
 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { insertCaseAiSuggestion } from '../services/access.js';
import { AiError, getAiConfig, jsonCompletion } from '../../../ai/client.js';
import { logAudit } from '../../platform/public.js';
import {
  buildInstructionMaintainPrompt,
  collectInstructionContextForRoute,
  findInstructionRangeMisread,
  InstructionMaintainError,
  parseInstructionMaintainOutput,
} from '../services/index.js';
import { guardMaintenanceTarget, parseMaintenanceIds } from './maintenanceAccess.js';
import { reply } from '../../../http/reply.js';

const SOURCE = 'execution_instruction';
const MAX_OUTPUT_TOKENS = 1800;

export function registerExecutionCaseAiMaintainRoutes(router: Router): void {
  router.post('/rounds/:roundId/cases/:caseId/ai-maintain-draft', async (ctx: AppContext) => {
    const ids = parseMaintenanceIds(ctx);
    if (!ids) return;
    const { roundId, caseId } = ids;
    const target = await guardMaintenanceTarget(ctx, roundId, caseId);
    if (!target) return;
    const { user } = target;
    const instruction = String(ctx.request.body?.instruction || '').trim();
    if (!instruction) {
      reply(ctx, 400, { error: '请先输入一句维护说明' });
      return;
    }

    let context;
    let prompt: string;
    try {
      context = await collectInstructionContextForRoute(roundId, caseId, ctx.request.body?.base || null);
      prompt = buildInstructionMaintainPrompt(context, instruction);
    } catch (error: unknown) {
      if (error instanceof InstructionMaintainError) {
        const status = error.code === 'round_not_found' || error.code === 'case_not_found'
          ? 404
          : error.code === 'too_long'
            ? 409
            : 400;
        reply(ctx, status, { error: error.message, code: error.code });
        return;
      }
      throw error;
    }

    const config = getAiConfig();
    let output: Record<string, unknown>;
    try {
      output = await jsonCompletion(prompt, {
        system: '你是资深测试工程师。用户用一句话要求维护用例；只返回必要字段的修改，严格区分用例写法问题与产品缺陷，输出合法 JSON。',
        max_tokens: MAX_OUTPUT_TOKENS,
        expectedKeys: ['triage'],
        // 结构化改写任务：固定温度，避免同一句话两次生成出现字段取舍不一致
        temperature: 0,
      }) as Record<string, unknown>;
    } catch (error: unknown) {
      if (error instanceof AiError) {
        reply(ctx, 502, { error: error.message });
        return;
      }
      console.error(`[execution-ai-maintain] 轮次 ${roundId} 用例 ${caseId} 调用模型失败：`, error);
      reply(ctx, 502, { error: 'AI 生成失败，请稍后重试' });
      return;
    }

    const result = parseInstructionMaintainOutput(output, context.current);
    if (!result) {
      reply(ctx, 502, { error: 'AI 返回的内容无法解析，请重试' });
      return;
    }
    const rangeMisreads = findInstructionRangeMisread(instruction, result.changes);
    if (rangeMisreads.length) {
      logAudit(
        user.display_name || user.username,
        'ai_execution_maintain_range_misread',
        `case:${caseId}`,
        `数值范围被误读为负数，已拒绝生成：${rangeMisreads.join('；')}`
      );
      reply(ctx, 409, {
        error: 'AI 把数值范围的连字符误识别为负号，请重新生成',
        code: 'range_misread',
        details: rangeMisreads,
      });
      return;
    }

    let suggestionId: number | null = null;
    let createdAt: string | null = null;
    if (result.triage === 'change_case' && result.changes.length) {
      try {
        const saved = await insertCaseAiSuggestion({
          caseId,
          projectId: target.caseRow.project_id,
          inputSnapshot: JSON.stringify({
            current: context.current,
            instruction,
            requirement: context.requirement,
            live_differs: context.live_differs,
            warnings: context.warnings,
          }),
          outputJson: JSON.stringify({ triage: result.triage, changes: result.changes, notes: result.notes }),
          model: config.model,
          createdByUserId: user.id || null,
          source: SOURCE,
          evidenceJson: JSON.stringify({
            round_id: roundId,
            requirement_point_id: context.requirement?.point_id ?? null,
            triage: result.triage,
            changed_fields: result.changes.map((change) => change.field),
            warnings: context.warnings,
          }),
        });
        suggestionId = saved.id;
        createdAt = saved.created_at;
      } catch (error: unknown) {
        console.error(`[execution-ai-maintain] 轮次 ${roundId} 用例 ${caseId} 保存草稿失败：`, error);
        reply(ctx, 500, { error: 'AI 建议保存失败，请稍后重试' });
        return;
      }
    }

    logAudit(
      user.display_name || user.username,
      'ai_execution_maintain_draft',
      `case:${caseId}`,
      `执行页 AI 一键维护：${result.triage}` +
        `${result.changes.length ? `（${result.changes.map((change) => change.label).join('、')}）` : ''}` +
        `${result.dropped.length ? `（忽略越界字段 ${result.dropped.join('、')}）` : ''}`
    );

    ctx.body = {
      id: suggestionId,
      source: SOURCE,
      triage: result.triage,
      changes: result.changes,
      dropped: result.dropped,
      notes: result.notes,
      placeholders: result.placeholders,
      requirement: context.requirement ? {
        point_id: context.requirement.point_id,
        point_title: context.requirement.point_title,
        document_name: context.requirement.document_name,
        document_version: context.requirement.document_version,
      } : null,
      warnings: context.warnings,
      model: config.model,
      created_at: createdAt,
    };
  });
}
