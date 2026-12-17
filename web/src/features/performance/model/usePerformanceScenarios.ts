/**
 * 压测场景列表状态：服务端 keyword 过滤（300ms 防抖）+ 双层竞态守卫。
 * 守卫一（序号作废）：每次有效 load 递增令牌，迟到响应序号不匹配即丢弃——
 *   切项目/连续搜索时旧项目响应覆盖不了新项目；
 * 守卫二（请求取消）：AbortController 真正取消旧项目在途请求，不发无效流量。
 * 项目切换立即清空旧列表与关键词（旧项目数据不跨项目可见）；慢响应交错安全。
 * 场景卡片的最近一次运行随列表一起下发（latest_runs），不依赖运行列表窗口。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { listPerformanceScenarios } from '../api/performance';
import { isAbortError, shouldApplyResponse } from '../lib/requestGuard';
import { errorText } from '../../../shared/lib/errorText';
import type { RunRow, Scenario } from './types';

export interface PerformanceScenariosState {
  scenarios: Scenario[];
  latestRuns: Record<number, RunRow>;
  loading: boolean;
  /** 加载失败的可读原因；空串=无错误（区分失败与成功空态）。 */
  error: string;
  keyword: string;
  search: (value: string) => void;
  reload: () => void;
}


export function usePerformanceScenarios(projectId: number | null | undefined): PerformanceScenariosState {
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [latestRuns, setLatestRuns] = useState<Record<number, RunRow>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [keyword, setKeyword] = useState('');
  // 竞态令牌：每次 load / 项目切换递增；响应只在令牌仍匹配时落地
  const requestSeq = useRef(0);
  const searchTimer = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async (targetProjectId: number, nextKeyword: string) => {
    const seq = ++requestSeq.current;
    // 取消同 hook 上一笔在途请求（旧项目/旧关键词），避免无效流量与乱序覆盖
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError('');
    try {
      const response = await listPerformanceScenarios(targetProjectId, nextKeyword, controller.signal);
      if (!shouldApplyResponse(seq, requestSeq.current)) return;
      setScenarios(response.data.scenarios || []);
      setLatestRuns(response.data.latest_runs || {});
    } catch (err) {
      if (isAbortError(err) || !shouldApplyResponse(seq, requestSeq.current)) return;
      // 保留上一次成功结果，只标记失败态（由 UI 显示错误提示 + 重试）
      setError(errorText(err, '压测场景加载失败'));
    } finally {
      if (shouldApplyResponse(seq, requestSeq.current)) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // 项目切换：作废在途响应（令牌递增 + abort）并清空旧列表——旧项目数据立即不可见
    requestSeq.current += 1;
    abortRef.current?.abort();
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    setKeyword('');
    setScenarios([]);
    setLatestRuns({});
    setError('');
    if (projectId) void load(projectId, '');
    else setLoading(false);
    return () => {
      if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    };
  }, [projectId, load]);

  const search = useCallback((value: string) => {
    setKeyword(value);
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    if (!projectId) return;
    // 绑定发起搜索时的项目：切项目后定时器即使漏清（cleanup 之外的路径）也不会打到旧项目
    const boundProjectId = projectId;
    searchTimer.current = window.setTimeout(() => { void load(boundProjectId, value); }, 300);
  }, [load, projectId]);

  const reload = useCallback(() => {
    if (projectId) void load(projectId, keyword);
  }, [load, projectId, keyword]);

  return { scenarios, latestRuns, loading, error, keyword, search, reload };
}
