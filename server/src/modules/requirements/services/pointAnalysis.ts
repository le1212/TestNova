/** 需求点深度分析的缓存口径、并发锁与结果归一化：路由、AI 能力共用。 */
import { requirementPointSourceHash } from './pointHash.js';

export const analysisLocks = new Set<number>();

/** 提示词 v3：各分区条数上限，与提示词约束一致，防止模型越权多列。 */
export const ANALYSIS_SECTION_LIMITS = {
  understanding: 3,
  acceptance_criteria: 3,
  risks: 3,
  test_scenarios: 5,
  coverage_suggestions: 2,
} as const;

/** 引用来源不再让模型生成：检索本就在服务端完成，直接落命中结果（零 token）。 */
export const ANALYSIS_SOURCE_EXCERPT_MAX = 120;

export function analysisSourceHash(point: {
  id: number;
  requirement_id: number;
  title: string;
  description: string | null;
  priority: string;
  category: string | null;
  status: string;
}): string {
  return requirementPointSourceHash(point);
}

export function normalizeRequirementAnalysis(
  value: any,
  pointId: number,
  hits: Array<{ source_type: any; source_id: any; chunk_id: any; title?: string; content?: string }>,
) {
  const textValue = (item: any): string => {
    if (item === null || item === undefined) return '';
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') return String(item).trim();
    if (Array.isArray(item)) return item.map(textValue).filter(Boolean).join(' ').trim();
    if (typeof item === 'object') return textValue(item.text || item.content || item.description || item.title || item.name || item.value);
    return '';
  };
  const list = (input: any, limit: number) => Array.isArray(input) ? input.map(textValue).filter(Boolean).slice(0, limit) : [];
  return {
    requirement_point_id: pointId,
    understanding: list(value?.understanding || value?.需求理解, ANALYSIS_SECTION_LIMITS.understanding),
    acceptance_criteria: list(value?.acceptance_criteria || value?.验收关注点, ANALYSIS_SECTION_LIMITS.acceptance_criteria),
    risks: list(value?.risks || value?.风险与歧义, ANALYSIS_SECTION_LIMITS.risks),
    test_scenarios: list(value?.test_scenarios || value?.建议测试场景, ANALYSIS_SECTION_LIMITS.test_scenarios),
    coverage_suggestions: list(value?.coverage_suggestions || value?.已有用例覆盖建议, ANALYSIS_SECTION_LIMITS.coverage_suggestions),
    sources: hits.map((hit) => ({
      source_id: `${hit.source_type}#${hit.source_id}:${hit.chunk_id}`,
      title: String(hit.title || ''),
      excerpt: String(hit.content || '').trim().slice(0, ANALYSIS_SOURCE_EXCERPT_MAX),
    })),
  };
}

/** 读取已完成分析的缓存载荷；content_json 损坏时按空内容处理。 */
export function completedAnalysis(existing: any) {
  let content: any = {};
  try { content = JSON.parse(existing.content_json || '{}'); } catch { content = {}; }
  return {
    ...content,
    code: existing.code,
    type: existing.analysis_type,
    category: existing.category,
    schema_version: existing.schema_version,
    status: existing.status,
    updated_at: existing.updated_at,
  };
}
