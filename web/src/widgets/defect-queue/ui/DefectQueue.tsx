/** 缺陷队列：概览胶囊、筛选与保存视图、列表/看板、批量操作。详情与新建在独立页面完成。 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState } from 'react';
import {
  App as AntApp, Badge, Button, Card, DatePicker, Dropdown, Input, Popover, Select, Space, Table, Tag, Tooltip, Empty,
} from 'antd';
import {
  CloudSyncOutlined, DeleteOutlined, DownloadOutlined, EyeOutlined, ReloadOutlined, SaveOutlined, SettingOutlined,
  UndoOutlined, UploadOutlined, UserSwitchOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { triggerDownload } from '../../../shared/api/client';
import { isSystemAdmin } from '../../../shared/lib/permissions';
import {
  batchUpdateDefects, batchTransitionDefects, createDefectView, deleteDefectRecord, deleteDefectView,
  exportDefectsBlob, fetchDefectViews, restoreDefectRecord, updateDefectView,
} from '../api/defectQueue';
import { useStore } from '../../../entities/session';
import { WorkspaceSection, DangerConfirm } from '../../../shared/ui';
import { DefectImportModal } from '../../../features/defect-import';
import { ZentaoSyncDrawer } from '../../../features/defect-zentao-sync';
import { HANDLING_STATUSES, RESOLUTION_LABEL, STATUS_LABEL, normalizeSeverity, severityLabel, STATUS_COLOR } from '../../../entities/defect';
import { useDefectQueueData } from '../model/useDefectQueueData';
import { useDefectQuery } from '../model/useDefectQuery';
import { buildDefectColumns } from '../model/defectColumns';
import {
  COLUMN_KEYS, DEFAULT_COLUMNS, DEFAULT_RESOLUTION_OPTIONS, DENSITY_OPTIONS, DUE_OPTIONS, EMPTY_FILTERS,
  FILTER_KEYS, HANDLING_FILTER_VALUE, PRIORITY_OPTIONS, QUICK_VIEW_OPTIONS, SEVERITY_OPTIONS, SOURCE_OPTIONS,
  VIEW_MODE_OPTIONS, VIEW_SCOPE_OPTIONS, sameDefectFilters,
} from '../model/defectQueueModel';
import type { DefectFilters, DefectRow } from '../model/defectQueueModel';

/** 虚拟表横向自绘滚动条高度：scroll.y 在表体实测高基础上为它预留的条带 */
const VIRTUAL_HSCROLL_RESERVE = 8;

