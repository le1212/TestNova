/**
 * 文档端 → 需求点端的补齐。
 *
 * 文档端只代表「这份文档整体属于哪个端」；需求点端才是点级权威（允许人工改点）。
 * 因此这里只补 NULL，绝不覆盖已有点级端。单原型文档在草稿落库、端归属确认、混装清理后调用，
 * 保证后续测试点提取与用例生成有确定的端可用，而不是让 AI 从项目端清单里猜。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { fillMissingPointEndpointsByRequirement } from '../repositories/points.js';
import { findRequirementRowAsync } from '../repositories/requirements.js';

export async function fillRequirementPointEndpointsAsync(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const doc = await findRequirementRowAsync(requirementId, database);
  if (!doc?.endpoint_id) return 0;
  return fillMissingPointEndpointsByRequirement(requirementId, Number(doc.endpoint_id), database);
}
