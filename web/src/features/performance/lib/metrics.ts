/** k6 指标展示换算与阈值/指标配置（纯计算，不依赖 UI）。 */
import type { RunRow } from '../model/types';

export const RUN_STATUS_META: Record<RunRow['status'], { label: string; color: string }> = {
  running: { label: '运行中', color: 'processing' },
  passed: { label: '通过', color: 'success' },
  failed: { label: '未达标', color: 'error' },
  canceled: { label: '已取消', color: 'default' },
  error: { label: '异常', color: 'warning' },
};

export type ChartPoint<K extends string> = {
  date: string;
} & Record<K, number>;

/** 阈值结论的唯一文案出处。 */
export const THRESHOLD_OK_LABEL: Record<'true' | 'false', string> = {
  true: '达标',
  false: '未达标',
};

export const THRESHOLD_METRICS = [
  { value: 'http_req_duration', label: '响应时间 http_req_duration' },
  { value: 'http_req_failed', label: '失败率 http_req_failed' },
  { value: 'http_reqs', label: '请求数 http_reqs' },
  { value: 'vus', label: '虚拟用户 vus' },
  { value: 'checks', label: '检查通过率 checks' },
];

export const THRESHOLD_STATS = ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'rate', 'count', 'value'];

/** 汇总卡片展示的核心指标（k6 summary metrics.values 结构直读）。 */
export const KEY_METRICS: Array<{ key: string; stat: string; label: string; unit?: string; rateLike?: boolean }> = [
  { key: 'http_req_duration', stat: 'avg', label: '平均响应', unit: 'ms' },
  { key: 'http_req_duration', stat: 'p(95)', label: 'P95 响应', unit: 'ms' },
  { key: 'http_reqs', stat: 'rate', label: '吞吐 RPS' },
  { key: 'http_req_failed', stat: 'rate', label: '错误率', rateLike: true },
];

export function formatDuration(ms: number | null): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}

/**
 * 错误率/检查通过率等 0..1 rate 的唯一百分比格式化出处。
 * KPI 卡、详情抽屉与状态判定全部经它换算，禁止再写 `rate * 100` 第二份
 * （避免某处把 rate 误当 RPS 直接展示、或小数位不一致）。
 * rate 为 null/undefined/非数值时返回 null（调用方显示占位符）。
 */
export function rateToPercent(rate: number | null | undefined): number | null {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return null;
  return rate * 100;
}

/** rate 百分比的统一展示文案：缺值显示 —，否则固定两位小数 + %。 */
export function formatRatePercent(rate: number | null | undefined): string {
  const percent = rateToPercent(rate);
  if (percent === null) return '—';
  return `${percent.toFixed(2)}%`;
}

/** k6 summary 统计值读取：v1 嵌套在 metric.values，v2.4+ 平铺在 metric 本体——双形态兼容。 */
export function summaryStat(summary: Record<string, any> | null | undefined, key: string, stat: string): number | null {
  const metric = summary?.metrics?.[key];
  if (!metric) return null;
  const nested = metric.values?.[stat];
  if (typeof nested === 'number') return nested;
  const flat = metric[stat];
  if (typeof flat === 'number') return flat;
  // k6 Rate 指标在 summary-export 里只有 value（0-1），没有 rate 字段。
  if (stat === 'rate' && typeof metric.value === 'number') return metric.value;
  return null;
}

export function metricValue(summary: Record<string, any> | null, key: string, stat: string): string {
  const raw = summaryStat(summary, key, stat);
  if (raw === null) return '—';
  return raw.toFixed(raw < 10 ? 2 : 0);
}

/**
 * 按实际指标值判定单条阈值，不依赖 summary.thresholds 的布尔值：
 * k6 v2.4 的 --summary-export 里该字段恒为 false（官方已知输出问题），
 * 只有退出码可靠；单条阈值展示必须自己拿统计值比规则。
 */
