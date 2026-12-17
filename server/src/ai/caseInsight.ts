/** Case insight hashing and AI analysis capability. */
import { createHash } from 'node:crypto';

import { findRequirementPointDetail } from '../modules/cases/index.js';
import { AiError, jsonCompletion } from './client.js';
import { formatRagContext, searchKnowledge } from './knowledge.js';
import { findCaseInsightSource } from '../modules/ai/index.js';

/** 提示词版本：约束变化时递增，使旧缓存按哈希自然失效（不静默重生成，由用户点「生成分析」触发计费）。 */
const CASE_INSIGHT_PROMPT_VERSION = 2;

export interface CaseInsight {
  summary: string;
  points: string[];
  suggestions: string[];
  risks: string[];
  /** 需求依据：本次分析实际引用的需求原文/需求点片段，供界面展示 */
  requirement_basis: Array<{ source_type: string; source_id: number; title: string; excerpt: string }>;
}

function toStrArr(v: any): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x).trim()).filter(Boolean).slice(0, 10);
}

/** 把 markdown 行清洗成可读文本：表格行转「列：列」，去分隔行/标题符/加粗/行内代码 */
function stripMarkdownLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (/^\|?[\s:|-]+\|?$/.test(trimmed) && trimmed.includes('-')) return '';
      if (trimmed.startsWith('|')) {
        return trimmed
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join('：');
      }
      return trimmed
        .replace(/^#{1,6}\s+/, '')
        .replace(/^[-*+]\s+/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1');
    })
    .filter(Boolean)
    .join('\n');
}

/** 生成通顺的摘录：清洗 markdown 后修整到句界——开头 60 字内有句读就从句读后起，结尾取窗口内最后一个句读，避免半句起止 */
function readableExcerpt(content: string, max = 400): string {
  const cleaned = stripMarkdownLines(String(content || ''));
  if (cleaned.length <= max) return cleaned;
  const head = cleaned.slice(0, 60);
  const startBreak = Math.max(head.lastIndexOf('。'), head.lastIndexOf('！'), head.lastIndexOf('？'), head.lastIndexOf('；'), head.lastIndexOf('\n'));
  let text = startBreak > 0 ? cleaned.slice(startBreak + 1).trim() : cleaned;
  if (text.length > max) {
    const window = text.slice(0, max);
    const endBreak = Math.max(window.lastIndexOf('。'), window.lastIndexOf('！'), window.lastIndexOf('？'), window.lastIndexOf('；'));
    text = endBreak > max * 0.4 ? window.slice(0, endBreak + 1) : window;
  }
  return text;
}

function parseJsonValue(value: unknown, fallback: unknown = null): unknown {
  if (typeof value !== 'string') return value ?? fallback;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function normalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeForHash);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, normalizeForHash(item)])
    );
  }
  return typeof value === 'string' ? value.trim() : value ?? null;
}

/**
 * 根据所有会影响模型提示词的字段生成哈希。
 * 哈希独立于 updated_at，避免历史或导入用例错误复用过期分析结果。
 */
export async function buildCaseInsightHash(caseId: number): Promise<{ caseId: number; projectId: number; contentHash: string }> {
  const row = await findCaseInsightSource(caseId);
  if (!row) throw new AiError('用例不存在');

  const input = normalizeForHash({
    prompt_version: CASE_INSIGHT_PROMPT_VERSION,
    title: row.title,
    external_id: row.external_id,
    module_path: [row.module1_name, row.module2_name, row.module3_name].filter(Boolean),
    priority: row.priority,
    type: row.type,
    status: row.status,
    tags: parseJsonValue(row.tags, []),
    precondition: row.precondition,
    steps: parseJsonValue(row.steps, []),
    expected: row.expected,
    custom: parseJsonValue(row.custom, {}),
    requirement: row.requirement_point_id
      ? {
          point_id: row.requirement_point_id,
          point_title: row.requirement_point_title,
          point_description: row.requirement_point_description,
          point_priority: row.requirement_point_priority,
          point_status: row.requirement_point_status,
          document_name: row.requirement_name,
          document_version: row.requirement_version,
          document_description: row.requirement_description,
          document_content: row.requirement_raw_content,
          document_updated_at: row.requirement_updated_at,
        }
      : null,
  });
  return {
    caseId: Number(row.id),
    projectId: Number(row.project_id),
    contentHash: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
  };
}

