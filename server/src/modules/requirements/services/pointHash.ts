/**
 * 需求点提示词输入的缓存指纹：深度分析与 AI 润色共用同一口径。
 * 任一输入变化即重新生成；两处导出的命名保持既有调用方兼容。
 */
import { createHash } from 'node:crypto';

export interface RequirementPointHashInput {
  id: number;
  requirement_id: number;
  title: string;
  description: string | null;
  priority: string;
  category: string | null;
  status: string;
}

export function requirementPointSourceHash(point: RequirementPointHashInput): string {
  return createHash('sha256').update(JSON.stringify({
    id: point.id,
    requirement_id: point.requirement_id,
    title: point.title,
    description: point.description || '',
    priority: point.priority || 'P2',
    category: point.category || '',
    status: point.status || 'open',
  })).digest('hex');
}