export default function DefectQueue({ onSelectedChange }: { onSelectedChange?: (keys: React.Key[]) => void }) {
  const { project, user } = useStore();
  const navigate = useNavigate();
  const { message, modal } = AntApp.useApp();
  const isAdmin = isSystemAdmin(user);
  const [params] = useSearchParams();
  const defectTableRef = useRef<HTMLDivElement>(null);
  const [tableScrollY, setTableScrollY] = useState(360);
  const data = useDefectQueueData(project?.id);
  const query = useDefectQuery(data, project?.id);
  const { filters, filtersRef, viewId, setViewId, committedKeywordRef, load, patchFilters, submitFilters, changePage, selectView, resetFilters } = query;
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  useEffect(() => { onSelectedChange?.(selectedRowKeys); }, [selectedRowKeys, onSelectedChange]);
  const [density, setDensity] = useState<'small' | 'middle'>('small');
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [viewScope, setViewScope] = useState<'private' | 'shared'>('private');
  const [visibleColumns, setVisibleColumns] = useState<string[]>(DEFAULT_COLUMNS);
  const [importOpen, setImportOpen] = useState(false);
  const [zentaoOpen, setZentaoOpen] = useState(false);

  const { rows, total, page, setPage, pageSize, viewMode, setViewMode, showDeleted, setShowDeleted, boardColumns, views, setViews, overview, meta, loading, loadError } = data;

  // 虚拟表 scroll.y 跟随表体实际空间，MutationObserver 追踪 antd 重建的虚拟表体。
  useLayoutEffect(() => {
    const shell = defectTableRef.current;
    if (!shell) return;
    let tbody: HTMLElement | undefined;
    const observer = new ResizeObserver(() => { if (tbody) syncScrollY(tbody); });
    const syncScrollY = (node: HTMLElement) => {
      const next = Math.max(160, Math.floor(node.clientHeight - VIRTUAL_HSCROLL_RESERVE));
      setTableScrollY((current) => current === next ? current : next);
    };
    const bind = (next: HTMLElement) => {
      if (next !== tbody) {
        observer.disconnect();
        observer.observe(next);
        tbody = next;
      }
      syncScrollY(next);
    };
    const mutation = new MutationObserver(() => {
      const next = shell.querySelector<HTMLElement>('.ant-table-tbody-virtual');
      if (next) bind(next);
    });
    mutation.observe(shell, { childList: true, subtree: true });
    const initial = shell.querySelector<HTMLElement>('.ant-table-tbody-virtual');
    if (initial) bind(initial);
    return () => { mutation.disconnect(); observer.disconnect(); };
  }, [viewMode, showDeleted]);

  const refresh = useCallback(async () => {
    await load(page);
    void data.loadOverview();
  }, [data.loadOverview, load, page]);
  /** 导入完成：统计立即刷新；列表交给页码/查询 effect，只有已在第一页时才显式重拉。 */
  const finishImport = useCallback(() => {
    void data.loadOverview();
    if (page === 1) void load(1);
    else setPage(1);
  }, [data.loadOverview, load, page, setPage]);

  useEffect(() => {
    const id = Number(params.get('open'));
    if (id) navigate(`/defects/${id}`, { replace: true });
    if (params.get('open_new') === '1') navigate('/defects/new', { replace: true });
    const next = FILTER_KEYS.reduce<Record<string, string>>((result, key) => {
      const value = params.get(key);
      if (value !== null) result[key] = value;
      return result;
    }, {});
    if (typeof next.keyword === 'string' && next.keyword) committedKeywordRef.current = next.keyword;
    if (Object.keys(next).length) query.applyFilters({ ...EMPTY_FILTERS, ...next }, next.keyword || '');
    // query.applyFilters 稳定，URL 参数是深链的唯一来源。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, navigate]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || (event.target as HTMLElement)?.isContentEditable) return;
      if (event.key.toLowerCase() === 'n') { event.preventDefault(); navigate('/defects/new'); }
      if (event.key === '/') { event.preventDefault(); document.querySelector<HTMLInputElement>('.defect-filterbar input')?.focus(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate]);

  useEffect(() => {
    if (!project) return;
    const key = `defect_columns:${project.id}`;
    const migratedKey = `defect_columns:created-at-migrated:${project.id}`;
    try {
      const saved = JSON.parse(localStorage.getItem(key) || 'null');
      let savedKeys: string[] = Array.isArray(saved) ? saved.filter((item: string) => COLUMN_KEYS.includes(item)) : [];
      // 创建时间为后加列：存量偏好只补注一次，不覆盖用户后续手动隐藏的选择。
      if (savedKeys.length && !localStorage.getItem(migratedKey)) {
        if (!savedKeys.includes('created_at')) {
          savedKeys = [...savedKeys, 'created_at'];
          localStorage.setItem(key, JSON.stringify(savedKeys));
        }
        localStorage.setItem(migratedKey, '1');
      }
      setVisibleColumns(savedKeys.length ? [...new Set([...savedKeys, 'operation'])] : DEFAULT_COLUMNS);
    } catch {
      setVisibleColumns(DEFAULT_COLUMNS);
    }
  }, [project?.id]);

  const batchUpdate = async (fields: Record<string, unknown>) => {
    if (!selectedRowKeys.length) return;
    const ids = selectedRowKeys;
    modal.confirm({ title: `批量更新 ${ids.length} 个缺陷`, content: '确认将所选字段应用到全部选中缺陷？', onOk: async () => {
      try {
        const result = await batchUpdateDefects({ project_id: project?.id, ids, fields });
        setSelectedRowKeys([]);
        await refresh();
        if (result.failed?.length) message.warning(`成功 ${result.succeeded?.length || 0} 个，失败 ${result.failed.length} 个`);
        else message.success(`已更新 ${result.count || ids.length} 个`);
      } catch { message.error('批量更新失败，请重试'); }
    } });
  };
  const askText = (title: string, placeholder: string): Promise<string | null> => new Promise((resolve) => {
    let value = '';
    modal.confirm({ title, content: <Input.TextArea autoFocus rows={4} placeholder={placeholder} onChange={(event) => { value = event.target.value; }} />, onOk: () => { if (!value.trim()) { message.warning('该字段不能为空'); return Promise.reject(); } resolve(value.trim()); }, onCancel: () => resolve(null) });
  });
  const batchSetDate = async () => { const value = await askText('批量设置计划日期', '请输入日期，例如 2026-08-31'); if (value) void batchUpdate({ target_fix_date: value }); };
  const batchSetLabels = async () => { const value = await askText('批量添加标签', '请输入逗号分隔的标签'); if (value) void batchUpdate({ labels_add: value }); };
  const batchTransition = async (status: string, ids: React.Key[] = selectedRowKeys) => {
    if (!ids.length) return;
    let extra: Record<string, unknown> = {};
    if (status === 'reopened') { const note = await askText('重新打开原因', '请填写重新打开原因'); if (note === null) return; extra.transition_note = note; }
    if (status === 'closed') { const note = await askText('验证结论', '请填写批量验证结论'); if (note === null) return; extra.verification_note = note; }
    modal.confirm({ title: `批量流转 ${ids.length} 个缺陷`, content: `目标状态：${STATUS_LABEL[status] || status}`, onOk: async () => {
      try {
        const { data: result } = await batchTransitionDefects({ project_id: project?.id, ids, status, ...extra });
        setSelectedRowKeys([]);
        await refresh();
        if (result.failed?.length) message.warning(`成功 ${result.succeeded?.length || 0} 个，失败 ${result.failed.length} 个`);
        else message.success('批量流转已完成');
      } catch { message.error('批量流转失败，请重试'); }
    } });
  };
  const assignToMe = useCallback(async (row: DefectRow) => {
    if (!user) return;
    try {
      await batchUpdateDefects({ project_id: project?.id, ids: [row.id], fields: { assignee_user_id: user.id } });
      message.success('已指派给我');
      await refresh();
    } catch { message.error('指派失败，请重试'); }
  }, [user?.id, project?.id, message, refresh]);

  const deleteDefect = useCallback((row: DefectRow) => {
    modal.confirm({
      title: `删除缺陷 ${row.defect_no}？`,
      content: '软删除：编号不回收，执行记录等关联数据保留；可随时在「已删除」视图中恢复。',
      okText: '删除', okButtonProps: { danger: true },
      onOk: async () => { await deleteDefectRecord(row.id); message.success('缺陷已删除'); await refresh(); },
    });
  }, [modal, refresh]);
  const restoreDefect = useCallback(async (row: DefectRow) => {
    await restoreDefectRecord(row.id);
    message.success('缺陷已恢复');
    await refresh();
  }, [message, refresh]);

  const [exporting, setExporting] = useState(false);
  const exportDefects = async (format: 'xlsx' | 'csv') => {
    if (exporting) return;
    setExporting(true);
    const hide = message.loading('正在导出缺陷...', 0);
    try {
      const applied = { ...filtersRef.current, keyword: committedKeywordRef.current };
      const blob = await exportDefectsBlob({ project_id: project?.id, ...applied, format });
      triggerDownload(blob, `缺陷导出_${dayjs().format('YYYYMMDD_HHmm')}.${format}`);
      message.success('缺陷导出完成');
    } finally { hide(); setExporting(false); }
  };

  const saveView = async () => {
    let name = '';
    let scope: 'private' | 'shared' = isAdmin ? viewScope : 'private';
    modal.confirm({
      title: '保存缺陷视图',
      content: <Space direction="vertical" style={{ width: '100%' }}><Input autoFocus placeholder="如：我的 P0/P1 待验证" onChange={(event) => { name = event.target.value; }} /><Select value={scope} disabled={!isAdmin} style={{ width: '100%' }} options={VIEW_SCOPE_OPTIONS} onChange={(value) => { scope = value; setViewScope(value); }} /></Space>,
      onOk: async () => {
        if (!name.trim()) { message.warning('请输入视图名称'); return Promise.reject(); }
        const saved = await createDefectView({ project_id: project?.id, name: name.trim(), filters: { ...filtersRef.current, keyword: committedKeywordRef.current }, scope });
        const list = await fetchDefectViews(project?.id as number);
        setViews(list || []);
        setViewId(saved.id);
        message.success('视图已保存');
      },
    });
  };
  const updateView = async () => {
    const selected = views.find((item) => item.id === viewId);
    if (!selected || !viewId) return;
    try {
      await updateDefectView(viewId, { name: selected.name, filters: { ...filtersRef.current, keyword: committedKeywordRef.current }, scope: selected.scope });
      setViews((items) => items.map((item) => item.id === viewId ? { ...item, filters: { ...filtersRef.current, keyword: committedKeywordRef.current } } : item));
      message.success('视图已更新');
    } catch { message.error('视图更新失败，请重试'); }
  };
  const deleteView = async () => {
    if (!viewId) return;
    try { await deleteDefectView(viewId); setViews((items) => items.filter((item) => item.id !== viewId)); setViewId(undefined); message.success('视图已删除'); }
    catch { message.error('视图删除失败，请重试'); }
  };

  const statusOptions = useMemo(() => (meta.statuses?.length ? meta.statuses : Object.keys(STATUS_LABEL)).map((value) => ({ value, label: STATUS_LABEL[value] || value })), [meta.statuses]);
  const userOptions = useMemo(() => meta.users.map((item) => ({ value: item.id, label: item.display_name || item.username || String(item.id) })), [meta.users]);
  const versionOptions = useMemo(() => meta.versions.map((item) => ({ value: item.id, label: item.name })), [meta.versions]);
  const resolutionOptions = useMemo(() => (meta.resolution_types?.length ? meta.resolution_types : Object.keys(RESOLUTION_LABEL)).map((value) => ({ value, label: RESOLUTION_LABEL[value] || value })), [meta.resolution_types]);
  const viewOptions = useMemo(() => views.map((view) => ({ value: view.id, label: `${view.name}${view.scope === 'shared' ? ' · 共享' : ''}` })), [views]);
  const selectedView = views.find((item) => item.id === viewId);
  const viewDirty = Boolean(viewId && !sameDefectFilters(filters, selectedView?.filters as DefectFilters | undefined));
  const hasAnyFilter = FILTER_KEYS.some((key) => String(filters[key] || '').trim());
  const advancedActiveCount = FILTER_KEYS.filter((key) => !['keyword', 'status', 'severity', 'priority'].includes(key) && String(filters[key] || '').trim()).length;
  const statusFilterValues = filters.status ? filters.status.split(',') : [];

  const allColumns = useMemo(() => buildDefectColumns({ isAdmin, showDeleted, userId: user?.id, navigate, assignToMe, deleteDefect, restoreDefect }), [isAdmin, showDeleted, user?.id, navigate, assignToMe, deleteDefect, restoreDefect]);
  const columns = useMemo(() => allColumns.filter((column) => column.key === 'operation' || visibleColumns.includes(String(column.dataIndex || column.key))), [allColumns, visibleColumns]);
  const scrollX = useMemo(() => columns.reduce((sum, column) => sum + Number(column.width || 240), 44), [columns]);
  const pagination = useMemo(() => ({
    current: page, pageSize, total, showSizeChanger: true, pageSizeOptions: ['20', '50', '100'],
    showTotal: (count: number) => `共 ${count} 条`, onChange: changePage,
  }), [page, pageSize, total, changePage]);
  const rowSelection = useMemo(() => showDeleted ? undefined : { columnWidth: 44, selectedRowKeys, onChange: setSelectedRowKeys }, [showDeleted, selectedRowKeys]);
  const columnMenu = useMemo(() => ({
    items: allColumns.map((column) => ({
      key: String(column.dataIndex || column.key),
      label: `${visibleColumns.includes(String(column.dataIndex || column.key)) ? '✓ ' : ''}${column.title}`,
      onClick: () => setVisibleColumns((current) => {
        const key = String(column.dataIndex || column.key);
        const next = current.includes(key) ? current.filter((item) => item !== key) : [...current, key];
        if (project) localStorage.setItem(`defect_columns:${project.id}`, JSON.stringify(next));
        return next;
      }),
    })),
  }), [allColumns, visibleColumns, project?.id]);

  const byStatus = overview.by_status || {};
  const totalCount = useMemo(() => Object.values(byStatus).reduce((sum, count) => sum + Number(count || 0), 0), [byStatus]);
  const noPillDimension = !filters.status && !filters.view && !filters.due;
  const handlingActive = !filters.view && !filters.due && statusFilterValues.length === HANDLING_STATUSES.length && HANDLING_STATUSES.every((status) => statusFilterValues.includes(status));
  const singleStatusActive = (value: string) => !filters.view && !filters.due && statusFilterValues.length === 1 && statusFilterValues[0] === value;
  const selectPill = (scope: Partial<DefectFilters>) => patchFilters({ status: '', view: '', due: '', ...scope });
  const overviewPills = [
    { key: 'all', label: '全部', count: totalCount, active: noPillDimension, danger: false, scope: {} },
    { key: 'handling', label: '待处理', count: HANDLING_STATUSES.reduce((sum, status) => sum + Number(byStatus[status] || 0), 0), active: handlingActive, danger: false, scope: { status: HANDLING_FILTER_VALUE } },
    { key: 'confirm', label: '待确认', count: overview.pending_confirmation || 0, active: singleStatusActive('pending_confirmation'), danger: false, scope: { status: 'pending_confirmation' } },
    { key: 'verify', label: '待验证', count: overview.pending_verification || 0, active: singleStatusActive('pending_verification'), danger: false, scope: { status: 'pending_verification' } },
    { key: 'mine', label: '我的待办', count: overview.mine || 0, active: filters.view === 'mine' && !filters.status && !filters.due, danger: false, scope: { view: 'mine' } },
    { key: 'overdue', label: '已逾期', count: overview.overdue || 0, active: filters.due === 'overdue' && !filters.status && !filters.view, danger: true, scope: { due: 'overdue' } },
    { key: 'due_soon', label: '3天内到期', count: overview.due_soon || 0, active: filters.due === 'due_soon' && !filters.status && !filters.view, danger: false, scope: { due: 'due_soon' } },
  ];

  const emptyText = loadError
    ? <Empty description="缺陷列表加载失败"><Button type="primary" onClick={() => void load(page)}>重试</Button></Empty>
    : total === 0
      ? showDeleted ? <Empty description="回收站为空，删除的缺陷会出现在这里" />
        : hasAnyFilter ? <Empty description="没有符合条件的缺陷"><Button onClick={resetFilters}>重置筛选</Button></Empty>
          : <Empty description="项目还没有缺陷，按 N 或右上角「新建缺陷」创建" />
      : <Empty description="没有符合条件的缺陷" />;

  const openSavedView = (value: number | undefined) => selectView(value, views);
  const toggleColumns = columnMenu;

  return <>
    <div className="defect-overview">
      {overviewPills.map((pill) => (
        <button key={pill.key} type="button" className={`defect-overview-pill${pill.active ? ' is-active' : ''}${pill.danger ? ' is-danger' : ''}`} onClick={() => selectPill(pill.active ? {} : pill.scope)}>
          {pill.label} <b>{pill.count}</b>
        </button>
      ))}
      <button type="button" className={`defect-overview-pill is-quiet${singleStatusActive('closed') ? ' is-active' : ''}`} onClick={() => selectPill(singleStatusActive('closed') ? {} : { status: 'closed' })}>已关闭 <b>{overview.closed || 0}</b></button>
      {isAdmin && <button type="button" className={`defect-overview-pill is-quiet${showDeleted ? ' is-active' : ''}`} onClick={() => { setShowDeleted((current) => !current); setPage(1); }}>已删除 <b>{overview.deleted || 0}</b></button>}
    </div>
    <WorkspaceSection className="defect-queue-section" title={<Space size={8}><span>缺陷队列</span><Tag className="defect-queue-count">{total}</Tag></Space>} extra={<Space size={8} wrap>
      <Select className="defect-view-mode" value={viewMode} disabled={showDeleted} options={VIEW_MODE_OPTIONS} onChange={(value) => { setViewMode(value); setPage(1); }} />
      <Select className="defect-saved-view" value={viewId} allowClear placeholder="已保存视图" popupMatchSelectWidth={false} options={viewOptions} onChange={openSavedView} />
      <Dropdown menu={toggleColumns} trigger={['click']}><Button icon={<SettingOutlined />}>列设置</Button></Dropdown>
      <Dropdown menu={{ items: [{ key: 'xlsx', label: '导出 xlsx（禅道兼容全字段）' }, { key: 'csv', label: '导出 csv' }], onClick: ({ key }) => void exportDefects(key as 'xlsx' | 'csv') }} trigger={['click']}>
        <Button aria-label="导出缺陷" icon={<DownloadOutlined />} loading={exporting} />
      </Dropdown>
      <Tooltip title="导入缺陷（禅道格式）"><Button aria-label="导入缺陷" icon={<UploadOutlined />} onClick={() => setImportOpen(true)} /></Tooltip>
      <Tooltip title="禅道双向同步"><Button aria-label="禅道同步" icon={<CloudSyncOutlined />} onClick={() => setZentaoOpen(true)} /></Tooltip>
      <Tooltip title="刷新"><Button aria-label="刷新" icon={<ReloadOutlined />} onClick={() => void refresh()} /></Tooltip>
    </Space>}>
      <div className="defect-filterbar">
        <div className="defect-filter-primary">
          <Input.Search allowClear placeholder="搜索编号、标题、描述" className="defect-f-keyword" value={filters.keyword} onChange={(event) => patchFilters({ keyword: event.target.value })} onSearch={(value) => void submitFilters({ keyword: value || '' }, value || '')} />
          <Select className="defect-f-status" mode="multiple" allowClear maxTagCount="responsive" placeholder="状态" popupMatchSelectWidth={false} value={statusFilterValues} options={statusOptions} onChange={(values) => patchFilters({ status: (values as string[]).join(',') })} />
          <Select className="defect-f-priority" allowClear placeholder="优先级" options={PRIORITY_OPTIONS} onChange={(value) => patchFilters({ priority: value || '' })} />
          <Select className="defect-f-severity" allowClear placeholder="严重度" options={SEVERITY_OPTIONS} onChange={(value) => patchFilters({ severity: value || '' })} />
          <Popover open={moreFiltersOpen} onOpenChange={setMoreFiltersOpen} trigger="click" placement="bottomRight" content={<div className="defect-more-panel">
            <Select allowClear placeholder="版本" options={versionOptions} onChange={(value) => patchFilters({ version_id: value ? String(value) : '' })} />
            <Select allowClear placeholder="来源" options={SOURCE_OPTIONS} onChange={(value) => patchFilters({ source: value || '' })} />
            <Select allowClear placeholder="解决方案" options={resolutionOptions} onChange={(value) => patchFilters({ resolution_type: value || '' })} />
            <Select allowClear placeholder="时效" options={DUE_OPTIONS} onChange={(value) => patchFilters({ due: value || '' })} />
            <DatePicker.RangePicker className="defect-f-created" allowEmpty={[true, true]} placeholder={['创建开始日期', '创建结束日期']} value={[filters.created_from ? dayjs(filters.created_from) : null, filters.created_to ? dayjs(filters.created_to) : null]} onChange={(range) => patchFilters({ created_from: range?.[0] ? range[0].format('YYYY-MM-DD') : '', created_to: range?.[1] ? range[1].format('YYYY-MM-DD') : '' })} />
            <Select allowClear placeholder="由谁创建" options={userOptions} onChange={(value) => patchFilters({ reporter_user_id: value ? String(value) : '' })} />
            <Select allowClear placeholder="验证人" options={userOptions} onChange={(value) => patchFilters({ verifier_user_id: value ? String(value) : '' })} />
            <Input.Search allowClear placeholder="标签" value={filters.label || ''} onSearch={(value) => void submitFilters({ label: value || '' })} />
            <Select allowClear value={filters.view || undefined} placeholder="快速视图" options={QUICK_VIEW_OPTIONS} onChange={(value) => patchFilters({ view: value || '' })} />
            <Select value={density} options={DENSITY_OPTIONS} onChange={setDensity} />
          </div>}>
            <Button className={`defect-more-btn${advancedActiveCount ? ' is-active' : ''}`}>更多筛选{advancedActiveCount ? ` · ${advancedActiveCount}` : ''}</Button>
          </Popover>
        </div>
        <div className="defect-filter-utilities">
          <Button icon={<SaveOutlined />} disabled={!viewId && !hasAnyFilter} onClick={() => void (viewId ? updateView() : saveView())}>{viewId ? '更新视图' : '保存视图'}</Button>
          {viewId && <DangerConfirm title="删除当前视图？" description="删除后不会影响缺陷数据。" onConfirm={deleteView}><Button danger>删除视图</Button></DangerConfirm>}
          <Button onClick={resetFilters}>重置筛选</Button>
        </div>
      </div>
      {selectedRowKeys.length > 0 && !showDeleted && <div className="defect-batchbar"><span>已选 {selectedRowKeys.length} 项</span><Select placeholder="批量指派负责人" options={userOptions} onChange={(value) => void batchUpdate({ assignee_user_id: value })} /><Select placeholder="批量设置验证人" options={userOptions} onChange={(value) => void batchUpdate({ verifier_user_id: value })} /><Select placeholder="批量设置优先级" options={PRIORITY_OPTIONS} onChange={(value) => void batchUpdate({ priority: value })} /><Select placeholder="批量状态流转" options={statusOptions} onChange={(value) => void batchTransition(value)} /><Button onClick={batchSetDate}>计划日期</Button><Button onClick={batchSetLabels}>添加标签</Button><Button onClick={() => void batchUpdate({ assignee_user_id: null })}>取消指派</Button></div>}
      {viewMode === 'board' && !showDeleted
        ? <div className="defect-board">{Object.entries(boardColumns).map(([status, column]) => <div className="defect-board-column" key={status} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); const id = Number(event.dataTransfer.getData('defect-id')); if (id) void batchTransition(status, [id]); }}><div className="defect-board-column-head"><span>{STATUS_LABEL[status] || status}</span><Badge count={column.count} showZero /></div>{column.rows.map((row) => <Card size="small" className="defect-board-card" key={row.id} draggable onDragStart={(event) => event.dataTransfer.setData('defect-id', String(row.id))} onClick={() => navigate(`/defects/${row.id}`)}><div className="mono">{row.defect_no}</div><div className="defect-board-title">{row.title}</div><Space size={4} className="defect-board-card-meta"><span className="defect-sev"><i className={`defect-sev-dot is-${normalizeSeverity(row.severity)}`} />{severityLabel(row.severity)}</span><Tag color={STATUS_COLOR[row.status]}>{row.priority}</Tag>{row.due_state === 'overdue' && <span className="defect-overdue">已逾期</span>}{row.current_node_assignee_name && <span className="muted">{row.current_node_assignee_name}</span>}</Space></Card>)}</div>)}</div>
        : <div className="defect-table-shell" ref={defectTableRef}><Table className={`defect-table is-${density}`} size={density} rowKey="id" virtual loading={loading} dataSource={rows} columns={columns} rowSelection={rowSelection} scroll={{ x: scrollX, y: tableScrollY }} pagination={pagination} locale={{ emptyText }} /></div>}
    </WorkspaceSection>
    {project && <>
      <DefectImportModal projectId={project.id} open={importOpen} onClose={() => setImportOpen(false)} onDone={finishImport} />
      <ZentaoSyncDrawer projectId={project.id} open={zentaoOpen} onClose={() => setZentaoOpen(false)} onSynced={() => void refresh()} />
    </>}
  </>;
}