export function evaluateThreshold(
  summary: Record<string, any> | null | undefined,
  metricKey: string,
  rule: string,
): boolean | null {
  const match = /^(.+?)\s*(<=|>=|==|!=|<|>)\s*(-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)$/.exec(rule.trim());
  if (!match) return null;
  const [, stat, operator, boundRaw] = match;
  const actual = summaryStat(summary, metricKey, stat.trim());
  const bound = Number(boundRaw);
  if (actual === null || !Number.isFinite(bound)) return null;
  switch (operator) {
    case '<': return actual < bound;
    case '<=': return actual <= bound;
    case '>': return actual > bound;
    case '>=': return actual >= bound;
    case '==': return actual === bound;
    case '!=': return actual !== bound;
    default: return null;
  }
}

/**
 * 后端 series_json（[{metric, points:[{t,v}]}]）→ TrendAreaChart 时间桶点位。
 *
 * 各指标先按时间戳 t 对齐（不再按数组下标错配——下标合并会把「RPS 第 3 个采样」
 * 对到「响应时间第 3 个采样」上，即使两者时间不同），对齐后某一指标在另一指标
 * 的时间点上缺采样时用**邻近采样插值**补齐（首尾外沿用最近值），而不是补 0：
 * 0 会在趋势图上画出贴底假谷，把"没有采样"伪装成"当时为 0"。
 * 插值是有说明的确定聚合策略（k6 采样间隔固定，中段缺点按前后采样线性内插误差有限）。
 */
export function buildChartPoints(series: Array<{ metric: string; points: Array<{ t: number; v: number }> }>): {
  points: Array<ChartPoint<'rps' | 'p95' | 'errors'>>;
  hasRps: boolean;
  hasDuration: boolean;
} {
  const rps = series.find((item) => item.metric === 'http_reqs' && item.points.length > 0) ?? null;
  const duration = series.find((item) => item.metric === 'http_req_duration' && item.points.length > 0) ?? null;
  const failed = series.find((item) => item.metric === 'http_req_failed' && item.points.length > 0) ?? null;
  // 同一时间戳多采样时取最后一条（视为重传覆盖）
  const byTime = (points: Array<{ t: number; v: number }> | null): Map<number, number> => {
    const map = new Map<number, number>();
    for (const point of points ?? []) map.set(point.t, point.v);
    return map;
  };
  const rpsMap = byTime(rps?.points ?? null);
  const durationMap = byTime(duration?.points ?? null);
  const failedMap = byTime(failed?.points ?? null);
  // 时间轴 = 全部参与指标的时间戳并集（任一指标可独立成图）
  const times = [...new Set([...rpsMap.keys(), ...durationMap.keys(), ...failedMap.keys()])].sort((a, b) => a - b);

  // 邻近插值：t 落在某指标相邻两采样之间时线性内插；早于首采样/晚于末采样取最近值；无采样返回 0
  const interpolate = (map: Map<number, number>, t: number): number => {
    if (map.has(t)) return map.get(t)!;
    const keys = [...map.keys()];
    if (!keys.length) return 0;
    let left = -Infinity;
    let right = Infinity;
    for (const key of keys) {
      if (key < t && key > left) left = key;
      if (key > t && key < right) right = key;
    }
    if (left === -Infinity) return map.get(right)!;
    if (right === Infinity) return map.get(left)!;
    const lv = map.get(left)!;
    const rv = map.get(right)!;
    const ratio = (t - left) / (right - left);
    return lv + (rv - lv) * ratio;
  };

  const points: Array<ChartPoint<'rps' | 'p95' | 'errors'>> = times.map((t) => ({
    date: new Date(t).toLocaleTimeString('zh-CN', { hour12: false }),
    rps: interpolate(rpsMap, t),
    p95: interpolate(durationMap, t),
    errors: rateToPercent(interpolate(failedMap, t)) ?? 0,
  }));
  return { points, hasRps: Boolean(rps), hasDuration: Boolean(duration) };
}
