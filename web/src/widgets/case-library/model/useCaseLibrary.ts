/** 用例库工作区状态：列表查询、筛选/视图、模块树、回收站、查重与批量操作。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp, Form } from 'antd';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useStore } from '../../../entities/session';
import { CASE_STATUS_MAP, caseFilterQueryParams } from '../../../entities/case';
import { RESULT_MAP } from '../../../entities/execution';
import { buildModuleTree } from '../../../shared/api/client';
import {
  addCasesToVersion,
  bulkDeleteCases,
  bulkUpdateCaseStatus,
  clearCaseTrash,
  createCaseFilterView,
  createCaseModule,
  deleteCaseById,
  deleteCaseFilterView,
  deleteCaseModule,
  fetchCaseAuthors,
  fetchCaseDuplicates,
  fetchCaseFilterViews,
  fetchCaseList,
  fetchCaseModules,
  fetchCaseTags,
  fetchDeletedCases,
  fetchProjectDimensions,
  fetchScenarioOverview,
  fetchVersions,
  permanentDeleteCaseById,
  renameCaseModule,
  restoreCaseById,
  updateCaseFilterView,
} from '../api/caseLibrary';
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_VISIBLE_COLUMNS,
  PRIMARY_FILTER_KEYS,
  SINGLE_VALUE_FILTERS,
  TOGGLEABLE_COLUMNS,
} from '../config/caseLibrary';

export function useCaseLibrary() {
  const project = useStore((s) => s.project);
  const user = useStore((s) => s.user);
  const caseFilters = useStore((s) => s.caseFilters);
  const setCaseFilters = useStore((s) => s.setCaseFilters);
  const { message, modal } = AntApp.useApp();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const canWrite = ['admin', 'member'].includes(user?.role || '');

  const savedState = project ? caseFilters[project.id] : undefined;
  const [data, setData] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  /** 列表加载失败标记：与「还没有用例」空态区分，失败渲染重试 */
  const [loadError, setLoadError] = useState(false);
  const [page, setPage] = useState(savedState?.page || 1);
  const [pageSize, setPageSize] = useState(savedState?.pageSize || DEFAULT_PAGE_SIZE);
  const [filters, setFilters] = useState<Record<string, any>>(savedState?.filters || {});
  const [modules, setModules] = useState<any[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [authors, setAuthors] = useState<Array<{ id: number; name: string }>>([]);
  const [dimensions, setDimensions] = useState<{ endpoints: any[]; domains: any[] }>({ endpoints: [], domains: [] });
  /** 项目需求场景：用于「场景」筛选值展示与列表标签筛选 */
  const [scenarios, setScenarios] = useState<Array<{ id: number; name: string }>>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [views, setViews] = useState<any[]>([]);
  const [viewId, setViewId] = useState<number | undefined>();
  const [navCollapsed, setNavCollapsed] = useState(() => localStorage.getItem('case_nav_collapsed') === '1');
  const [visibleColumns, setVisibleColumns] = useState<string[]>(DEFAULT_VISIBLE_COLUMNS);

  const [importOpen, setImportOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [moduleOpen, setModuleOpen] = useState(false);
  const [selectedModule, setSelectedModule] = useState<number | null>(null);
  const [moduleForm] = Form.useForm();

  const [trashOpen, setTrashOpen] = useState(false);
  const [trashList, setTrashList] = useState<any[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);

  const [dupOpen, setDupOpen] = useState(false);
  const [dupLoading, setDupLoading] = useState(false);
  const [dupData, setDupData] = useState<{ total: number; groups: any[]; similar_total?: number; similar_groups?: any[] }>({ total: 0, groups: [] });
  const [dupDeleting, setDupDeleting] = useState<number[]>([]);

  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [viewName, setViewName] = useState('');
  const [versionPickerOpen, setVersionPickerOpen] = useState(false);
  const [versionOptions, setVersionOptions] = useState<any[]>([]);
  const [versionTarget, setVersionTarget] = useState<number | undefined>();
  const [addingVersion, setAddingVersion] = useState(false);

  const tableShellRef = useRef<HTMLDivElement>(null);
  const [tableScrollY, setTableScrollY] = useState(320);
  const [availableWidth, setAvailableWidth] = useState(0);
  const hydratedProject = useRef<number | null>(null);
  const requestSeq = useRef(0);
  const [ready, setReady] = useState(false);

  /* ---------- 表体高度与可用宽度：宽度取自表体实际内容区，直接对齐 rc-table 的滚动条预留 ---------- */
  useLayoutEffect(() => {
    const shell = tableShellRef.current;
    if (!shell) return;
    const update = () => {
      const body = shell.querySelector<HTMLElement>('.ant-table-body');
      const width = body?.clientWidth || Math.max(0, shell.clientWidth - 12);
      setAvailableWidth((current) => (current === width ? current : width));
      setTableScrollY((current) => {
        const next = Math.max(160, Math.floor(shell.clientHeight - 92));
        return current === next ? current : next;
      });
    };
    // 一次布局变化可能连发多次回调，合并到同一帧，避免表格被反复整表重渲染。
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        update();
      });
    };
    update();
    const observer = new ResizeObserver(schedule);
    observer.observe(shell);
    return () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, []);

  /* ---------- 进入页面时恢复筛选：优先 URL 深链，其次本地会话 ---------- */
  useEffect(() => {
    if (!project || hydratedProject.current === project.id) return;
    const first = hydratedProject.current === null;
    hydratedProject.current = project.id;
    setSelected([]);
    setViewId(undefined);

    const moduleId = Number(searchParams.get('module_id'));
    const authorUserIds = (searchParams.get('author_user_ids') || '').split(',').map(Number).filter(Boolean);
    if (first && (moduleId || authorUserIds.length || searchParams.get('open_new') === '1')) {
      if (moduleId || authorUserIds.length) {
        setFilters({
          ...(moduleId ? { module_ids: [moduleId] } : {}),
          ...(authorUserIds.length ? { authors: authorUserIds } : {}),
        });
        setPage(1);
      }
      if (searchParams.get('open_new') === '1' && canWrite) {
        navigate('/cases/new');
        return;
      }
    } else {
      const saved = caseFilters[project.id];
      if (saved) {
        setFilters(saved.filters || {});
        setPage(saved.page || 1);
        setPageSize(saved.pageSize || DEFAULT_PAGE_SIZE);
      }
    }
    setReady(true);
  }, [project?.id]);

  useEffect(() => {
    if (!project) return;
    fetchCaseModules(project.id).then((data) => setModules(data));
    fetchCaseTags(project.id).then((data) => setTags(data));
    fetchCaseAuthors(project.id).then((data) => setAuthors(data));
    fetchCaseFilterViews(project.id).then((data) => setViews(data));
    fetchProjectDimensions(project.id).then((data) => setDimensions(data));
    fetchScenarioOverview(project.id)
      .then((data) => setScenarios(Array.isArray(data?.scenarios) ? data.scenarios : []))
      .catch(() => setScenarios([]));
    try {
      const raw = localStorage.getItem(`case_columns:${project.id}`);
      const parsed = raw ? JSON.parse(raw) : null;
      let next = Array.isArray(parsed) ? parsed.filter((key: string) => TOGGLEABLE_COLUMNS.includes(key)) : DEFAULT_VISIBLE_COLUMNS;
      // 存量列设置不含新增的「场景」列：一次性补入；用户之后手动隐藏不再追加
      const scenarioSeenKey = `case_columns_scenario_seen:${project.id}`;
      if (Array.isArray(parsed) && !localStorage.getItem(scenarioSeenKey) && !next.includes('scenario')) {
        next = [...next, 'scenario'];
        localStorage.setItem(`case_columns:${project.id}`, JSON.stringify(next));
      }
      localStorage.setItem(scenarioSeenKey, '1');
      setVisibleColumns(next.length ? next : DEFAULT_VISIBLE_COLUMNS);
    } catch {
      setVisibleColumns(DEFAULT_VISIBLE_COLUMNS);
    }
  }, [project?.id]);

  useEffect(() => {
    if (project && ready) setCaseFilters(project.id, { filters, page, pageSize });
  }, [filters, page, pageSize, project?.id, ready]);

  // 筛选/页码回写 URL：筛选状态可复制链接分享给同事、刷新直接还原（分页不入 URL，与工具函数口径一致）
  useEffect(() => {
    if (!ready) return;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(caseFilterQueryParams(filters))) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    }
    setSearchParams(params, { replace: true });
  }, [filters, ready, setSearchParams]);

  const reload = useCallback(async (p = page, ps = pageSize) => {
    if (!project) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const params: any = {
        project_id: project.id,
        page: p,
        page_size: ps,
        ...caseFilterQueryParams(filters),
      };
      const data = await fetchCaseList(params);
      if (seq !== requestSeq.current) return;
      setData(data.rows);
      setTotal(data.total);
      setSelected([]);
      setLoadError(false);
    } catch {
      // 失败与「还没有用例」空态区分：错误态渲染重试按钮（seq 守卫丢弃过期失败）
      if (seq === requestSeq.current) setLoadError(true);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [project?.id, filters, page, pageSize]);

  useEffect(() => {
    if (ready) reload();
  }, [reload, ready]);

  /* ---------- 筛选变更：统一入口，自动回到第一页 ---------- */
  const patchFilters = useCallback((patch: Record<string, any>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(1);
  }, []);

  const onKeywordCommit = useCallback((value: string) => {
    patchFilters({ keyword: value || undefined });
  }, [patchFilters]);

  const clearFilters = () => {
    setFilters({});
    setPage(1);
  };
  const removeFilter = (key: string, item?: any) => {
    setFilters((current) => {
      if (SINGLE_VALUE_FILTERS.has(key)) {
        const next = { ...current };
        delete next[key];
        return next;
      }
      const values = Array.isArray(current[key]) ? current[key].filter((value: any) => value !== item) : [];
      const next = { ...current };
      if (values.length) next[key] = values;
      else delete next[key];
      return next;
    });
    setPage(1);
  };

  const scenarioNameById = useMemo(
    () => new Map(scenarios.map((scenario) => [Number(scenario.id), String(scenario.name)])),
    [scenarios]
  );

  const selectedFilters = Object.entries(filters).flatMap(([key, rawValue]) => {
    const values = SINGLE_VALUE_FILTERS.has(key) ? [rawValue] : Array.isArray(rawValue) ? rawValue : [rawValue];
    return values.filter(Boolean).map((value) => ({ key, value }));
  });
  const filterCount = selectedFilters.length;
  // 「筛选」浮层角标：只统计收在浮层里的维度，常驻控件自带可见状态。
  const advancedCount = selectedFilters.filter(({ key }) => !PRIMARY_FILTER_KEYS.has(key)).length;

  const filterDisplayValue = (key: string, value: any) => {
    if (key === 'keyword') return String(value);
    if (key === 'no_module') return '未分类';
    if (key === 'module_ids') return modules.find((module) => module.id === value)?.name || value;
    if (key === 'endpoint_ids') return dimensions.endpoints.find((endpoint) => endpoint.id === value)?.name || value;
    if (key === 'business_domain_ids') return dimensions.domains.find((domain) => domain.id === value)?.name || value;
    if (key === 'statuses') return CASE_STATUS_MAP[value] || value;
    if (key === 'exec_status') return RESULT_MAP[value]?.label || value;
    if (key === 'has_requirement') return value === 'yes' ? '已关联需求点' : '未关联需求点';
    if (key === 'has_scenario') return value === 'yes' ? '仅 E2E 用例' : '仅普通用例';
    if (key === 'scenario_ids') return scenarioNameById.get(Number(value)) || `场景 #${value}`;
    return String(value);
  };

  /* ---------- 模块导航 ---------- */
  const moduleTree = useMemo(() => buildModuleTree(modules), [modules]);
  const checkedModuleIds = useMemo(() => (filters.module_ids || []).map(Number), [filters.module_ids]);
  const activeScopeName = useMemo(() => {
    const parts: string[] = [];
    if (checkedModuleIds.length === 1) parts.push(modules.find((module) => Number(module.id) === Number(checkedModuleIds[0]))?.name || '');
    else if (checkedModuleIds.length) parts.push(`${checkedModuleIds.length} 个模块`);
    if (filters.no_module) parts.push('未分类');
    return parts.filter(Boolean).join('、');
  }, [checkedModuleIds, filters.no_module, modules]);

  const loadModules = async () => {
    if (!project) return;
    const data = await fetchCaseModules(project.id);
    setModules(data);
  };

  const createModule = async (name: string, parentId: number | null, code?: string) => {
    await createCaseModule(project?.id as number, { name, code, parent_id: parentId });
    message.success('模块已创建');
    moduleForm.resetFields();
    await loadModules();
    reload();
  };
  const renameModule = async (id: number, name: string, code?: string) => {
    await renameCaseModule(id, { name, code });
    message.success('已重命名');
    moduleForm.resetFields();
    await loadModules();
    reload();
  };
  const deleteModule = async (id: number) => {
    await deleteCaseModule(id);
    message.success('模块已删除（关联用例转为未分类）');
    moduleForm.resetFields();
    setSelectedModule(null);
    await loadModules();
    reload();
  };

  /* ---------- 筛选视图 ---------- */
  const refreshViews = async () => {
    const data = await fetchCaseFilterViews(project?.id as number);
    setViews(data);
  };
  const onSaveView = async () => {
    if (!viewName.trim()) {
      message.warning('请输入视图名称');
      return;
    }
    if (viewId) {
      await updateCaseFilterView(viewId, { name: viewName.trim(), filters });
      message.success('视图已更新');
    } else {
      const data = await createCaseFilterView({ project_id: project?.id, name: viewName.trim(), filters });
      setViewId(data.id);
      message.success('视图已保存');
    }
    await refreshViews();
    setSaveViewOpen(false);
    setViewName('');
  };
  const onDeleteView = async () => {
    if (!viewId) return;
    await deleteCaseFilterView(viewId);
    message.success('视图已删除');
    setViewId(undefined);
    await refreshViews();
  };

  /* ---------- 回收站 / 查重 ---------- */
  const openTrash = async () => {
    setTrashOpen(true);
    setTrashLoading(true);
    try {
      const data = await fetchDeletedCases(project?.id as number);
      setTrashList(data);
    } finally {
      setTrashLoading(false);
    }
  };
  const onRestore = async (id: number) => {
    await restoreCaseById(id);
    message.success('已恢复');
    openTrash();
    reload();
  };
  const onPermanentDelete = async (id: number) => {
    await permanentDeleteCaseById(id);
    message.success('已彻底删除');
    openTrash();
    reload();
  };
  const onClearTrash = async () => {
    const data = await clearCaseTrash(project?.id as number);
    message.success(`已清空回收站（${data.deleted} 条）`);
    setTrashOpen(false);
    reload();
  };
  const loadDuplicates = async () => {
    if (!project) return;
    setDupLoading(true);
    try {
      const data = await fetchCaseDuplicates(project.id);
      setDupData(data);
    } finally {
      setDupLoading(false);
    }
  };
  const onDupOpen = async () => {
    setDupOpen(true);
    await loadDuplicates();
  };
  const dupRemove = async (ids: number[]) => {
    if (!ids.length) return;
    setDupDeleting((prev) => [...prev, ...ids]);
    try {
      await bulkDeleteCases(ids);
      message.success(`已删除 ${ids.length} 条重复用例`);
      await loadDuplicates();
      reload();
    } finally {
      setDupDeleting((prev) => prev.filter((x) => !ids.includes(x)));
    }
  };
  const similarGroups = dupData.similar_groups || [];
  // 分档信任：min_similarity=1 的组内全部配对内容完全相同，可安全批量清理；其余需人工甄别
  const identicalGroups = similarGroups.filter((group: any) => (group.min_similarity ?? 0) >= 0.999);
  const reviewGroups = similarGroups.filter((group: any) => (group.min_similarity ?? 0) < 0.999);
  const certainRedundant = dupData.total + identicalGroups.reduce((sum: number, group: any) => sum + group.count - 1, 0);
  const dupKeepNewestAll = () => {
    // 同名分组与完全重复分组按「每组保留最新一条」清理；高度相似组只提供逐组操作
    const ids = [
      ...dupData.groups.flatMap((group) => group.cases.slice(1).map((item: any) => item.id)),
      ...identicalGroups.flatMap((group: any) => group.cases.slice(1).map((item: any) => item.id)),
    ];
    if (!ids.length) {
      message.info('没有可清理的冗余用例');
      return;
    }
    void dupRemove(ids);
  };

  /* ---------- 行与批量操作 ---------- */
  const onDeleteOne = async (row: any) => {
    await deleteCaseById(row.id);
    message.success('已删除（可到回收站恢复）');
    setSelected((prev) => prev.filter((id) => id !== row.id));
    reload();
  };
  const confirmDeleteOne = (row: any) => {
    modal.confirm({
      title: '删除该用例？',
      content: '删除后进入回收站，可恢复；执行记录保留。',
      okText: '删除',
      okButtonProps: { danger: true },
      onOk: () => onDeleteOne(row),
    });
  };
  const onBatchDelete = async () => {
    if (!selected.length) return;
    await bulkDeleteCases(selected);
    message.success(`已删除 ${selected.length} 条（可到回收站恢复）`);
    setSelected([]);
    reload();
  };
  const onBatchStatus = async (status: string) => {
    if (!selected.length) return;
    await bulkUpdateCaseStatus(selected, status);
    message.success(`已将 ${selected.length} 条用例设为「${CASE_STATUS_MAP[status] || status}」`);
    setSelected([]);
    reload();
  };
  const onAddToVersion = async () => {
    if (!selected.length) return;
    const versions = (await fetchVersions(project?.id as number)) || [];
    if (!versions.length) {
      message.info('请先创建版本');
      navigate('/versions');
      return;
    }
    setVersionOptions(versions);
    setVersionTarget(versions[0].id);
    setVersionPickerOpen(true);
  };
  const confirmAddToVersion = async () => {
    if (!versionTarget) return;
    setAddingVersion(true);
    try {
      const data = await addCasesToVersion(versionTarget, selected, project?.id as number);
      const name = versionOptions.find((item) => item.id === versionTarget)?.name || '';
      message.success(`已加入版本「${name}」${data.added} 条`);
      setVersionPickerOpen(false);
      setSelected([]);
    } finally {
      setAddingVersion(false);
    }
  };

  const onOpenModuleManager = useCallback(() => {
    setModuleOpen(true);
    setSelectedModule(null);
    moduleForm.resetFields();
  }, [moduleForm]);

  const onToggleColumn = (key: string) => {
    setVisibleColumns((current) => {
      const next = current.includes(key) ? current.filter((item) => item !== key) : [...current, key];
      if (project) localStorage.setItem(`case_columns:${project.id}`, JSON.stringify(next));
      return next;
    });
  };

  const toggleNav = useCallback((collapsed: boolean) => {
    setNavCollapsed(collapsed);
    localStorage.setItem('case_nav_collapsed', collapsed ? '1' : '0');
  }, []);

  const onModuleCheck = useCallback((ids: number[]) => {
    patchFilters({ module_ids: ids.length ? ids : undefined });
  }, [patchFilters]);

  const onNoModuleToggle = useCallback((checked: boolean) => {
    patchFilters({ no_module: checked || undefined });
  }, [patchFilters]);

  const onNavCollapse = useCallback(() => toggleNav(true), [toggleNav]);

  return {
    data, total, loading, loadError, page, pageSize, setPage, setPageSize,
    filters, setFilters, modules, tags, authors, dimensions, scenarios,
    selected, setSelected, views, viewId, setViewId, navCollapsed, visibleColumns, setVisibleColumns,
    importOpen, setImportOpen, transferOpen, setTransferOpen, aiOpen, setAiOpen,
    moduleOpen, setModuleOpen, selectedModule, setSelectedModule, moduleForm,
    trashOpen, setTrashOpen, trashList, trashLoading,
    dupOpen, setDupOpen, dupLoading, dupData, dupDeleting,
    saveViewOpen, setSaveViewOpen, viewName, setViewName,
    versionPickerOpen, setVersionPickerOpen, versionOptions, versionTarget, setVersionTarget, addingVersion,
    tableShellRef, tableScrollY, availableWidth, ready,
    moduleTree, checkedModuleIds, activeScopeName, selectedFilters, filterCount, advancedCount, scenarioNameById,
    patchFilters, onKeywordCommit, clearFilters, removeFilter, filterDisplayValue,
    reload, refreshViews, onSaveView, onDeleteView,
    openTrash, onRestore, onPermanentDelete, onClearTrash,
    loadDuplicates, onDupOpen, dupRemove, dupKeepNewestAll, identicalGroups, reviewGroups, certainRedundant, similarGroups,
    onDeleteOne, confirmDeleteOne, onBatchDelete, onBatchStatus, onAddToVersion, confirmAddToVersion,
    loadModules, createModule, renameModule, deleteModule, onOpenModuleManager,
    toggleNav, onModuleCheck, onNoModuleToggle, onNavCollapse, onToggleColumn,
    canWrite, projectId: project?.id, navigate, message,
  };
}

export type CaseLibraryModel = ReturnType<typeof useCaseLibrary>;
