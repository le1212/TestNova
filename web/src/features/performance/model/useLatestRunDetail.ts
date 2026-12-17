/** 最近一次运行详情与核心指标：页面首屏摘要用，运行中不拉大字段。 */
import { useEffect, useMemo, useState } from 'react';
import { getPerformanceRun } from '../api/performance';
import { summaryStat } from '../lib/metrics';
import type { RunRow } from './types';

export interface LatestRunMetrics {
  p95: number | null;
  rps: number | null;
  errors: number | null;
}

export function useLatestRunDetail(latestRun: RunRow | null): { metrics: LatestRunMetrics | null } {
  const [detailRun, setDetailRun] = useState<RunRow | null>(null);
  const latestId = latestRun?.id ?? null;
  const latestStatus = latestRun?.status ?? null;

  useEffect(() => {
    // 运行中不拉详情：summary 还不存在，轮询到终态后一次性补齐即可。
    if (!latestId || latestStatus === 'running') {
      setDetailRun(null);
      return undefined;
    }
    let cancelled = false;
    getPerformanceRun(latestId)
      .then((response) => { if (!cancelled) setDetailRun(response.data.run as RunRow); })
      .catch(() => { if (!cancelled) setDetailRun(null); });
    return () => { cancelled = true; };
  }, [latestId, latestStatus]);

  const metrics = useMemo<LatestRunMetrics | null>(() => {
    if (!detailRun || detailRun.id !== latestId || !detailRun.summary_json) return null;
    try {
      const summary = JSON.parse(detailRun.summary_json) as Record<string, any>;
      return {
        p95: summaryStat(summary, 'http_req_duration', 'p(95)'),
        rps: summaryStat(summary, 'http_reqs', 'rate'),
        errors: summaryStat(summary, 'http_req_failed', 'rate'),
      };
    } catch {
      return null;
    }
  }, [detailRun, latestId]);

  return { metrics };
}
