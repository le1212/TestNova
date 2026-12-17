/**
 * 分页参数解析：分页参数来自不可信查询字符串，直接透传进 LIMIT/OFFSET 有两种真实故障——
 * 负值被 SQLite 视为「无上限」（LIMIT -1 返回全表），小数、NaN、非数字串直接抛 datatype mismatch（接口 500）。
 * 因此统一在这里把入参收敛为合法整数，上限由各接口按自己的数据规模显式给出。
 */

/** 解析成整数；空串、布尔、数组/对象、非有限值一律视为「未提供」。 */
function toInteger(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

/** 页码：小于 1 或未提供时回退 fallback，保证 OFFSET 恒为合法整数。 */
export function readPage(value: unknown, fallback = 1): number {
  const page = toInteger(value);
  return page === null || page < 1 ? fallback : page;
}

/** 每页条数：小于 1 或未提供时回退 fallback，超过 max 时夹紧到 max。 */
export function readPageSize(value: unknown, options: { fallback: number; max: number }): number {
  const fallback = Math.min(Math.max(1, options.fallback), options.max);
  const size = toInteger(value);
  if (size === null || size < 1) return fallback;
  return Math.min(size, options.max);
}
