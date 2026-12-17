/** 面向业务领域的知识检索封装，供 Agent 和接口路由复用。 */
import type { AgentTool, ToolContext, ToolResult } from './types.js';
import { searchRag, startProjectIndex, type RagSearchScope } from './rag.js';

export interface KnowledgeHit {
  chunk_id: number;
  source_type: string;
  source_id: number;
  title: string;
  content: string;
  score: number;
  vector_score: number | null;
  match: 'vector' | 'keyword' | 'hybrid';
}

export async function searchKnowledge(projectId: number, query: string, limit = 8, scope: RagSearchScope = {}): Promise<KnowledgeHit[]> {
  const hits = await searchRag(projectId, query, limit, scope);
  return hits.map((hit) => ({
    chunk_id: hit.chunkId,
    source_type: hit.sourceType,
    source_id: hit.sourceId,
    title: hit.title,
    content: hit.content,
    score: hit.score,
    vector_score: hit.vectorScore,
    match: hit.match,
  }));
}

export function formatRagContext(hits: KnowledgeHit[]): string {
  if (!hits.length) return '';
  return [
    '以下内容来自当前项目知识库。只能将其作为事实依据；无法确认的内容必须明确说明。',
    ...hits.slice(0, 6).map((hit, index) => `[资料${index + 1}][${hit.source_type}#${hit.source_id}][chunk:${hit.chunk_id}] ${hit.title}\n${hit.content.slice(0, 1200)}`),
  ].join('\n\n');
}

export const searchRequirementsTool: AgentTool = {
  name: 'search_requirements',
  description: '检索当前项目 RAG 知识库（需求文档、需求点、AI 分析结果、测试用例），默认不含接口用例。要按语义查找项目里已有的接口用例（例如「有没有测过类似的接口」），传 source_type = "api_case"。',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '要检索的业务场景、功能、规则或测试问题' },
      limit: { type: 'integer', description: '返回条数，默认 8，最大 20' },
      source_type: { type: 'string', description: '可选来源类型：requirement、requirement_point、requirement_point_analysis、case、api_case（接口用例，默认检索不含）' },
      source_id: { type: 'integer', description: '可选来源 ID' },
      查询内容: { type: 'string', description: '兼容旧调用的查询字段' },
      条数上限: { type: 'integer', description: '兼容旧调用的条数限制字段' },
    },
    required: [],
  },
  isReadOnly: () => true,
  call(input: any, ctx: ToolContext): Promise<ToolResult> {
    if (!ctx.projectId) return Promise.resolve({ success: false, error: '缺少项目上下文' });
    const query = String(input.query || input.查询内容 || '').trim();
    const limit = Math.min(20, Math.max(1, Number(input.limit || input.条数上限) || 8));
    if (!query) return Promise.resolve({ success: false, error: '查询内容不能为空' });
    return searchKnowledge(ctx.projectId, query, limit, {
      sourceType: input.source_type || undefined,
      sourceId: input.source_id ? Number(input.source_id) : undefined,
    }).then((hits) => ({
      success: true,
      data: {
        match: hits[0]?.match || 'none',
        results: hits.map((hit) => ({ source_type: hit.source_type, source_id: hit.source_id, title: hit.title, content: hit.content, score: hit.score, vector_score: hit.vector_score })),
      },
    }));
  },
};

export async function requestKnowledgeReindex(projectId: number, force = false) {
  return startProjectIndex(projectId, force);
}
