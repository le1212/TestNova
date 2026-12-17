/** 缺陷队列数据加载：列表/看板与项目概览解耦，统一分页并取消过期请求。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchDefectBoard,
  fetchDefectList,
  fetchDefectOverview,
  fetchDefectQueueMeta,
  fetchDefectViews,
  type FetchConfig,
} from '../api/defectQueue';
import type { BoardColumn, DefectFilters, DefectMeta, DefectRow, DefectView } from './defectQueueModel';
import { EMPTY_DEFECT_META } from './defectQueueModel';

interface Overview {
  by_status?: Record<string, number>;
  open?: number;
  mine?: number;
  overdue?: number;
  due_soon?: number;
  pending_confirmation?: number;
  pending_verification?: number;
  closed?: number;
  deleted?: number;
}

interface ListQuery {
  page: number;
  pageSize: number;
  applied: DefectFilters;
  showDeleted: boolean;
  viewMode: 'list' | 'board';
}

export function useDefectQueueData(projectId: number | undefined) {
  const [rows, setRows] = useState<DefectRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [viewMode, setViewMode] = useState<'list' | 'board'>('list');
  const [showDeleted, setShowDeleted] = useState(false);
  const [boardColumns, setBoardColumns] = useState<Record<string, BoardColumn>>({});
  const [views, setViews] = useState<DefectView[]>([]);
  const [overview, setOverview] = useState<Overview>({});
  const [meta, setMeta] = useState<DefectMeta>(EMPTY_DEFECT_META);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const listControllerRef = useRef<AbortController | null>(null);
  const metaControllerRef = useRef<AbortController | null>(null);
  const overviewControllerRef = useRef<AbortController | null>(null);
  const listRequestRef = useRef(0);
  const metaRequestRef = useRef(0);
  const overviewRequestRef = useRef(0);

  const loadList = useCallback(async ({ page: nextPage, pageSize: nextPageSize, applied, showDeleted: deleted, viewMode: mode }: ListQuery) => {
    if (!projectId) return;
    listControllerRef.current?.abort();
    const controller = new AbortController();
    listControllerRef.current = controller;
    const requestId = ++listRequestRef.current;
    const config: FetchConfig = { signal: controller.signal };
    setLoading(true);
    try {
      // 列表先渲染；看板仅在该视图启用时并行加载，概览不阻塞列表。
      const listPromise = fetchDefectList({
        project_id: projectId,
        page: nextPage,
        page_size: nextPageSize,
        ...(deleted ? { deleted: '1' } : {}),
        ...applied,
      }, config);
      const boardPromise = mode === 'board' && !deleted
        ? fetchDefectBoard({ project_id: projectId, ...applied }, config)
        : Promise.resolve(null);
      const list = await listPromise;
      if (requestId !== listRequestRef.current || controller.signal.aborted) return;
      setRows(list.rows || []);
      setTotal(Number(list.total || 0));
      setPage(Number(list.page || nextPage));
      setLoadError(false);
      const board = await boardPromise;
      if (requestId !== listRequestRef.current || controller.signal.aborted) return;
      if (board) setBoardColumns(board.columns || {});
      else if (mode !== 'board') setBoardColumns({});
    } catch (error: any) {
      if (requestId !== listRequestRef.current || controller.signal.aborted || error?.code === 'ERR_CANCELED') return;
      setLoadError(true);
    } finally {
      if (requestId === listRequestRef.current && !controller.signal.aborted) setLoading(false);
    }
  }, [projectId]);

  const loadOverview = useCallback(async () => {
    if (!projectId) return;
    overviewControllerRef.current?.abort();
    const controller = new AbortController();
    overviewControllerRef.current = controller;
    const requestId = ++overviewRequestRef.current;
    try {
      const stats = await fetchDefectOverview(projectId, { signal: controller.signal });
      if (requestId === overviewRequestRef.current && !controller.signal.aborted) setOverview(stats || {});
    } catch {
      // 概览失败不阻断列表，下一次列表刷新或项目切换会重新拉取。
    }
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return;
    setRows([]);
    setTotal(0);
    setPage(1);
    setPageSize(20);
    setViewMode('list');
    setShowDeleted(false);
    setBoardColumns({});
    setViews([]);
    setOverview({});
    setMeta(EMPTY_DEFECT_META);
    setLoadError(false);
    setLoading(false);

    metaControllerRef.current?.abort();
    const controller = new AbortController();
    metaControllerRef.current = controller;
    const requestId = ++metaRequestRef.current;
    // 项目元数据与保存视图只随项目变化，不跟随筛选/分页/输入重复请求。
    void Promise.all([
      fetchDefectQueueMeta(projectId, { signal: controller.signal }),
      fetchDefectViews(projectId, { signal: controller.signal }),
    ]).then(([nextMeta, nextViews]) => {
      if (requestId !== metaRequestRef.current || controller.signal.aborted) return;
      setMeta(nextMeta || EMPTY_DEFECT_META);
      setViews(nextViews || []);
    }).catch(() => undefined);

    void loadOverview();
    return () => {
      listRequestRef.current += 1;
      metaRequestRef.current += 1;
      overviewRequestRef.current += 1;
      controller.abort();
      listControllerRef.current?.abort();
      overviewControllerRef.current?.abort();
    };
  }, [projectId, loadOverview]);

  return {
    rows, total, page, setPage, pageSize, setPageSize, viewMode, setViewMode, showDeleted, setShowDeleted,
    boardColumns, views, setViews, overview, meta, loading, loadError, loadList, loadOverview,
  };
}
