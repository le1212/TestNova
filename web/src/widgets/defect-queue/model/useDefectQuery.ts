/** 缺陷队列查询协调：筛选提交、分页变化与手动刷新统一走一个加载入口。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DefectFilters } from './defectQueueModel';
import { activeDefectFilterKey, EMPTY_FILTERS } from './defectQueueModel';

interface QueueData {
  page: number;
  setPage: (page: number) => void;
  pageSize: number;
  setPageSize: (pageSize: number) => void;
  viewMode: 'list' | 'board';
  showDeleted: boolean;
  loadList: (_request: { page: number; pageSize: number; applied: DefectFilters; showDeleted: boolean; viewMode: 'list' | 'board' }) => Promise<void>;
}

export function useDefectQuery(data: QueueData, projectId?: number) {
  const [filters, setFilters] = useState<DefectFilters>({ ...EMPTY_FILTERS });
  const [viewId, setViewId] = useState<number | undefined>();
  const committedKeywordRef = useRef('');
  const filtersRef = useRef(filters);
  const dataRef = useRef(data);
  const loadedProjectRef = useRef<number | undefined>();
  filtersRef.current = filters;
  dataRef.current = data;

  const load = useCallback((nextPage = dataRef.current.page) => {
    const current = dataRef.current;
    return current.loadList({
      page: nextPage,
      pageSize: current.pageSize,
      applied: { ...filtersRef.current, keyword: committedKeywordRef.current },
      showDeleted: current.showDeleted,
      viewMode: current.viewMode,
    });
  }, []);

  const applyFilters = useCallback((next: DefectFilters, keyword = next.keyword || '') => {
    committedKeywordRef.current = keyword;
    filtersRef.current = next;
    dataRef.current.setPage(1);
    setFilters(next);
  }, []);

  const patchFilters = useCallback((patch: Partial<DefectFilters>) => {
    filtersRef.current = { ...filtersRef.current, ...patch };
    setFilters(filtersRef.current);
    // 任何筛选变化都回到第一页，避免停留在旧结果的页码上。
    dataRef.current.setPage(1);
  }, []);

  /** 回车提交：与普通筛选共用 queryKey 驱动；只有查询标识未变化时才显式刷新。 */
  const submitFilters = useCallback((patch: Partial<DefectFilters>, keyword?: string) => {
    const next = { ...filtersRef.current, ...patch };
    const nextKeyword = keyword ?? (patch.keyword !== undefined ? patch.keyword : committedKeywordRef.current);
    const previousKey = activeDefectFilterKey(filtersRef.current, committedKeywordRef.current);
    const nextKey = activeDefectFilterKey(next, nextKeyword);
    committedKeywordRef.current = nextKeyword;
    filtersRef.current = next;
    setFilters(next);
    const current = dataRef.current;
    // 页码从非 1 变到 1 会触发统一 effect 加载一次；此时再显式 loadList 会重复请求。
    const pageWillChange = current.page !== 1;
    current.setPage(1);
    if (previousKey === nextKey && !pageWillChange) {
      return current.loadList({
        page: 1,
        pageSize: current.pageSize,
        applied: { ...next, keyword: nextKeyword },
        showDeleted: current.showDeleted,
        viewMode: current.viewMode,
      });
    }
    // queryKey 或页码变化会触发统一加载 effect，这里不再重复请求。
    return Promise.resolve();
  }, []);

  const changePage = useCallback((nextPage: number, nextPageSize: number) => {
    const current = dataRef.current;
    // 翻页/改每页条数只更新状态，统一由下方 effect 发起一次请求，避免 pageSize 双请求。
    current.setPage(nextPageSize !== current.pageSize ? 1 : nextPage);
    if (nextPageSize !== current.pageSize) current.setPageSize(nextPageSize);
  }, []);

  const selectView = useCallback((nextViewId: number | undefined, views: Array<{ id: number; filters?: Partial<DefectFilters> }>) => {
    setViewId(nextViewId);
    const selected = views.find((item) => item.id === nextViewId);
    const next = selected ? { ...EMPTY_FILTERS, ...(selected.filters || {}) } : filtersRef.current;
    if (selected) void applyFilters(next, String(selected.filters?.keyword || ''));
  }, [applyFilters]);

  const resetFilters = useCallback(() => {
    setViewId(undefined);
    void applyFilters({ ...EMPTY_FILTERS }, '');
  }, [applyFilters]);

  // keyword 仅回车生效；label 在 onSearch 内与 state 一起提交，其他筛选变化自动刷新。
  const queryKey = activeDefectFilterKey(filters, committedKeywordRef.current);
  useEffect(() => {
    if (!projectId || !data.loadList) return;
    // 项目切换必须从第一页重新拉取，不能被上一项目停留在的页码影响。
    const projectChanged = loadedProjectRef.current !== projectId;
    loadedProjectRef.current = projectId;
    void load(projectChanged ? 1 : data.page);
    // load 稳定；项目、页码、页大小、视图与筛选共同决定唯一查询。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, data.page, data.pageSize, data.showDeleted, data.viewMode, queryKey]);

  return { filters, setFilters, filtersRef, viewId, setViewId, committedKeywordRef, load, applyFilters, patchFilters, submitFilters, changePage, selectView, resetFilters };
}
