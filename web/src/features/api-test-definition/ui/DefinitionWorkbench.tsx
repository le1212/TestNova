/**
 * 接口定义工作台（对标 MeterSphere「接口定义」模块化视图）：
 * - 左侧模块树：folder 路径聚合 + 注册表空目录，单选过滤（再点取消），节点带定义计数徽标
 * - 右侧三个内容页签：API 列表 / CASE 列表（跨定义聚合）/ MOCK 规则（挂接定义优先平铺）
 * - 点 API 行进入定义详情：请求 / 用例 / Mock / 引用 / 历史 五个子页签（同区域切换，带返回列表）
 * - 定义编辑抽屉、OpenAPI 两步导入、Mock 规则抽屉在本域内收口
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp, Button, Input, Space, Tabs, Tag, Tooltip } from 'antd';
import { ImportOutlined, MenuUnfoldOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { buildFolderTree, collectFolderPaths, deleteDefinition, listApiCases, listDefinitionCases, listDefinitions, listMockScenarioRules, listMockScenarios, setMockRuleEnabled, spawnDefinitionCase } from '../../../entities/api-test';
import { copyText } from '../../../shared/lib/clipboard';
import { GROK_EMOTION } from '../../../shared/ui';
import MockRuleDrawer from './MockRuleDrawer';
import { AreaState, NAV_COLLAPSE_KEY } from './workbenchShared';

import { SyncCaseModal } from './SyncCaseModal';
import { DefinitionDetail } from './DefinitionDetail';
import { DefinitionEditor } from './DefinitionEditor';
import { OpenApiImportModal } from './OpenApiImportModal';
import { buildContentTabs } from './DefinitionContentTabs';
import { DefinitionNav } from './DefinitionNav';
import type { ApiDefinition, WorkbenchCase, Props, CaseLinkInfo, MockRowView, DefinitionCaseRow, MockScenarioLite, MockRuleRow } from './definitionTypes';
import { errorText } from '../../../shared/lib/errorText';
export type { ApiDefinition } from './definitionTypes';

/* ---------- 工作台主组件 ---------- */

