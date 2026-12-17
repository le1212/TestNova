/** 接口测试：集合树、标签页、地址参数同步与基础数据加载。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { App as AntApp } from 'antd';
import type { TabsProps } from 'antd';
import { useStore } from '../../../entities/session';
import { buildTree } from './apiTestShared';
import { canWriteApiAssets, collectFolderPaths, createApiFolder, listApiCases, listApiFolders, listApiHistory, renameApiFolder, updateApiCase } from '../../../entities/api-test';
import { listAutomationEnvironments } from '../../../entities/automation';
import { SIDE_MIN, SIDE_STORAGE_KEY, buildUrlFromParams, emptyHeader, emptyParam, loadSideWidth, sideMaxWidth, splitUrlParams, type ApiCase, type AssertionItem, type ParamItem, type WorkTab } from './apiTestShared';
export function useApiTestCollection() {

  // 通知深链：/apitest?definition_id=X&case_task=Y 直达接口定义详情；
  // 带深链参数时强制切到接口定义视图（默认调试视图下详情根本不在渲染树，深链 100% 失效）
  const [searchParams] = useSearchParams();
  const definitionIdParam = Number(searchParams.get('definition_id')) || null;
  useEffect(() => {
    if (definitionIdParam) setMainView('definition');
  }, [definitionIdParam]);
  const { project, user } = useStore();
  const { message, modal } = AntApp.useApp();
  // 写权限口径与后端 case.write 对齐：内置只读角色在保存动作入口本地拦截并提示，
  // 含自定义角色时放行交给后端强制校验（按钮仍展示，权限码才是权威来源）
  const canWriteCases = canWriteApiAssets(user, project);

  // 侧栏
  const [cases, setCases] = useState<ApiCase[]>([]);
  const [keyword, setKeyword] = useState('');
  const [collectionsOpen, setCollectionsOpen] = useState(true);
  const [envsOpen, setEnvsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);
  const [renameState, setRenameState] = useState<{ path: string; value: string } | null>(null);
  const [historyList, setHistoryList] = useState<any[]>([]);
  const [casesError, setCasesError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [foldersError, setFoldersError] = useState('');
  const [environmentsError, setEnvironmentsError] = useState('');
  const [registryFolders, setRegistryFolders] = useState<string[]>([]);
  const [createFolderModal, setCreateFolderModal] = useState({ open: false, parent: '', name: '' });
  const [folderBusy, setFolderBusy] = useState(false);
  const [moveModal, setMoveModal] = useState<{ open: boolean; kind: 'case' | 'folder'; caseId: number | null; from: string; target: string }>({ open: false, kind: 'case', caseId: null, from: '', target: '' });
  const [renameCaseModal, setRenameCaseModal] = useState({ open: false, caseId: null as number | null, name: '' });
  const [aiOpen, setAiOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  // 主视图切换（对标 MeterSphere 模块化入口）：调试 | 接口定义，按项目记忆
  const [mainView, setMainView] = useState<'debug' | 'definition'>(() => {
    const pid = useStore.getState().project?.id;
    return pid && localStorage.getItem(`tcm_api_main_view_${pid}`) === 'definition' ? 'definition' : 'debug';
  });
  const switchMainView = (view: 'debug' | 'definition') => {
    setMainView(view);
    const pid = useStore.getState().project?.id;
    if (pid) localStorage.setItem(`tcm_api_main_view_${pid}`, view);
  };
  const [envManagerOpen, setEnvManagerOpen] = useState(false);

  // 工作区标签页
  const tabSeq = useRef(0);
  const blankTab = (): WorkTab => {
    tabSeq.current += 1;
    return {
      key: `t${tabSeq.current}`, caseId: null, name: '', description: '', folder: '', method: 'GET', url: '',
      params: [emptyParam()], headers: [emptyHeader()], bodyType: 'none', body: '', assertions: [], scripts: '',
      sending: false, dirty: false, response: null, sendError: '', respTab: 'body', historyView: null,
    };
  };
  const [tabs, setTabs] = useState<WorkTab[]>(() => [blankTab()]);
  const [activeKey, setActiveKey] = useState('');
  const activeTab = tabs.find((t: any) => t.key === activeKey) ?? tabs[0];
  const tab = activeTab;

  // 请求行、环境与保存
  const [environments, setEnvironments] = useState<{ id: number; name: string; base_url?: string }[]>([]);
  const [environment, setEnvironmentState] = useState<string | undefined>(() => {
    const pid = useStore.getState().project?.id;
    return pid ? localStorage.getItem(`tcm_api_env_${pid}`) || undefined : undefined;
  });

  /** 切换运行环境并按项目持久化，进入页面时自动恢复上次选择。 */
  const setEnvironment = (name?: string) => {
    setEnvironmentState(name);
    const pid = useStore.getState().project?.id;
    if (!pid) return;
    if (name) localStorage.setItem(`tcm_api_env_${pid}`, name);
    else localStorage.removeItem(`tcm_api_env_${pid}`);
  };
  const [reqTab, setReqTab] = useState('params');
  const [respViewMode, setRespViewMode] = useState<'pretty' | 'raw'>('pretty');
  const [paramBulk, setParamBulk] = useState(false);
  const [headerBulk, setHeaderBulk] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveModal, setSaveModal] = useState({ open: false, name: '', description: '', folder: '' });
  const [varsOpen, setVarsOpen] = useState(false);
  const [varsName, setVarsName] = useState('');
  const [sideWidth, setSideWidth] = useState(loadSideWidth);
  const [resizing, setResizing] = useState(false);
  /** 集合树行高模式：compact = 单行省略（配 tooltip），wrap = 两行折行完整显示。 */
  const [rowMode, setRowMode] = useState<'compact' | 'wrap'>(() => (localStorage.getItem('tcm_api_row_mode') === 'wrap' ? 'wrap' : 'compact'));
  const resizeRef = useRef<{ startX: number; startWidth: number; current?: number } | null>(null);

  const toggleRowMode = () => {
    setRowMode((prev: any) => {
      const next = prev === 'wrap' ? 'compact' : 'wrap';
      localStorage.setItem('tcm_api_row_mode', next);
      return next;
    });
  };

  const clampSideWidth = (value: number) => Math.min(sideMaxWidth(), Math.max(SIDE_MIN, value));

  /** 用户主动改宽：收敛到合法区间并持久化（窗口自适应的收敛不走这里，避免覆盖用户偏好）。 */
  const applySideWidth = (value: number) => {
    const next = clampSideWidth(value);
    setSideWidth(next);
    localStorage.setItem(SIDE_STORAGE_KEY, String(next));
  };

  /** 拖动分隔条调整侧栏宽度；松手后持久化，双击复位。 */
  const beginResize = (event: React.PointerEvent<HTMLDivElement>) => {
    resizeRef.current = { startX: event.clientX, startWidth: sideWidth };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 合成事件或指针已失效时忽略：不捕获也仍能靠 move 事件完成拖拽
    }
    setResizing(true);
  };

  const moveResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeRef.current;
    if (!drag) return;
    const next = clampSideWidth(drag.startWidth + event.clientX - drag.startX);
    // 记下拖拽过程中的实时值：松手那一帧 state 可能还没提交，持久化不能用闭包里的旧值
    drag.current = next;
    setSideWidth(next);
  };

  const endResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeRef.current;
    if (!drag) return;
    resizeRef.current = null;
    setResizing(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 同上：未成功捕获时无需释放
    }
    localStorage.setItem(SIDE_STORAGE_KEY, String(drag.current ?? sideWidth));
  };

  const nudgeSideWidth = (delta: number) => applySideWidth(sideWidth + delta);

  // 窗口变窄时收敛已保存的宽度，避免侧栏把工作区挤没（不写回 localStorage，保住用户偏好）
  useEffect(() => {
    const onResize = () => setSideWidth((prev: any) => clampSideWidth(prev));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const updateTab = useCallback((key: string, patch: Partial<WorkTab> | ((t: WorkTab) => Partial<WorkTab>), dirty = false) => {
    setTabs((prev: any) => prev.map((t: any) => (t.key === key
      ? { ...t, ...(typeof patch === 'function' ? patch(t) : patch), dirty: dirty ? true : t.dirty }
      : t)));
  }, []);
  const editActive = (patch: Partial<WorkTab> | ((t: WorkTab) => Partial<WorkTab>)) => updateTab(activeTab.key, patch, true);

  const loadCases = useCallback(async () => {
    if (!project) return;
    try {
      const { data } = await listApiCases(project.id);
      setCases(data);
      setCasesError('');
    } catch {
      // 后端重启/不可用时给出可重试的提示，避免列表静默变空
      setCasesError('用例加载失败，请确认服务可用后重试');
    }
  }, [project?.id]);

  const loadHistory = useCallback(async () => {
    if (!project) return;
    try {
      const { data } = await listApiHistory(project.id);
      setHistoryList(data);
      setHistoryError('');
    } catch {
      // 失败与「暂无历史」必须可区分：失败给重试入口
      setHistoryError('历史加载失败');
    }
  }, [project?.id]);

  const loadFolders = useCallback(async () => {
    if (!project) return;
    try {
      const { data } = await listApiFolders(project.id);
      setRegistryFolders(data.folders || []);
      setFoldersError('');
    } catch {
      setFoldersError('集合目录加载失败');
    }
  }, [project?.id]);

  const loadEnvironments = useCallback(async () => {
    if (!project) return;
    try {
      const { data } = await listAutomationEnvironments(project.id);
      setEnvironments(data || []);
      setEnvironmentsError('');
    } catch {
      setEnvironmentsError('环境加载失败');
    }
  }, [project?.id]);

  // 记住的环境被删除时清掉选择,避免拿着不存在的环境发请求
  useEffect(() => {
    if (environment && environments.length && !environments.some((e) => e.name === environment)) {
      setEnvironment(undefined);
    }
  }, [environments, environment]);

  useEffect(() => {
    const t = blankTab();
    setTabs([t]);
    setActiveKey(t.key);
    setEnvironment(project ? localStorage.getItem(`tcm_api_env_${project.id}`) || undefined : undefined);
    setKeyword('');
    setCollapsedFolders(new Set());
    void loadCases();
    void loadFolders();
    void loadHistory();
    void loadEnvironments();
  }, [project?.id]);

  /* ---------- 集合树 ---------- */

  const { folders, rootCases } = useMemo(() => {
    const trimmed = keyword.trim();
    const filtered = trimmed
      ? cases.filter((c: any) => c.name.includes(trimmed) || c.url.includes(trimmed) || c.folder.includes(trimmed))
      : cases;
    return buildTree(filtered, registryFolders);
  }, [cases, registryFolders, keyword]);

  const folderOptions = useMemo(
    () => [...new Set([...collectFolderPaths(folders), ...(activeTab.folder ? [activeTab.folder] : [])])].map((value) => ({ value })),
    [folders, activeTab.folder]
  );

  const folderCollapsed = (path: string) => !keyword.trim() && collapsedFolders.has(path);

  const toggleFolder = (path: string) => {
    setCollapsedFolders((prev: any) => {
      const next = new Set<string>(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const moveCaseTo = async (caseId: number, folder: string) => {
    const row = cases.find((c: any) => c.id === caseId);
    if (!row || row.folder === folder) return;
    await updateApiCase(caseId, {
      name: row.name,
      method: row.method,
      url: row.url,
      folder,
      headers: row.headers,
      body: row.body,
      body_type: row.body_type,
      assertions: row.assertions,
      description: row.description,
    });
    setCases((prev: any) => prev.map((c: any) => (c.id === caseId ? { ...c, folder } : c)));
    if (activeTab.caseId === caseId) editActive({ folder });
    message.success(folder ? `已移动到「${folder}」` : '已移回集合根目录');
  };

  /** 在指定文件夹下新建请求:开一个预置了文件夹的新标签页。 */
  const openRequestIn = (folder: string) => {
    const t = blankTab();
    t.folder = folder;
    setTabs((prev: any) => [...prev, t]);
    setActiveKey(t.key);
    setReqTab('docs');
  };

  const createFolderAt = async () => {
    if (folderBusy) return;
    const name = createFolderModal.name.trim();
    if (!name) {
      message.warning('请输入文件夹名称');
      return;
    }
    const folder = createFolderModal.parent ? `${createFolderModal.parent}/${name}` : name;
    setFolderBusy(true);
    try {
      await createApiFolder(project?.id as number, folder);
      setCreateFolderModal((s) => ({ ...s, open: false, name: '' }));
      message.success('文件夹已创建');
      await Promise.all([loadFolders(), loadCases()]);
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setFolderBusy(false);
    }
  };

  const reparentFolder = async (from: string, targetParent: string) => {
    const name = from.split('/').pop() || from;
    const to = targetParent ? `${targetParent}/${name}` : name;
    if (from === to || to.startsWith(`${from}/`)) {
      message.warning('不能移动到自身或其子文件夹');
      return;
    }
    try {
      await renameApiFolder(project?.id as number, from, to);
      message.success(to ? `文件夹已移动到「${to}」` : '文件夹已移回集合根目录');
      await Promise.all([loadFolders(), loadCases()]);
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    }
  };

  const persistRenameCase = async () => {
    const row = cases.find((c: any) => c.id === renameCaseModal.caseId);
    const name = renameCaseModal.name.trim();
    if (!row || !name) {
      setRenameCaseModal((s) => ({ ...s, open: false }));
      return;
    }
    try {
      await updateApiCase(row.id, { name, method: row.method, url: row.url, folder: row.folder, headers: row.headers, body: row.body, body_type: row.body_type, assertions: row.assertions, scripts: row.scripts, description: row.description });
      if (tab.caseId === row.id) editActive({ name });
      setRenameCaseModal((s) => ({ ...s, open: false }));
      message.success('已重命名');
      void loadCases();
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    }
  };

  const onDropToFolder = (event: React.DragEvent, folder: string) => {
    event.preventDefault();
    event.stopPropagation();
    setDragOverPath(null);
    const draggedFolder = event.dataTransfer.getData('text/api-folder');
    if (draggedFolder) {
      if (draggedFolder !== folder) void reparentFolder(draggedFolder, folder);
      return;
    }
    const caseId = Number(event.dataTransfer.getData('text/api-case'));
    if (caseId) void moveCaseTo(caseId, folder);
  };

  const commitFolderRename = async () => {
    if (!renameState) return;
    const segments = renameState.path.split('/');
    const nextName = renameState.value.trim();
    if (!nextName || nextName === segments[segments.length - 1]) {
      setRenameState(null);
      return;
    }
    segments[segments.length - 1] = nextName;
    await renameApiFolder(project?.id as number, renameState.path, segments.join('/'));
    setRenameState(null);
    message.success('文件夹已重命名');
    void loadCases();
  };

  const removeFolder = async (path: string) => {
    await renameApiFolder(project?.id as number, path, '');
    message.success('文件夹已删除，其中的请求已移回集合根目录');
    void loadCases();
  };

  /* ---------- 标签页管理 ---------- */

  const openCase = (c: ApiCase) => {
    const existing = tabs.find((t: any) => t.caseId === c.id);
    if (existing) {
      setActiveKey(existing.key);
      return;
    }
    const t = blankTab();
    Object.assign(t, {
      caseId: c.id,
      name: c.name,
      description: c.description || '',
      folder: c.folder || '',
      method: c.method,
      url: c.url,
      params: splitUrlParams(c.url).params,
      headers: c.headers?.length ? c.headers.map((h) => ({ key: h.key, value: h.value, enabled: h.enabled !== false })) : [emptyHeader()],
      bodyType: c.body_type || 'none',
      body: c.body || '',
      assertions: Array.isArray(c.assertions) ? c.assertions : [],
      scripts: c.scripts || '',
    });
    setTabs((prev: any) => [...prev, t]);
    setActiveKey(t.key);
  };

  /** 接口定义工作台 CASE 列表点「调试」：切回调试视图并打开该用例（复用 openCase 打开逻辑）。 */
  const openDebugCase = (c: {
    id: number; name: string; method: string; url: string; folder: string;
    headers?: { key: string; value?: string; enabled?: boolean }[]; body?: string; body_type?: string;
    assertions?: unknown[]; scripts?: string; description?: string;
  }) => {
    switchMainView('debug');
    openCase({
      id: c.id,
      project_id: 0,
      name: c.name,
      method: c.method,
      url: c.url,
      folder: c.folder || '',
      headers: (c.headers || []).map((h) => ({ key: h.key, value: String(h.value ?? ''), enabled: h.enabled !== false })),
      body: c.body || '',
      body_type: c.body_type || 'none',
      assertions: (Array.isArray(c.assertions) ? c.assertions : []) as AssertionItem[],
      scripts: c.scripts || '',
      description: c.description || '',
    });
  };

  const removeTab = (key: string) => {
    const idx = tabs.findIndex((t: any) => t.key === key);
    if (idx < 0) return;
    const rest = tabs.filter((t: any) => t.key !== key);
    const finalTabs = rest.length ? rest : [blankTab()];
    setTabs(finalTabs);
    if (key === activeTab.key) setActiveKey(finalTabs[Math.min(idx, finalTabs.length - 1)].key);
  };

  const addTab = () => {
    const t = blankTab();
    setTabs((prev: any) => [...prev, t]);
    setActiveKey(t.key);
  };

  const onEditTabs: TabsProps['onEdit'] = (targetKey, action) => {
    if (action === 'add') addTab();
    else removeTab(String(targetKey));
  };

  /* ---------- 地址 ↔ 参数同步 ---------- */

  const editUrl = (url: string) => editActive({ url, params: splitUrlParams(url).params });

  const editParams = (rows: ParamItem[]) => editActive((t: any) => {
    const filled = rows.length ? rows : [emptyParam()];
    const params = filled[filled.length - 1].key.trim() ? [...filled, emptyParam()] : filled;
    return { params, url: buildUrlFromParams(splitUrlParams(t.url).base, params) };
  });


  return {
    cases, setCases, keyword, setKeyword, collectionsOpen, setCollectionsOpen, envsOpen, setEnvsOpen, historyOpen, setHistoryOpen, collapsedFolders, setCollapsedFolders, dragOverPath, setDragOverPath, renameState, setRenameState, historyList, setHistoryList, casesError, setCasesError, historyError, setHistoryError, foldersError, setFoldersError, environmentsError, setEnvironmentsError, registryFolders, setRegistryFolders, createFolderModal, setCreateFolderModal, folderBusy, setFolderBusy, moveModal, setMoveModal, renameCaseModal, setRenameCaseModal, aiOpen, setAiOpen, importOpen, setImportOpen, mainView, setMainView, envManagerOpen, setEnvManagerOpen, tabs, setTabs, activeKey, setActiveKey, environments, setEnvironments, environment, setEnvironmentState, reqTab, setReqTab, respViewMode, setRespViewMode, paramBulk, setParamBulk, headerBulk, setHeaderBulk, saving, setSaving, saveModal, setSaveModal, varsOpen, setVarsOpen, varsName, setVarsName, sideWidth, setSideWidth, resizing, setResizing, rowMode, setRowMode, searchParams, definitionIdParam, canWriteCases, switchMainView, tabSeq, blankTab, activeTab, setEnvironment, resizeRef, toggleRowMode, clampSideWidth, applySideWidth, beginResize, moveResize, endResize, nudgeSideWidth, updateTab, editActive, loadCases, loadHistory, loadFolders, loadEnvironments, folderOptions, folderCollapsed, toggleFolder, moveCaseTo, openRequestIn, createFolderAt, reparentFolder, persistRenameCase, onDropToFolder, commitFolderRename, removeFolder, openCase, openDebugCase, removeTab, addTab, editUrl, editParams,
    project, message, tab, modal, folders, rootCases, onEditTabs,
  };
}
