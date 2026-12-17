/**
 * 运行记录状态：最近窗口列表 + 全量 total/stats 聚合。
 * - 竞态守卫（序号作废 + AbortSignal 取消）：项目切换/连续刷新时旧项目响应一律丢弃
 *   并真正取消在途请求；切项目立即清空旧列表，慢响应交错不覆盖新项目数据；
 * - 列表是最近 N 条窗口，KPI 必须读服务端全量 stats，不能把窗口条数当历史总数；
 * - 运行中 2.5s 轮询，全部终态自动停表。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { listPerformanceRuns } from '../api/performance';
import { usePolling } from '../../../shared/lib/usePolling';
import { isAbortError, shouldApplyResponse } from '../lib/requestGuard';
import { errorText } from '../../../shared/lib/errorText';
import type { RunRow, RunStats } from './types';

const EMPTY_STATS: RunStats = { total: 0, running: 0, failed: 0 };

export interface PerformanceRunsState {
  runs: RunRow[];
  stats: RunStats;
  loading: boolean;
  /** 加载失败的可读原因；空串=无错误（区分失败与成功空态）。 */
  error: string;
  reload: () => void;
}

export function usePerformanceRuns(projectId: number | null | undefined): PerformanceRunsState {
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [stats, setStats] = useState<RunStats>(EMPTY_STATS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const requestSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef<{ projectId: number; promise: Promise<void> } | null>(null);

  const load = useCallback((targetProjectId: number): Promise<void> => {
    const inFlight = inFlightRef.current;
    if (inFlight?.projectId === targetProjectId) return inFlight.promise;

    const seq = ++requestSeq.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError('');

    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    inFlightRef.current = { projectId: targetProjectId, promise };
    void (async () => {
      try {
        const response = await listPerformanceRuns(targetProjectId, controller.signal);
        if (!shouldApplyResponse(seq, requestSeq.current)) return;
        setRuns(response.data.runs || []);
        const total = Number(response.data.total ?? response.data.stats?.total ?? 0);
        const nextStats = response.data.stats || {};
        setStats({
          total: Number(nextStats.total ?? total),
          running: Number(nextStats.running ?? 0),
          failed: Number(nextStats.failed ?? 0),
        });
      } catch (err) {
        if (isAbortError(err) || !shouldApplyResponse(seq, requestSeq.current)) return;
        setError(errorText(err, '运行记录加载失败'));
      } finally {
        if (shouldApplyResponse(seq, requestSeq.current)) setLoading(false);
        if (inFlightRef.current?.promise === promise) inFlightRef.current = null;
        resolve();
      }
    })();
    return promise;
  }, []);

  useEffect(() => {
    requestSeq.current += 1;
    inFlightRef.current = null;
    abortRef.current?.abort();
    setRuns([]);
    setStats(EMPTY_STATS);
    setError('');
    if (projectId) void load(projectId);
    else setLoading(false);
  }, [projectId, load]);

  const reload = useCallback(() => {
    if (projectId) void load(projectId);
  }, [load, projectId]);

  usePolling(() => { if (projectId) void load(projectId); }, 2500, stats.running > 0);

  return { runs, stats, loading, error, reload };
}
