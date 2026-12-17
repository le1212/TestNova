/**
 * 用例库挑选抽屉（通用）：左模块树导航 + 右筛选列表，显式选择或「全选匹配」后整批提交。
 * 版本用例集与需求点关联共用同一套筛选、选择与虚拟表实现，调用方只决定目标集合与提交动作。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp, Button, Drawer, Empty, Space } from 'antd';
import { buildModuleTree } from '../../../shared/api/client';
import { fetchCasePickerList, fetchProjectDimensions, fetchProjectModules } from '../api/pickerClient';
import { buildPickerFilterData, buildPickerSelectionData, type PickerSelectionMode } from '../model/pickerData';
import { buildPickerColumns } from './pickerColumns';
import PickerRail from './PickerRail';
import PickerTable from './PickerTable';
import PickerToolbar from './PickerToolbar';

type Props = {
  open: boolean;
  projectId?: number;
  title: string;
  /** 目标已包含的用例：勾选框禁用并显示 targetTag（版本=已加入，需求点=已关联本点） */
  targetIds: number[];
  targetTag: string;
  /** 横幅与提示用动词：加入 / 关联 */
  verb: string;
  /** 目标已有用例的统计文案：已在本版本 / 已关联需求点 */
  targetSummaryLabel: string;
  showTargetLabel: string;
  emptyAddableText: string;
  /**
   * 需求点场景开启：识别「已关联其他需求点」的用例；
   * 默认隐藏且不可选，打开允许改挂后才可选（提交时由调用方二次确认）。
   */
  allowRelink?: boolean;
  relink?: boolean;
  onRelinkChange?: (value: boolean) => void;
  submitLabel: (count: number, mode: PickerSelectionMode, relinkCount: number) => string;
  onSubmit: (ids: number[], mode: PickerSelectionMode, relinkCount: number) => Promise<void>;
  onClose: () => void;
  modules?: any[];
  endpoints?: Array<{ id: number; name: string }>;
  width?: string;
};

const DEFAULT_STATUSES = ['active'];

// 工具栏单行收纳：各项宽度须与 .vcp-f-* 样式保持一致（3/4 字占位文案不留省略号）
const FILTER_WIDTHS = [90, 96, 88, 110, 104, 104];
const TOOLBAR_GAP = 8;
const MORE_RESERVE = 46;
/** 右侧固定区：显示已加入开关；需求点场景多一个「允许改挂」开关 */
const TRAILING_RESERVE = 140;
const RELINK_RESERVE = 104;

