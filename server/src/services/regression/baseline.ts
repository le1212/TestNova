/** 核心回归基线：P0/P1、回归标签、近 30 天失败用例的单一查询口径（推送补充与独立批次共用）。 */
import type { AsyncQueryable } from '../../db/async.js';
import { listBaselineCases as listBaselineCaseRows } from '../../repositories/regression.js';
import type { BaselineCase } from '../../repositories/regression.js';

export type { BaselineCase };

/**
 * limit 为硬上限（1~500）；调用方按场景决定是单推送补充量还是独立批次全量。
 * 只返回生效且未删除的用例，按优先级与 id 稳定排序。
 */
export async function listBaselineCases(database: AsyncQueryable, projectId: number, limit = 200): Promise<BaselineCase[]> {
  const bounded = Math.max(0, Math.min(500, Math.round(limit)));
  if (bounded <= 0) return [];
  return listBaselineCaseRows(projectId, bounded, database);
}
