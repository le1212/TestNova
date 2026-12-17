/**
 * 运行详情派生视图模型：环比 deltas、历史趋势、summary/图表/阈值行。
 * 纯派生计算从页面下沉到 feature（AGENTS §2.10：页面只装配；服务端状态收口 model）。
 * 输入即 useRunDetail 的 run/previous/history；JSON 解析失败退化为安全空值。
 */
import { useMemo } from 'react';
import { buildChartPoints, evaluateThreshold, summaryStat, type ChartPoint } from '../lib/metrics';
import type { RunRow } from './types';
import type { RunHistoryRow } from './useRunDetail';

export interface DeltaValue { pct: number; good: boolean | null }

export interface RunDetailDeltas {
  baseTime: string;
  avg: DeltaValue | null;
  p95: DeltaValue | null;
  rps: DeltaValue | null;
  errors: DeltaValue | null;
}

export interface RunDetailDerived {
  deltas: RunDetailDeltas | null;
  historyTrend: Array<{ date: string; p95: number }>;
  summary: Record<string, any> | null;
  chart: { points: Array<ChartPoint<'rps' | 'p95' | 'errors'>>; hasRps: boolean; hasDuration: boolean };
  thresholds: Array<{ key: string; metric: string; rule: string; ok: boolean | null }>;
}

export function useRunDetailDerived(
  run: RunRow | null,
  previous: { id: number; created_at: string; summary_json: string } | null,
  history: RunHistoryRow[],
): RunDetailDerived {
  // 环比 deltas：当前 vs 同场景上一次已完成运行（avg/p95/RPS/错误率，百分比变化）
  const deltas = useMemo<RunDetailDeltas | null>(() => {
    if (!run || !previous) return null;
    const flat = (summaryJson: string): Record<string, number | null> => {
      try {
        const parsed = JSON.parse(summaryJson) as Record<string, any>;
        const read = (key: string, stat: string) => summaryStat(parsed, key, stat);
        return { avg: read('http_req_duration', 'avg'), p95: read('http_req_duration', 'p(95)'), rps: read('http_reqs', 'rate'), errors: read('http_req_failed', 'rate') };
      } catch { return {}; }
    };
    const current = flat(run.summary_json);
    const base = flat(previous.summary_json);
    const delta = (key: string, lowerIsBetter: boolean): DeltaValue | null => {
      const baseValue = base[key];
      const currentValue = current[key];
      // 只有缺失/无效/0 基准值才无法计算；当前值为 0 是有效结果（例如错误率从 5% 降至 0%）。
      if (baseValue === null || baseValue === undefined || currentValue === null || currentValue === undefined
        || !Number.isFinite(baseValue) || !Number.isFinite(currentValue) || baseValue === 0) return null;
      const pct = ((currentValue - baseValue) / baseValue) * 100;
      // 向好=green；响应/错误率降低向好，RPS 升高向好
      const good = lowerIsBetter ? pct < 0 : pct > 0;
      return { pct, good: Math.abs(pct) < 0.5 ? null : good };
    };
    return {
      avg: delta('avg', true), p95: delta('p95', true),
      rps: delta('rps', false), errors: delta('errors', true),
      baseTime: previous.created_at,
    };
  }, [run, previous]);

  // 场景维度趋势：近 N 次已完成运行的 P95 响应时间（TrendAreaChart 消费格式）
  const historyTrend = useMemo(() => {
    if (!history.length) return [];
    return [...history].reverse().flatMap((item) => {
      try {
        const parsed = JSON.parse(item.summary_json) as Record<string, any>;
        const p95 = summaryStat(parsed, 'http_req_duration', 'p(95)');
        // 缺少指标不是 0：历史图过滤无该指标的运行，避免伪造贴底点。
        return p95 === null || !Number.isFinite(p95)
          ? []
          : [{ date: String(item.created_at).slice(5, 16), p95 }];
      } catch { return []; }
    });
  }, [history]);

  const summary = useMemo(() => {
    if (!run || !run.summary_json) return null;
    try { return JSON.parse(run.summary_json) as Record<string, any>; } catch { return null; }
  }, [run]);

  const chart = useMemo(() => {
    if (!run || !run.series_json) return { points: [] as Array<ChartPoint<'rps' | 'p95' | 'errors'>>, hasRps: false, hasDuration: false };
    try { return buildChartPoints(JSON.parse(run.series_json)); }
    catch { return { points: [] as Array<ChartPoint<'rps' | 'p95' | 'errors'>>, hasRps: false, hasDuration: false }; }
  }, [run]);

  const thresholds = useMemo(() => {
    if (!summary) return [];
    const rows: Array<{ key: string; metric: string; rule: string; ok: boolean | null }> = [];
    for (const [metric, meta] of Object.entries<any>(summary.metrics || {})) {
      // thresholds 双形态：v1 在 meta.thresholds，v2.4+ 可能在 meta.thresholds 或顶层 values 伴随字段
      const thresholdMap = meta.thresholds || meta.values?.thresholds || {};
      for (const rule of Object.keys(thresholdMap)) {
        // summary 里的布尔值在 k6 v2.4 不可靠，按实际统计值重新判定
        rows.push({ key: `${metric}-${rule}`, metric, rule, ok: evaluateThreshold(summary, metric, rule) });
      }
    }
    return rows;
  }, [summary]);

  return { deltas, historyTrend, summary, chart, thresholds };
}