export default function CaseLibraryPicker({
  open,
  projectId,
  title,
  targetIds,
  targetTag,
  verb,
  targetSummaryLabel,
  showTargetLabel,
  emptyAddableText,
  allowRelink = false,
  relink = false,
  onRelinkChange,
  submitLabel,
  onSubmit,
  onClose,
  modules,
  endpoints,
  width = 'min(1060px, 92vw)',
}: Props) {
  const { message } = AntApp.useApp();
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<any[]>([]);
  const [keyword, setKeyword] = useState('');
  const [moduleKey, setModuleKey] = useState<number | null>(null);
  const [statuses, setStatuses] = useState<string[]>(DEFAULT_STATUSES);
  const [priorities, setPriorities] = useState<string[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [endpointIds, setEndpointIds] = useState<number[]>([]);
  const [sort, setSort] = useState('newest');
  const [showTarget, setShowTarget] = useState(false);
  // 选择模型：all = 跟随当前筛选的「全选匹配」；explicit = 显式勾选集合（跨筛选/翻页保留）
  const [mode, setMode] = useState<PickerSelectionMode>('explicit');
  const [explicit, setExplicit] = useState<number[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [submitting, setSubmitting] = useState(false);
  const [bodyHeight, setBodyHeight] = useState(320);
  const [moreOpen, setMoreOpen] = useState(false);
  // 滑入动画结束才挂载用例表格：拉取在打开瞬间已发出，表格的挂载成本不与动画抢主线程
  const [ready, setReady] = useState(false);
  const [fetchedModules, setFetchedModules] = useState<any[]>([]);
  const [fetchedEndpoints, setFetchedEndpoints] = useState<Array<{ id: number; name: string }>>([]);
  const tableWrapRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [barWidth, setBarWidth] = useState(0);

  const moduleList = modules?.length ? modules : fetchedModules;
  const endpointList = endpoints?.length ? endpoints : fetchedEndpoints;

  useEffect(() => {
    if (!open || !projectId) return;
    let cancelled = false;
    setLoading(true);
    fetchCasePickerList(projectId)
      .then((data) => { if (!cancelled) setRows(data.rows || []); })
      .catch(() => { if (!cancelled) message.error('用例库加载失败'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, projectId, message]);

  // 调用方未提供模块/适用端时自行拉取（需求点入口不依赖页面预加载）
  useEffect(() => {
    if (!open || !projectId || modules?.length) return;
    let cancelled = false;
    fetchProjectModules(projectId)
      .then((data) => { if (!cancelled) setFetchedModules(data || []); })
      .catch(() => { if (!cancelled) setFetchedModules([]); });
    return () => { cancelled = true; };
  }, [open, projectId, modules?.length]);

  useEffect(() => {
    if (!open || !projectId || endpoints?.length) return;
    let cancelled = false;
    fetchProjectDimensions(projectId)
      .then((data) => { if (!cancelled) setFetchedEndpoints(data?.endpoints || []); })
      .catch(() => { if (!cancelled) setFetchedEndpoints([]); });
    return () => { cancelled = true; };
  }, [open, projectId, endpoints?.length]);

  // 表体高度 = 表格容器实测高度 − 表头与分页栏实占（含外边距）。
  // 虚拟列表只认 scroll.y 的固定像素高，magic number 一旦低于真实结构占用，
  // 表体就会溢出压在分页上，因此必须逐项实测并随布局变化重算。
  useLayoutEffect(() => {
    if (!open || !ready) return;
    const wrap = tableWrapRef.current;
    if (!wrap) return;
    const update = () => {
      const container = wrap.querySelector<HTMLElement>('.ant-spin-container');
      if (!container) return;
      const header = wrap.querySelector<HTMLElement>('.ant-table-header');
      const pagination = wrap.querySelector<HTMLElement>('.ant-table-pagination');
      let next = container.clientHeight;
      if (header) next -= header.offsetHeight;
      if (pagination) {
        const style = window.getComputedStyle(pagination);
        next -= pagination.offsetHeight + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
      }
      // 下限 120 仅防御极端小窗把表体算成负值，正常抽屉高度远达不到
      next = Math.max(120, Math.floor(next));
      setBodyHeight((current) => (current === next ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(wrap);
    // 分页折行只改自身高度，外层容器未必 resize，需要单独观察兜底
    const pagination = wrap.querySelector('.ant-table-pagination');
    if (pagination) observer.observe(pagination);
    return () => observer.disconnect();
  }, [open, ready]);

  useEffect(() => { setPage(1); }, [keyword, moduleKey, statuses, priorities, types, tags, endpointIds, sort, showTarget, pageSize]);

  // 工具栏放不下的筛选项折叠进「+N」，单行不换行
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const bar = toolbarRef.current;
      if (bar) setBarWidth(bar.clientWidth);
    };
    update();
    window.addEventListener('resize', update);
    const observer = new ResizeObserver(update);
    if (toolbarRef.current) observer.observe(toolbarRef.current);
    return () => {
      window.removeEventListener('resize', update);
      observer.disconnect();
    };
  }, [open]);

  const visibleFilterCount = useMemo(() => {
    const trailing = TRAILING_RESERVE + (allowRelink && showTarget ? RELINK_RESERVE : 0);
    const fitCount = (available: number) => {
      let used = 0;
      let count = 0;
      for (let i = 0; i < FILTER_WIDTHS.length; i += 1) {
        const filterWidth = FILTER_WIDTHS[i] + (i > 0 ? TOOLBAR_GAP : 0);
        if (used + filterWidth > available) break;
        used += filterWidth;
        count += 1;
      }
      return count;
    };
    if (!barWidth) return FILTER_WIDTHS.length;
    const direct = fitCount(barWidth - trailing);
    if (direct >= FILTER_WIDTHS.length) return FILTER_WIDTHS.length;
    return fitCount(barWidth - trailing - MORE_RESERVE);
  }, [barWidth, allowRelink, showTarget]);

  useEffect(() => {
    if (visibleFilterCount >= FILTER_WIDTHS.length) setMoreOpen(false);
  }, [visibleFilterCount]);

  const filterData = useMemo(() => buildPickerFilterData({
    rows, keyword, moduleKey, statuses, priorities, types, tags, endpointIds, sort,
    showTarget, allowRelink, relink, targetIds, moduleList,
  }), [rows, keyword, moduleKey, statuses, priorities, types, tags, endpointIds, sort, showTarget, allowRelink, relink, targetIds, moduleList]);

  const { targetSet, linkedElsewhere, isSelectable, addableRows, visibleRows, matchedAddableIds,
    countByModule, baseAddableCount, baseBlockedCount, tagOptions, rowById } = filterData;

  const { selectedIds, relinkCount, priorityStats, outsideCount } = useMemo(() => buildPickerSelectionData({
    mode, explicit, matchedAddableIds, rowById, isSelectable, linkedElsewhere,
  }), [mode, explicit, filterData]);

  const treeNodes = useMemo(() => {
    const withCounts = (nodes: any[]): any[] => nodes.map((node) => {
      const count = countByModule.get(node.key) || 0;
      return {
        ...node,
        title: (
          <span className="vcp-tree-title">
            <span className="vcp-tree-name" title={node.title}>{node.title}</span>
            <span className={`vcp-tree-count${count ? '' : ' is-zero'}`}>{count}</span>
          </span>
        ),
        children: withCounts(node.children || []),
      };
    });
    return withCounts(buildModuleTree(moduleList));
  }, [moduleList, countByModule]);

  const clearSelection = () => {
    setMode('explicit');
    setExplicit([]);
  };

  const resetFilters = () => {
    setKeyword('');
    setModuleKey(null);
    setStatuses(DEFAULT_STATUSES);
    setPriorities([]);
    setTypes([]);
    setTags([]);
    setEndpointIds([]);
    setSort('newest');
  };

  const openCase = (row: any) => window.open(`/cases/${row.id}`, '_blank');

  const submit = async () => {
    if (!selectedIds.length) return;
    setSubmitting(true);
    try {
      await onSubmit(selectedIds, mode, relinkCount);
      clearSelection();
    } catch {
      // 失败提示由调用方给出（已携带业务上下文），此处只负责解锁按钮
    } finally {
      setSubmitting(false);
    }
  };

  const columns = buildPickerColumns({ targetSet, targetTag, linkedElsewhere, relink, openCase });

  const emptyText = rows.length === 0
    ? <Empty description="用例库为空" />
    : baseAddableCount === 0
      ? <Empty description={emptyAddableText} />
      : <Empty description="没有匹配的用例，试试放宽筛选条件" />;

  const hiddenFilterActive = [statuses, priorities, types, tags, endpointIds, null]
    .slice(visibleFilterCount)
    .some((v) => Array.isArray(v) && v.length > 0);

  return (
    <Drawer
      title={title}
      open={open}
      onClose={onClose}
      width={width}
      destroyOnClose
      afterOpenChange={(opened) => setReady(opened)}
      className="vcp-drawer"
      styles={{ body: { padding: '12px 16px', display: 'flex', flexDirection: 'column', overflow: 'hidden' } }}
      footer={
        <div className="vcp-footer">
          <div className="vcp-footer-summary">
            <span className="vcp-footer-count">已选 <b>{selectedIds.length}</b> / {addableRows.length} 条</span>
            {priorityStats.length > 0 && <span className="vcp-footer-dist">{priorityStats.join(' · ')}</span>}
            {relinkCount > 0 && <span className="vcp-footer-hint">含 {relinkCount} 条将改挂（解除原需求点关联）</span>}
            {outsideCount > 0 && <span className="vcp-footer-hint">含 {outsideCount} 条不在当前筛选中，仍会{verb}</span>}
          </div>
          <Space size={8}>
            {selectedIds.length > 0 && <Button onClick={clearSelection}>清空</Button>}
            <Button type="primary" loading={submitting} disabled={!selectedIds.length} onClick={() => void submit()}>
              {submitLabel(selectedIds.length, mode, relinkCount)}
            </Button>
          </Space>
        </div>
      }
    >
      <div className="vcp-banner">
        <span className="vcp-banner-text">
          {loading
            ? '正在加载用例库…'
            : <>可{verb} <b>{baseAddableCount}</b> 条{baseBlockedCount > 0 && <>，另有 <b>{baseBlockedCount}</b> 条{targetSummaryLabel}{showTarget ? '（置灰标识）' : `（已隐藏，可打开「${showTargetLabel}」查看）`}</>}</>}
        </span>
        {!loading && mode !== 'all' && addableRows.length > 0 && (
          <button type="button" className="vcp-select-all-link" onClick={() => setMode('all')}>
            全选全部 {addableRows.length} 条
          </button>
        )}
      </div>
      <div className="vcp-layout">
        <PickerRail
          keyword={keyword}
          setKeyword={setKeyword}
          moduleKey={moduleKey}
          setModuleKey={setModuleKey}
          baseAddableCount={baseAddableCount}
          treeNodes={treeNodes}
          moduleList={moduleList}
        />
        <div className="vcp-main">
          <PickerToolbar
            statuses={statuses}
            priorities={priorities}
            types={types}
            tags={tags}
            endpointIds={endpointIds}
            sort={sort}
            setStatuses={setStatuses}
            setPriorities={setPriorities}
            setTypes={setTypes}
            setTags={setTags}
            setEndpointIds={setEndpointIds}
            setSort={setSort}
            tagOptions={tagOptions}
            endpointList={endpointList}
            visibleFilterCount={visibleFilterCount}
            hiddenFilterActive={hiddenFilterActive}
            moreOpen={moreOpen}
            setMoreOpen={setMoreOpen}
            showTarget={showTarget}
            setShowTarget={setShowTarget}
            showTargetLabel={showTargetLabel}
            allowRelink={allowRelink}
            relink={relink}
            onRelinkChange={onRelinkChange}
            resetFilters={resetFilters}
            toolbarRef={toolbarRef}
          />
          <PickerTable
            ready={ready}
            loading={loading}
            visibleRows={visibleRows}
            columns={columns}
            bodyHeight={bodyHeight}
            verb={verb}
            page={page}
            pageSize={pageSize}
            setPage={setPage}
            setPageSize={setPageSize}
            selectedIds={selectedIds}
            setExplicit={setExplicit}
            setMode={setMode}
            addableRows={addableRows}
            clearSelection={clearSelection}
            isSelectable={isSelectable}
            emptyText={emptyText}
            tableWrapRef={tableWrapRef}
          />
        </div>
      </div>
    </Drawer>
  );
}
