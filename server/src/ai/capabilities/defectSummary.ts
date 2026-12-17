/** AI 能力：缺陷总结（首次生成后固化沿用，重新生成另存历史）。 */
import { now } from '../../db.js';
import type { AsyncQueryable } from '../../db/async.js';
import { getAiConfig, jsonCompletion } from '../client.js';
import { hasPermissionAsync } from '../../rbac.js';
import { getDefectDetail, severityLabel, statusLabel } from '../../modules/defects/index.js';

import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';
import { findDefectProjectId, findLatestDefectSummarySuggestion, insertDefectAiSuggestion } from '../../modules/ai/index.js';

const RESULT_LABEL: Record<string, string> = { passed: '通过', failed: '失败', blocked: '阻塞', skipped: '跳过', unexecuted: '未执行' };

/** 进程内生成锁：同一缺陷同时只允许一次总结生成，防止双击/双开页面重复烧 token。 */
const summaryGenerating = new Set<number>();

function clipField(value: unknown, max: number): string {
  const text = String(Array.isArray(value) ? value.join('\n') : value ?? '').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 总结上下文：只取与缺陷直接相关的资料并逐项限长，控制每次调用的输入 token。 */
function summaryContext(detail: any): Record<string, unknown> {
  const snapshot = detail.snapshot || {};
  return {
    编号: detail.defect_no,
    标题: detail.title,
    严重程度: severityLabel(detail.severity),
    优先级: detail.priority,
    状态: statusLabel(detail.status),
    问题描述: clipField(detail.description, 1200),
    复现步骤: clipField(snapshot.steps, 500),
    预期结果: clipField(snapshot.expected, 300),
    实际结果: clipField(snapshot.actual, 300),
    前置条件: clipField(snapshot.precondition, 200),
    环境: snapshot.environment || undefined,
    关联执行: (detail.executions || []).slice(0, 5).map((item: any) => ({ result: RESULT_LABEL[item.result] || item.result, endpoint: item.endpoint_name, note: clipField(item.note, 200) })),
    最近评论: (detail.comments || []).slice(-5).map((item: any) => ({ user: item.user_name || item.username || '用户', content: clipField(item.content, 200) })),
  };
}

async function latestSummary(database: AsyncQueryable, defectId: number): Promise<any | null> {
  return (await findLatestDefectSummarySuggestion(defectId, database)) || null;
}

/** 结构化总结的归一化：字段缺失容忍，全空视为生成失败。 */
function normalizeSections(output: Record<string, any>): Record<string, any> | null {
  const verifications = output.验证建议 ?? output.verifications;
  const sections = {
    overview: String(output.概述 || output.overview || '').trim(),
    impact: String(output.影响 || output.impact || '').trim(),
    cause: String(output.可能原因 || output.cause || '').trim(),
    verifications: Array.isArray(verifications) ? verifications.map((item: any) => String(item).trim()).filter(Boolean).slice(0, 6) : [],
  };
  const hasContent = sections.overview || sections.impact || sections.cause || sections.verifications.length > 0;
  return hasContent ? sections : null;
}

function buildPrompt(detail: any): string {
  return [
    '请基于以下缺陷资料生成缺陷总结，只返回 JSON：{"概述":"一句话说清问题","影响":"影响范围与严重性说明","可能原因":"最可能的原因，若为推断在句末标注（推测）","验证建议":["建议验证点","建议验证点"]}',
    '硬性要求：全文使用中文（编号、版本号等专有标识除外）；概述不超过 80 字，影响与可能原因各不超过 120 字；验证建议给 2-5 条、每条一句话；只使用资料中出现的信息，缺失的部分不要编造。',
    JSON.stringify(summaryContext(detail)),
  ].join('\n');
}

async function readSummary(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const defectId = Number(ctx.payload.defect_id);
  const row = await latestSummary(ctx.database, defectId);
  if (!row) {
    return { data: { sections: null, summary: null, generating: summaryGenerating.has(defectId) }, cached: true };
  }
  let output: any = {};
  try { output = JSON.parse(row.output_json || '{}') || {}; } catch { output = {}; }
  return {
    data: {
      sections: output.sections || null,
      summary: output.summary || null,
      model: row.model,
      created_at: row.created_at,
      creator_name: row.creator_name || null,
      generating: summaryGenerating.has(defectId),
    },
    cached: true,
  };
}

async function runSummary(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const defectId = Number(ctx.payload.defect_id);
  const detail = await getDefectDetail(defectId);
  if (!detail) throw new CapabilityError(404, 'defect_not_found', '缺陷不存在');
  if (summaryGenerating.has(defectId)) {
    throw new CapabilityError(409, 'generating', '该缺陷正在生成总结，请稍候');
  }

  summaryGenerating.add(defectId);
  try {
    const config = getAiConfig();
    const output = await jsonCompletion(buildPrompt(detail), {
      system: '你是资深测试工程师，擅长从缺陷资料中提炼简明扼要的中文总结，只输出合法 JSON。',
      max_tokens: 900,
      signal: ctx.signal,
    });
    const sections = normalizeSections(output as Record<string, any>);
    if (!sections) throw new CapabilityError(502, 'empty_result', 'AI 未返回有效的总结内容，请重试');
    const created = now();
    const context = summaryContext(detail);
    await insertDefectAiSuggestion({
      defectId,
      projectId: ctx.projectId,
      suggestionType: 'summary',
      inputSnapshot: JSON.stringify(context),
      outputJson: JSON.stringify({ sections }),
      model: config.model,
      createdByUserId: ctx.userKey || null,
    }, ctx.database);
    return { data: { sections, summary: null, model: config.model, created_at: created, generating: false } };
  } finally {
    summaryGenerating.delete(defectId);
  }
}

export const defectSummaryCapability: AiCapabilityDefinition = {
  id: 'defect-summary',
  label: '缺陷 AI 总结',
  description: '从缺陷描述、复现步骤、执行记录与评论中提炼概述、影响、可能原因与验证建议。',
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
  read: async (ctx) => readSummary(ctx),
  run: runSummary,
  timeoutMs: 120_000,
  auditAction: 'ai_defect_summary',
};
