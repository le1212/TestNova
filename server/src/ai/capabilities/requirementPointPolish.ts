/** AI 能力：需求点描述润色（仅手动创建的需求文档，只生成建议不写库）。 */
import { AiError, jsonCompletion } from '../client.js';
import { now } from '../../db.js';
import {
  cacheUsable,
  completedPolish,
  isManualDoc,
  MAX_DESCRIPTION_CHARS,
  MAX_NOTE_CHARS,
  MAX_NOTES,
  MAX_SUMMARY_CHARS,
  POLISH_PROMPT_VERSION,
  polishLocks,
  polishSourceHash,
  findRequirementPointPolishCacheAsync,
  findRequirementPointPolishContextAsync,
} from '../../modules/requirements/index.js';
import { findRequirementRowAsync } from '../../modules/requirements/public.js';

import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';
import { completeRequirementPointPolish, failRequirementPointPolish, startRequirementPointPolish } from '../../modules/ai/index.js';

async function loadPoint(ctx: ResolvedCapabilityContext) {
  const requirementId = Number(ctx.payload.requirement_id);
  const pointId = Number(ctx.payload.point_id);
  const doc = await findRequirementRowAsync(requirementId, ctx.database);
  const point = await findRequirementPointPolishContextAsync(pointId, requirementId, ctx.database);
  return { doc, point };
}

async function readPolish(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const { doc, point } = await loadPoint(ctx);
  if (!doc || !point || !isManualDoc(doc.source_file)) return { data: { exists: false } };
  const existing = await findRequirementPointPolishCacheAsync(point.id, ctx.database);
  if (cacheUsable(existing, polishSourceHash(point))) {
    return { data: { exists: true, polish: completedPolish(existing) }, cached: true };
  }
  return { data: { exists: false } };
}

async function runPolish(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const { doc, point } = await loadPoint(ctx);
  if (!doc || !point) throw new CapabilityError(404, 'point_not_found', '需求点不存在');
  if (!isManualDoc(doc.source_file)) {
    throw new CapabilityError(400, 'imported_document', '仅手动创建的需求文档支持 AI 润色；导入文档的需求点应与原文保持一致');
  }
  const sourceHash = polishSourceHash(point);
  const existing = await findRequirementPointPolishCacheAsync(point.id, ctx.database);
  if (ctx.payload.force !== true && cacheUsable(existing, sourceHash)) {
    return { data: { cached: true, polish: completedPolish(existing) }, cached: true };
  }
  if (polishLocks.has(Number(point.id))) {
    throw new CapabilityError(409, 'polishing', '该需求点正在润色，请稍候');
  }
  try {
    polishLocks.add(Number(point.id));
    await startRequirementPointPolish({
      projectId: Number(doc.project_id),
      requirementId: Number(doc.id),
      pointId: Number(point.id),
      sourceHash,
      promptVersion: POLISH_PROMPT_VERSION,
    }, ctx.database);

    const prompt = [
      `【所属需求文档】${doc.name || ''}${doc.version ? `（${doc.version}）` : ''}`,
      `【需求点标题】${point.title}`,
      `【当前描述】\n${point.description || '（暂无描述，请根据标题给出专业的需求描述）'}`,
      `【优先级】${point.priority || 'P2'}  【分类】${point.category || '未分类'}  【状态】${point.status || 'open'}`,
      '输出中文 JSON 对象，格式: {"description": "润色后的完整描述", "summary": "一句话说明主要改进点，不超过40字", "notes": ["待确认或说明，最多3条，每条不超过60字"]}。',
      '润色要求：',
      '1. 以资深产品经理的视角重组表达：明确背景与目标、行为规则、边界与异常情形，补齐缺失的主语、触发条件和预期结果。',
      '2. 只润色给定描述，不得新增或删除需求范围；不得编造数值、文案、规则或新功能。',
      '3. 原文含糊之处不得擅自补全为确定结论，放入 notes 作为待确认问题。',
      '4. 使用短段落与以 - 或 1. 开头的条目；不使用 # 标题、表格、加粗等 Markdown 语法。',
      '5. 长度控制在当前描述的 0.5 到 3 倍之间；当前无描述时给出一版简明完整的描述。',
    ].join('\n\n');
    const result = await jsonCompletion(prompt, {
      system: '你是资深产品经理。只润色给定的单个需求点描述，不得引入其他需求点或文档内容；只输出合法 JSON。',
      max_tokens: 2000,
      signal: ctx.signal,
    });
    const description = String(result?.description || '').trim();
    if (!description) throw new AiError('AI 未返回有效的润色描述，请重试');
    if (description.length > MAX_DESCRIPTION_CHARS) {
      throw new AiError(`润色结果超过 ${MAX_DESCRIPTION_CHARS} 字符上限，请重试`);
    }
    const polish = {
      description,
      summary: String(result?.summary || '').trim().slice(0, MAX_SUMMARY_CHARS),
      notes: (Array.isArray(result?.notes) ? result.notes : [])
        .map((item: any) => String(item).trim())
        .filter(Boolean)
        .slice(0, MAX_NOTES)
        .map((item: string) => item.slice(0, MAX_NOTE_CHARS)),
    };
    await completeRequirementPointPolish({
      pointId: Number(point.id),
      sourceHash,
      promptVersion: POLISH_PROMPT_VERSION,
      contentJson: JSON.stringify(polish),
      createdByUserId: ctx.userKey || null,
    }, ctx.database);
    return { data: { cached: false, polish: { ...polish, updated_at: now() } } };
  } catch (error) {
    await failRequirementPointPolish(
      Number(point.id),
      String(error instanceof Error ? error.message : error),
      ctx.database,
    );
    throw error;
  } finally {
    polishLocks.delete(Number(point.id));
  }
}

export const requirementPointPolishCapability: AiCapabilityDefinition = {
  id: 'requirement-point-polish',
  label: '需求点 AI 润色',
  description: '以资深产品经理视角润色单个需求点描述，只生成建议，采用仍走人工确认。',
  inputSchema: {
    type: 'object',
    properties: {
      requirement_id: { type: 'integer', description: '需求文档 ID' },
      point_id: { type: 'integer', description: '需求点 ID' },
      force: { type: 'boolean', description: '忽略缓存重新润色' },
    },
    required: ['requirement_id', 'point_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findRequirementPointPolishContextAsync(
      Number(input.point_id),
      Number(input.requirement_id),
      database,
    );
    if (!row) throw new CapabilityError(404, 'point_not_found', '需求点不存在');
    return Number(row.project_id) || null;
  },
  read: readPolish,
  run: runPolish,
  timeoutMs: 120_000,
  auditAction: 'ai_requirement_point_polish',
};
