/**
 * 运行详情完整加载状态：run + previous + history + loading/error/retry。
 * 深链 ?run_id= 与列表开详情共用同一状态与加载路径（页面不再各拼一份）；
 * 内建请求竞态守卫：旧请求返回时丢弃（对比请求 id），项目切换后旧详情自动失效。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getPerformanceRun } from '../api/performance';
import { isAbortError, shouldApplyResponse } from '../lib/requestGuard';
import { errorText } from '../../../shared/lib/errorText';
import type { RunRow } from './types';

export interface RunHistoryRow {
  id: number;
  created_at: string;
  summary_json: string;
}

export interface RunDetailState {
  /** 当前详情的运行 id（null=未打开）；调用方可用于对比与刷新场景判断。 */
  runId: number | null;
  run: RunRow | null;
  previous: { id: number; created_at: string; summary_json: string } | null;
  history: RunHistoryRow[];
  loading: boolean;
  /** 加载失败的可读原因；空串=无错误（区分「加载失败」与「成功后空态」）。 */
  error: string;
  /** 主动重试入口：清错误并按当前 runId 重新拉取。 */
  retry: () => void;
  /** 关闭详情（清 runId 与错误）。 */
  clear: () => void;
}


export function useRunDetail(initialRunId: number | null): RunDetailState & { open: (runId: number) => void } {
  const [runId, setRunId] = useState<number | null>(initialRunId);
  const [run, setRun] = useState<RunRow | null>(null);
  const [previous, setPrevious] = useState<RunDetailState['previous']>(null);
  const [history, setHistory] = useState<RunHistoryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // 竞态守卫：只接受最后一次请求的结果（项目切换/连续点击旧返回一律丢弃）
  const requestSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async (targetId: number) => {
    const seq = ++requestSeq.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError('');
    try {
      const response = await getPerformanceRun(targetId, controller.signal);
      if (!shouldApplyResponse(seq, requestSeq.current)) return;
      const detail = response.data.run as RunRow;
      setRun(detail);
      setPrevious(response.data.previous ?? null);
      setHistory(response.data.history ?? []);
    } catch (err: unknown) {
      if (isAbortError(err) || !shouldApplyResponse(seq, requestSeq.current)) return;
      setRun(null);
      setPrevious(null);
      setHistory([]);
      setError(errorText(err, '运行详情加载失败'));
    } finally {
      if (shouldApplyResponse(seq, requestSeq.current)) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!runId) {
      setRun(null);
      setPrevious(null);
      setHistory([]);
      setError('');
      setLoading(false);
      return undefined;
    }
    void load(runId);
    return undefined;
  }, [runId, load]);

  const open = useCallback((nextId: number) => {
    // 立即隔离旧详情，并使旧请求失效；同一 id 也必须重新加载。
    requestSeq.current += 1;
    abortRef.current?.abort();
    setRun(null);
    setPrevious(null);
    setHistory([]);
    setError('');
    setLoading(true);
    if (runId === nextId) {
      void load(nextId);
    } else {
      setRunId(nextId);
    }
  }, [load, runId]);

  const clear = useCallback(() => {
    // 失效在途请求：关闭后返回的旧结果不得再写状态；loading 必须同步收敛，否则 Drawer 会被 loading 锁住。
    requestSeq.current += 1;
    setRunId(null);
    setRun(null);
    setPrevious(null);
    setHistory([]);
    setError('');
    setLoading(false);
  }, []);

  const retry = useCallback(() => {
    if (runId) void load(runId);
  }, [runId, load]);

  return { runId, run, previous, history, loading, error, retry, clear, open };
}