export default function DefinitionWorkbench({ projectId, onOpenDebugCase, initialDefinitionId }: Props) {
  const { message } = AntApp.useApp();

  // 定义数据
  const [definitions, setDefinitions] = useState<ApiDefinition[]>([]);
  const [registryFolders, setRegistryFolders] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  // 视图状态
  const [activeTab, setActiveTab] = useState('api');
  const [keyword, setKeyword] = useState('');
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [navCollapsed, setNavCollapsed] = useState(() => localStorage.getItem(NAV_COLLAPSE_KEY) === '1');
  const [detailId, setDetailId] = useState<number | null>(null);

  // CASE 页签（跨定义聚合）
  const [caseRows, setCaseRows] = useState<WorkbenchCase[]>([]);
  const [caseLinks, setCaseLinks] = useState<Record<number, CaseLinkInfo>>({});
  const [caseLoading, setCaseLoading] = useState(false);
  const [caseError, setCaseError] = useState('');
  const caseLoadedRef = useRef(false);
  const [caseSyncTarget, setCaseSyncTarget] = useState<{ definition: ApiDefinition; caseRow: WorkbenchCase } | null>(null);

  // MOCK 页签（按定义分组平铺）
  const [mockRows, setMockRows] = useState<MockRowView[]>([]);
  const [mockLoading, setMockLoading] = useState(false);
  const [mockError, setMockError] = useState('');
  const mockLoadedRef = useRef(false);
  const [mockRefreshKey, setMockRefreshKey] = useState(0);
  const [mockDrawer, setMockDrawer] = useState<{ open: boolean; definitionId?: number }>({ open: false });

  // 定义编辑抽屉
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingDefinition, setEditingDefinition] = useState<ApiDefinition | null>(null);
  const [editorPresetFolder, setEditorPresetFolder] = useState('');

  // OpenAPI 导入
  const [importOpen, setImportOpen] = useState(false);

  const loadDefinitions = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setLoadError('');
    try {
      const { data } = await listDefinitions(projectId);
      setDefinitions(data.definitions || []);
      setRegistryFolders(data.folders || []);
    } catch {
      setLoadError('接口定义加载失败');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  /** CASE 页签：全局用例 + 各定义的挂接/待同步信息聚合（挂接关系与 sync_state 以定义端点为唯一事实来源）。 */
  const loadCaseTab = useCallback(async () => {
    if (!projectId) return;
    setCaseLoading(true);
    setCaseError('');
    try {
      const [casesRes, defsRes] = await Promise.all([
        listApiCases(projectId),
        listDefinitions(projectId),
      ]);
      const defs = (defsRes.data.definitions || []) as ApiDefinition[];
      const perDefinition = await Promise.all(defs.map(async (definition) => {
        try {
          const res = await listDefinitionCases(definition.id);
          return { definition, rows: (res.data.cases || []) as DefinitionCaseRow[] };
        } catch {
          return { definition, rows: [] as DefinitionCaseRow[] };
        }
      }));
      const links: Record<number, CaseLinkInfo> = {};
      for (const { definition, rows } of perDefinition) {
        for (const row of rows) {
          links[row.id] = {
            definitionId: definition.id,
            definitionName: definition.name,
            sync_state: row.sync_state || 'unknown',
          };
        }
      }
      setCaseRows(casesRes.data || []);
      setCaseLinks(links);
      caseLoadedRef.current = true;
    } catch {
      setCaseError('用例聚合加载失败，请确认服务可用后重试');
    } finally {
      setCaseLoading(false);
    }
  }, [projectId]);

  /** MOCK 页签：全部场景 + 全部规则，按 definition_id 分组平铺（无挂接排后面）。 */
  const loadMockTab = useCallback(async () => {
    if (!projectId) return;
    setMockLoading(true);
    setMockError('');
    try {
      const { data } = await listMockScenarios(projectId);
      const scenarios = (data.scenarios || []) as MockScenarioLite[];
      const perScenario = await Promise.all(scenarios.map(async (scenario) => {
        try {
          const res = await listMockScenarioRules(scenario.id);
          return { scenario, rules: (res.data.rules || []) as MockRuleRow[] };
        } catch {
          return { scenario, rules: [] as MockRuleRow[] };
        }
      }));
      const linked: MockRowView[] = [];
      const unlinked: MockRowView[] = [];
      for (const { scenario, rules } of perScenario) {
        for (const rule of rules) {
          const view: MockRowView = { ...rule, scenarioName: scenario.name, token: scenario.token };
          if (rule.definition_id) linked.push(view);
          else unlinked.push(view);
        }
      }
      setMockRows([...linked, ...unlinked]);
      mockLoadedRef.current = true;
    } catch (error: any) {
      setMockError(errorText(error, 'Mock 规则加载失败'));
    } finally {
      setMockLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setDefinitions([]);
    setRegistryFolders([]);
    setDetailId(null);
    setSelectedFolder(null);
    setKeyword('');
    setCaseRows([]);
    setCaseLinks({});
    setMockRows([]);
    caseLoadedRef.current = false;
    mockLoadedRef.current = false;
    void loadDefinitions();
  }, [loadDefinitions]);

  // 页签懒加载：首次进入某页签才拉对应数据，操作后经 refreshCaseTab/refreshMockTab 同步刷新
  useEffect(() => {
    if (activeTab === 'case' && !caseLoadedRef.current && !caseLoading) void loadCaseTab();
    if (activeTab === 'mock' && !mockLoadedRef.current && !mockLoading) void loadMockTab();
  }, [activeTab, loadCaseTab, loadMockTab, caseLoading, mockLoading]);

  /** 定义域数据变化后的统一刷新：定义列表 + 已加载过的 CASE 聚合。 */
  const handleDataChanged = useCallback(async () => {
    await loadDefinitions();
    if (caseLoadedRef.current) void loadCaseTab();
  }, [loadDefinitions, loadCaseTab]);

  const openEditor = (definition: ApiDefinition | null) => {
    setEditingDefinition(definition);
    setEditorPresetFolder(definition ? '' : (selectedFolder ?? ''));
    setEditorOpen(true);
  };

  const spawnCaseFromList = async (definition: ApiDefinition) => {
    try {
      const { data } = await spawnDefinitionCase(definition.id);
      message.success(`已生成用例「${data.case.name}」`);
      await handleDataChanged();
    } catch (error: any) {
      message.error(errorText(error, '生成用例失败'));
    }
  };

  const removeDefinition = async (definition: ApiDefinition) => {
    try {
      const { data } = await deleteDefinition(definition.id);
      message.success(data.unlinked_cases ? `定义已删除，${data.unlinked_cases} 条用例保留为未挂接` : '定义已删除');
      if (detailId === definition.id) setDetailId(null);
      await handleDataChanged();
    } catch (error: any) {
      message.error(errorText(error, '删除失败'));
    }
  };

  const toggleMockRuleRow = async (rule: MockRowView) => {
    try {
      await setMockRuleEnabled(rule.id, !rule.enabled);
      message.success(rule.enabled ? '规则已停用' : '规则已启用');
      setMockRows((prev) => prev.map((row) => (row.id === rule.id ? { ...row, enabled: !rule.enabled ? 1 : 0 } : row)));
    } catch (error: any) {
      message.error(errorText(error, '操作失败'));
    }
  };

  const copyMockUrl = async (row: MockRowView) => {
    try {
      await copyText(`${location.origin}/mock/${row.token}/`);
      message.success('调用地址已复制');
    } catch {
      message.error('复制失败');
    }
  };

  const toggleNav = (collapsed: boolean) => {
    setNavCollapsed(collapsed);
    localStorage.setItem(NAV_COLLAPSE_KEY, collapsed ? '1' : '0');
  };

  /* ---------- 派生数据 ---------- */

  const tree = useMemo(
    () => buildFolderTree(definitions, registryFolders, (d) => d.folder, (d) => d.name),
    [definitions, registryFolders],
  );

  const folderOptions = useMemo(() => collectFolderPaths(tree.folders), [tree]);

  const visibleDefinitions = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return definitions.filter((d) => {
      if (selectedFolder && d.folder !== selectedFolder && !d.folder.startsWith(`${selectedFolder}/`)) return false;
      if (!kw) return true;
      return d.name.toLowerCase().includes(kw) || d.path.toLowerCase().includes(kw);
    });
  }, [definitions, selectedFolder, keyword]);

  const definitionNameById = useMemo(
    () => new Map(definitions.map((d) => [d.id, d] as const)),
    [definitions],
  );


  const detailDefinition = detailId ? definitionNameById.get(detailId) ?? null : null;
  // 详情已打开但定义刚被删除等场景下，避免渲染空面板
  useEffect(() => {
    if (detailId && !detailDefinition) setDetailId(null);
  }, [detailId, detailDefinition]);

  // 通知深链：initialDefinitionId（如接口用例生成完成）→ 只消费一次自动打开该定义详情。
  // ref 守卫：用户返回列表后的任何数据刷新（definitions 新引用）不得把人拉回详情页。
  const deepLinkConsumedRef = useRef(false);
  useEffect(() => {
    if (!initialDefinitionId || deepLinkConsumedRef.current) return;
    if (definitions.some((item) => item.id === initialDefinitionId)) {
      deepLinkConsumedRef.current = true;
      setDetailId(initialDefinitionId);
      setActiveTab('api');
    }
  }, [initialDefinitionId, definitions]);

  const contentTabs = buildContentTabs({
    definitions, visibleDefinitions, loading, loadError, loadDefinitions, setDetailId,
    spawnCaseFromList, openEditor, removeDefinition,
    caseRows, caseLinks, caseLoading, caseError, loadCaseTab, onOpenDebugCase, setCaseSyncTarget, definitionNameById,
    mockRows, mockLoading, mockError, loadMockTab, setMockDrawer, toggleMockRuleRow, copyMockUrl,
    origin: location.origin,
  });

  if (!projectId) {
    return <AreaState emotion={GROK_EMOTION.curious} text="请先选择项目" />;
  }

  return (
    <div className="api-def">
      <DefinitionNav
        definitions={definitions}
        tree={tree}
        selectedFolder={selectedFolder}
        setSelectedFolder={setSelectedFolder}
        collapsedFolders={collapsedFolders}
        setCollapsedFolders={setCollapsedFolders}
        navCollapsed={navCollapsed}
        toggleNav={toggleNav}
        loadError={loadError}
        loadDefinitions={loadDefinitions}
        loading={loading}
      />

      <section className="api-def-content">
        {detailDefinition ? (
          <DefinitionDetail
            definition={detailDefinition}
            projectId={projectId}
            onDataChanged={handleDataChanged}
            onEdit={openEditor}
            onOpenMockDrawer={(definitionId) => setMockDrawer({ open: true, definitionId })}
            mockRefreshKey={mockRefreshKey}
            onBack={() => setDetailId(null)}
          />
        ) : (
          <>
            <div className="api-def-toolbar">
              <Space size={8}>
                {navCollapsed && (
                  <Tooltip title="展开接口目录">
                    <Button icon={<MenuUnfoldOutlined />} aria-label="展开接口目录" onClick={() => toggleNav(false)} />
                  </Tooltip>
                )}
                <Input
                  className="api-def-search"
                  size="small"
                  allowClear
                  prefix={<SearchOutlined style={{ color: 'var(--ink-muted)' }} />}
                  placeholder="搜索名称、路径"
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                />
                {selectedFolder && (
                  <Tag closable onClose={() => setSelectedFolder(null)} style={{ marginRight: 0 }}>
                    {selectedFolder}
                  </Tag>
                )}
              </Space>
              <Space size={8}>
                <Button type="primary" icon={<PlusOutlined />} onClick={() => openEditor(null)}>新建定义</Button>
                <Button icon={<ImportOutlined />} onClick={() => setImportOpen(true)}>导入 OpenAPI</Button>
              </Space>
            </div>
            <Tabs className="api-def-tabs" size="small" activeKey={activeTab} onChange={setActiveTab} items={contentTabs} />
          </>
        )}
      </section>

      <DefinitionEditor
        open={editorOpen}
        editing={editingDefinition}
        folderOptions={folderOptions}
        presetFolder={editorPresetFolder}
        onClose={() => setEditorOpen(false)}
        onSaved={handleDataChanged}
      />

      <OpenApiImportModal
        open={importOpen}
        projectId={projectId}
        onClose={() => setImportOpen(false)}
        onImported={handleDataChanged}
      />

      <MockRuleDrawer
        open={mockDrawer.open}
        projectId={projectId}
        definitionId={mockDrawer.definitionId}
        onClose={() => {
          setMockDrawer({ open: false });
          // 抽屉内可能新增/修改了规则：关闭后刷新 Mock 相关页签
          setMockRefreshKey((key) => key + 1);
          if (mockLoadedRef.current) void loadMockTab();
        }}
      />

      {/* 全局 CASE 列表的同步确认（复用详情页同一套 diff 表） */}
      <SyncCaseModal
        definition={caseSyncTarget?.definition ?? null}
        caseRow={caseSyncTarget?.caseRow ?? null}
        onClose={() => setCaseSyncTarget(null)}
        onSynced={async () => {
          setCaseSyncTarget(null);
          await loadCaseTab();
        }}
      />
    </div>
  );
}
