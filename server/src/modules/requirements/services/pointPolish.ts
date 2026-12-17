/** 需求点 AI 润色的缓存口径与并发锁：路由、AI 能力共用。 */
import { requirementPointSourceHash } from './pointHash.js';
import { ApiError } from '../../../errors.js';
import { now } from '../../../db.js';
import { logAudit } from '../../platform/public.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { markRequirementAnalysisStale } from './staleness.js';
import {
  findRequirementPointPolishCacheAsync,
  findRequirementPointPolishContextAsync,
} from '../repositories/points.js';
import { updateRequirementPointDescription } from '../repositories/pointQueries.js';

/** 润色提示词版本：提示词约束变化时递增，使全部历史缓存失效。 */
export const POLISH_PROMPT_VERSION = 1;
/** 润色结果的描述硬上限：远大于模型 max_tokens 的实际产出，只兜底异常输出。 */
export const MAX_DESCRIPTION_CHARS = 8000;
export const MAX_SUMMARY_CHARS = 60;
export const MAX_NOTES = 3;
export const MAX_NOTE_CHARS = 80;

export const polishLocks = new Set<number>();

/** 手动创建的文档（无来源文件）才可润色：导入文档的需求点与原文具有来源一致性。 */
export function isManualDoc(sourceFile: unknown): boolean {
  return !String(sourceFile || '').trim();
}

/** 提示词输入的缓存指纹：任一输入变化即重新生成，与深度分析的 source_hash 字段口径一致。 */
export function polishSourceHash(point: {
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

export function completedPolish(existing: any) {
  let content: any = {};
  try { content = JSON.parse(existing.content_json || '{}'); } catch { content = {}; }
  return {
    description: String(content.description || ''),
    summary: String(content.summary || ''),
    notes: Array.isArray(content.notes) ? content.notes.map(String).filter(Boolean).slice(0, MAX_NOTES) : [],
    updated_at: existing.updated_at,
  };
}

/** 缓存有效判定：已完成 + 指纹一致 + 提示词版本一致，三者缺一都重新生成。 */
export function cacheUsable(existing: any, sourceHash: string): boolean {
  return Boolean(existing
    && existing.status === 'completed'
    && existing.source_hash === sourceHash
    && existing.prompt_version >= POLISH_PROMPT_VERSION);
}


/** 采用润色建议：仅手动创建的文档、指纹必须与缓存一致，采用后标记深度分析过期。 */
export async function applyRequirementPointPolish(
  pointId: number,
  requirementId: number,
  description: string,
  user: { display_name?: string; username?: string } | undefined,
): Promise<{ ok: true }> {
  if (!description) throw new ApiError(400, '润色描述不能为空', { error: '润色描述不能为空' });
  if (description.length > MAX_DESCRIPTION_CHARS) {
    throw new ApiError(400, `润色描述超过 ${MAX_DESCRIPTION_CHARS} 字符上限`, { error: `润色描述超过 ${MAX_DESCRIPTION_CHARS} 字符上限` });
  }
  const point = await findRequirementPointPolishContextAsync(pointId, requirementId);
  if (!point) throw new ApiError(404, '需求点不存在', { error: '需求点不存在' });
  if (!isManualDoc(point.source_file)) {
    throw new ApiError(400, '仅手动创建的需求文档支持 AI 润色；导入文档的需求点应与原文保持一致', {
      error: '仅手动创建的需求文档支持 AI 润色；导入文档的需求点应与原文保持一致',
    });
  }
  const cached = await findRequirementPointPolishCacheAsync(point.id);
  if (!cacheUsable(cached, polishSourceHash(point)) || completedPolish(cached).description !== description) {
    throw new ApiError(409, '润色建议已过期（需求点内容已变化），请重新润色后再采用', {
      error: '润色建议已过期（需求点内容已变化），请重新润色后再采用',
    });
  }
  const previousLength = String(point.description || '').length;
  await updateRequirementPointDescription(point.id, description, now());
  // 描述变化使该点的深度分析缓存过期（其 source_hash 覆盖描述）
  await markRequirementAnalysisStale(Number(point.requirement_id), Number(point.id));
  if (point.project_id) scheduleProjectIndex(Number(point.project_id));
  logAudit(
    user?.display_name || user?.username,
    'req_point_polish_apply',
    `point:${point.id}`,
    `AI 润色描述已采用：${previousLength} → ${description.length} 字符`,
  );
  return { ok: true };
}