export async function analyzeCase(caseId: number): Promise<CaseInsight> {
  const row = await findCaseInsightSource(caseId) as any;
  if (!row) throw new AiError('用例不存在');
  let custom: any = {};
  try {
    custom = JSON.parse(row.custom || '{}');
  } catch {}
  const modulePath = [row.module1_name, row.module2_name, row.module3_name].filter(Boolean).join(' / ') || '未分类';
  // 关联需求点上下文（需求描述）
  let requirementCtx = '';
  const requirementBasis: CaseInsight['requirement_basis'] = [];
  if (row.requirement_point_id) {
    const rp = await findRequirementPointDetail(Number(row.requirement_point_id)) as any;
    if (rp) {
      requirementCtx =
        `【关联需求文档】${rp.requirement_name || ''}\n` +
        `【关联需求点】${rp.title || ''}\n` +
        (rp.description ? `【需求点描述】${rp.description}\n` : '') +
        `【需求点优先级】${rp.priority || ''}  状态: ${rp.status === 'open' ? '待确认' : rp.status === 'clarifying' ? '澄清中' : '已确认'}`;
      // 已落链的用例：需求点本身就是第一依据，置顶展示
      requirementBasis.push({
        source_type: 'requirement_point',
        source_id: Number(rp.id),
        title: rp.requirement_name ? `${rp.requirement_name} · ${rp.title}` : String(rp.title || ''),
        excerpt: readableExcerpt(rp.description || rp.title || ''),
      });
    }
  }
  // 需求依据检索：标题 + 预期结果作为查询信号，定向取需求原文与需求点片段（无关联也能给出出处）
  const basisQuery = `${row.title || ''} ${row.expected || ''}`.trim().slice(0, 300);
  const [docHits, pointHits] = await Promise.all([
    searchKnowledge(row.project_id, basisQuery, 3, { sourceType: 'requirement' }).catch(() => []),
    searchKnowledge(row.project_id, basisQuery, 3, { sourceType: 'requirement_point' }).catch(() => []),
  ]);
  for (const hit of [...pointHits, ...docHits]) {
    if (requirementBasis.length >= 3) break;
    if (requirementBasis.some((item) => item.source_type === hit.source_type && item.source_id === hit.source_id)) continue;
    requirementBasis.push({
      source_type: String(hit.source_type),
      source_id: Number(hit.source_id),
      title: String(hit.title || '项目需求'),
      excerpt: readableExcerpt(hit.content as string),
    });
  }
  const requirementBasisBlock = requirementBasis.length
    ? `【需求依据（检索自项目需求库）】\n${requirementBasis.map((item, index) => `${index + 1}. ${item.title}\n${item.excerpt}`).join('\n')}`
    : '';
  const prompt = [
    requirementCtx,
    requirementBasisBlock,
    `【用例标题】${row.title || ''}`,
    `【用例编号】${row.external_id || `PROJECT-GENERAL-${String(row.id).padStart(6, '0')}`}`,
    `【模块】${modulePath}`,
    `【优先级】${row.priority || ''}  【类型】${row.type || ''}  【状态】${row.status || ''}`,
    row.tags ? `【标签】${(() => { try { return JSON.parse(row.tags || '[]').join('、'); } catch { return row.tags; } })()}` : '',
    row.precondition ? `【前置条件】${row.precondition}` : '',
    custom.test_data ? `【测试数据】${custom.test_data}` : '',
    `【测试步骤】\n${(() => { try { return (JSON.parse(row.steps || '[]') as string[]).map((s, i) => `${i + 1}. ${s}`).join('\n'); } catch { return row.steps; } })()}`,
    `【预期结果】${row.expected || ''}`,
    custom.remark ? `【备注】${custom.remark}` : '',
    custom.actual_result ? `【实际结果】${custom.actual_result}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const ragContext = formatRagContext(await searchKnowledge(row.project_id, row.title || '', 4).catch(() => []));
  const system =
    '你是资深测试专家。请通读上面的测试用例（可能包含关联的需求描述与需求依据），输出对用例的理解与改进建议。' +
    (ragContext ? `\n${ragContext}` : '') +
    '若提供了关联需求或【需求依据】，请结合其原文分析：判断用例是否完整覆盖需求点、是否存在与需求不符或遗漏的场景。' +
    '输出 JSON 对象，格式: {"summary": "一句话概括该用例验证的核心业务场景，40字以内", ' +
    '"points": ["对用例的理解要点，2-3条，每条一句话40字以内"], ' +
    '"suggestions": ["最有价值的改进建议，最多3条，按重要性降序，宁少勿滥；每条一句话40字以内，聚焦最值得做的补充（边界/异常场景、测试数据、步骤描述问题）；没有则空数组"], ' +
    '"risks": ["最主要的风险或遗漏，最多2条，每条一句话40字以内；没有则空数组"]}。' +
    '要求：结合标题、步骤、测试数据、预期结果、需求描述等信息，只输出最重要的内容，简洁专业，不要编造。';
  const result = await jsonCompletion(prompt, { system, max_tokens: 1200 });
  return {
    summary: String(result?.summary || '').trim(),
    points: toStrArr(result?.points),
    suggestions: toStrArr(result?.suggestions),
    risks: toStrArr(result?.risks),
    requirement_basis: requirementBasis,
  };
}