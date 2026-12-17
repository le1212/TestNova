/**
 * 用例生成批次规划（纯函数，不依赖数据库/模型）：
 * 单次调用有实测输出上限，但总量不能被固定条数封顶——总量随测试点扩容，超出部分拆到更多批次。
 */

/**
 * 每个测试点独立一次生成调用：测试点的设计方法（等价类/边界/决策/状态）决定用例数量，
 * 不是每个点固定几条。多个点共享一次调用时，模型会把条数倾斜给内容长的点，
 * 简单点被压缩、复杂点的边界/规则反而展开不全；单点调用让设计注意力不被分摊。
 */
export const CASE_BATCH_POINTS = 1;

/**
 * 单次调用目标条数上限（实测：cn:deepseek-v4.1-flash + 详细风格 + json_object + 关闭思考，
 * 24 条消耗 3046 completion tokens、40 条 5035，约 113-123 token/条；8000 token 预算按约 1.35 倍波动余量折算 50 条）。
 * 这是单次输出安全线，不是总量上限。
 */
export const MAX_CASES_PER_CALL = 50;

/** 每个测试点的目标条数上限：结构化测试点允许按等价类/边界展开到 6 条。 */
export const MAX_CASES_PER_POINT = 6;

/**
 * 单个后台任务的测试点上限：单点一批，1000 点约 1000 批；任务运行期间每 60s 刷新心跳，
 * 不会被 30 分钟 stale 兜底误杀。上限用于防止一次误提交上万点产生不可控的模型调用量。
 */
export const MAX_GENERATION_POINTS = 1000;

export interface CaseBatchPoint {
  point: string;
  category: string;
  detail?: string;
}

export interface CaseBatchPlan<T extends CaseBatchPoint = CaseBatchPoint> {
  offset: number;
  points: T[];
  target: number;
}

/** 总量随测试点扩容（单点最多 6 条，小清单允许用满单次 50 条），单批不超过实测安全线。
 *  显式条数是总量上限：按最大余数法精确分摊到各批（允许某批为 0 → 该批不发请求），
 *  避免向下取整导致总量被放大或缩小。 */
export function planCaseBatches<T extends CaseBatchPoint>(
  testPoints: T[],
  requestedCount?: number
): { totalTarget: number; batches: CaseBatchPlan<T>[] } {
  const pointCount = testPoints.length;
  if (!pointCount) return { totalTarget: 0, batches: [] };
  const capacity = Math.max(MAX_CASES_PER_CALL, pointCount * MAX_CASES_PER_POINT);
  const requested = Number(requestedCount) > 0 ? Math.round(Number(requestedCount)) : pointCount * 2;
  const totalTarget = Math.max(1, Math.min(requested, capacity));
  const slices: Array<{ offset: number; points: T[] }> = [];
  for (let start = 0; start < pointCount; start += CASE_BATCH_POINTS) {
    slices.push({ offset: start, points: testPoints.slice(start, start + CASE_BATCH_POINTS) });
  }
  const shares = slices.map((slice) => (totalTarget * slice.points.length) / pointCount);
  const targets = shares.map((share) => Math.min(MAX_CASES_PER_CALL, Math.floor(share)));
  let remaining = totalTarget - targets.reduce((sum, target) => sum + target, 0);
  const byRemainder = shares
    .map((share, index) => ({ index, remainder: share - Math.floor(share) }))
    .sort((a, b) => b.remainder - a.remainder);
  for (const { index } of byRemainder) {
    if (remaining <= 0) break;
    if (targets[index] < MAX_CASES_PER_CALL) {
      targets[index] += 1;
      remaining -= 1;
    }
  }
  for (let index = 0; index < targets.length && remaining > 0; index++) {
    while (remaining > 0 && targets[index] < MAX_CASES_PER_CALL) {
      targets[index] += 1;
      remaining -= 1;
    }
  }
  return {
    totalTarget,
    batches: slices.map((slice, index) => ({ ...slice, target: targets[index] })),
  };
}
