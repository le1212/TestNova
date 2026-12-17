/** 接口定义详情：请求 / 用例 / Mock / 引用 / 历史五页签与返回列表。 */
import { SyncCaseModal } from './SyncCaseModal';
import { DefinitionHistoryTab } from './DefinitionHistoryTab';
import { DefinitionReferencesTab } from './DefinitionReferencesTab';
import type { ApiDefinition, DefinitionCaseRow, MockScenarioLite, MockRuleRow, ReferenceCase, ReferenceScenario, HistoryRow, HeaderRow } from './definitionTypes';
import { AiApiCaseGenerationDrawer } from '../../api-test-generation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { App as AntApp, Button, Switch, Table, Tabs, Tag } from 'antd';
import { ArrowLeftOutlined, EditOutlined, PlusOutlined, PlusSquareOutlined, SyncOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { canWriteApiAssets, listDefinitionCases, listDefinitionHistory, listDefinitionReferences, listMockScenarioRules, listMockScenarios, setMockRuleEnabled, spawnDefinitionCase } from '../../../entities/api-test';
import { useStore } from '../../../entities/session';
import { GROK_EMOTION, ResizableTable } from '../../../shared/ui';
import { AreaError, AreaState, MethodLabel, prettyJson } from './workbenchShared';
import { errorText } from '../../../shared/lib/errorText';

export interface DefinitionDetailProps {
  definition: ApiDefinition;
  projectId: number;
  /** 定义域数据变化（生成用例/同步/删除）后刷新父级列表与聚合。 */
  onDataChanged: () => Promise<void> | void;
  onEdit: (definition: ApiDefinition) => void;
  onOpenMockDrawer: (definitionId: number) => void;
  /** MockRuleDrawer 关闭后递增，驱动 Mock 页签重拉规则。 */
  mockRefreshKey: number;
  onBack: () => void;
}

export function DefinitionDetail({ definition, projectId, onDataChanged, onEdit, onOpenMockDrawer, mockRefreshKey, onBack }: DefinitionDetailProps) {
  // AI 生成用例抽屉（对标 MeterSphere 接口定义 AI 生成）：导入后刷新 cases 同步态
  const [aiGenOpen, setAiGenOpen] = useState(false);
  const { message } = AntApp.useApp();
  const navigate = useNavigate();
  const [tab, setTab] = useState('request');

  // 用例页签
  const [cases, setCases] = useState<DefinitionCaseRow[]>([]);
  const [casesLoading, setCasesLoading] = useState(false);
  const [casesError, setCasesError] = useState('');
  const [syncTarget, setSyncTarget] = useState<DefinitionCaseRow | null>(null);

  // Mock 页签：逐场景拉取挂接本定义的规则
  const [mockGroups, setMockGroups] = useState<{ scenario: MockScenarioLite; rules: MockRuleRow[] }[]>([]);
  const [mockLoading, setMockLoading] = useState(false);
  const [mockError, setMockError] = useState('');

  // 引用页签
  const [references, setReferences] = useState<{ cases: ReferenceCase[]; scenarios: ReferenceScenario[] } | null>(null);
  const [refLoading, setRefLoading] = useState(false);
  const [refError, setRefError] = useState('');

  // 历史页签
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');

  const definitionHeaders = useMemo<HeaderRow[]>(() => {
    try {
      const parsed = JSON.parse(definition.headers || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [definition.headers]);

  const loadCases = useCallback(async () => {
    setCasesLoading(true);
    setCasesError('');
    try {
      const { data } = await listDefinitionCases(definition.id);
      setCases(data.cases || []);
    } catch {
      setCasesError('用例加载失败');
    } finally {
      setCasesLoading(false);
    }
  }, [definition.id]);

  const loadMockGroups = useCallback(async () => {
    setMockLoading(true);
    setMockError('');
    try {
      const { data } = await listMockScenarios(projectId);
      const scenarios = (data.scenarios || []) as MockScenarioLite[];
      const groups = await Promise.all(scenarios.map(async (scenario) => {
        try {
          const res = await listMockScenarioRules(scenario.id, definition.id);
          return { scenario, rules: (res.data.rules || []) as MockRuleRow[] };
        } catch {
          return { scenario, rules: [] as MockRuleRow[] };
        }
      }));
      setMockGroups(groups.filter((group) => group.rules.length));
    } catch (error: any) {
      setMockError(errorText(error, 'Mock 规则加载失败'));
    } finally {
      setMockLoading(false);
    }
  }, [projectId, definition.id]);

  const loadReferences = useCallback(async () => {
    setRefLoading(true);
    setRefError('');
    try {
      const { data } = await listDefinitionReferences(definition.id);
      setReferences({ cases: data.cases || [], scenarios: data.scenarios || [] });
    } catch {
      setRefError('引用数据加载失败');
    } finally {
      setRefLoading(false);
    }
  }, [definition.id]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const { data } = await listDefinitionHistory(definition.id);
      setHistory(data.history || []);
    } catch {
      setHistoryError('历史加载失败');
    } finally {
      setHistoryLoading(false);
    }
  }, [definition.id]);

  useEffect(() => {
    if (tab === 'cases') void loadCases();
    if (tab === 'mock') void loadMockGroups();
    if (tab === 'references') void loadReferences();
    if (tab === 'history') void loadHistory();
  }, [tab, loadCases, loadMockGroups, loadReferences, loadHistory, mockRefreshKey]);

  // 写权限口径与后端 case.write 对齐：内置只读角色在写动作入口本地拦截并提示，
  // 含自定义角色时放行交给后端强制校验（按钮仍展示，权限码才是权威来源）
  const canWriteDefinitions = useStore((state) => canWriteApiAssets(state.user, state.project));
  const spawnCase = async () => {
    if (!canWriteDefinitions) {
      message.warning('当前项目角色为只读，无接口定义维护权限');
      return;
    }
    try {
      const { data } = await spawnDefinitionCase(definition.id);
      message.success(`已生成用例「${data.case.name}」`);
      void loadCases();
      await onDataChanged();
    } catch (error: any) {
      message.error(errorText(error, '生成用例失败'));
    }
  };

  const toggleMockRule = async (rule: MockRuleRow) => {
    try {
      await setMockRuleEnabled(rule.id, !rule.enabled);
      message.success(rule.enabled ? '规则已停用' : '规则已启用');
      setMockGroups((prev) => prev.map((group) => (
        group.rules.some((row) => row.id === rule.id)
          ? { ...group, rules: group.rules.map((row) => (row.id === rule.id ? { ...row, enabled: !rule.enabled ? 1 : 0 } : row)) }
          : group
      )));
    } catch (error: any) {
      message.error(errorText(error, '操作失败'));
    }
  };

  const detailTabs: { key: string; label: React.ReactNode; children: React.ReactNode }[] = [
    {
      key: 'request',
      label: '请求',
      children: (
        <div className="api-def-scroll api-def-request">
          <div className="api-def-request-line">
            <MethodLabel method={definition.method} />
            <code className="api-def-request-path">{definition.path}</code>
            {definition.description && <span className="api-def-request-desc">{definition.description}</span>}
          </div>
          <div className="api-def-request-actions">
            <Button type="primary" size="small" icon={<PlusSquareOutlined />} onClick={() => void spawnCase()}>生成用例</Button>
            <Button size="small" icon={<ThunderboltOutlined />} onClick={() => setAiGenOpen(true)}>AI 生成用例</Button>
            <Button size="small" icon={<EditOutlined />} onClick={() => onEdit(definition)}>编辑定义</Button>
          </div>
          <section className="api-def-block">
            <div className="api-def-block-title">请求头（{definitionHeaders.length}）</div>
            {definitionHeaders.length ? (
              <table className="api-def-kv-table">
                <thead><tr><th>名称</th><th>值</th></tr></thead>
                <tbody>
                  {definitionHeaders.map((header, index) => (
                    <tr key={index}>
                      <td>{header.key}</td>
                      <td>{header.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="api-def-block-empty">未配置请求头</div>
            )}
          </section>
          <section className="api-def-block">
            <div className="api-def-block-title">请求体样例（{definition.body_type}）</div>
            <pre className="api-def-code">{definition.body || '（空）'}</pre>
          </section>
          <section className="api-def-block">
            <div className="api-def-block-title">响应契约样例</div>
            <pre className="api-def-code">{prettyJson(definition.response_definition)}</pre>
          </section>
        </div>
      ),
    },
    {
      key: 'cases',
      label: `用例${cases.length ? ` (${cases.length})` : ''}`,
      children: (
        <div className="api-def-scroll">
          {casesError ? (
            <AreaError text={casesError} onRetry={() => void loadCases()} />
          ) : casesLoading ? (
            <AreaState emotion={GROK_EMOTION.thinking} text="正在加载用例…" />
          ) : !cases.length ? (
            <AreaState
              emotion={GROK_EMOTION.happy}
              text="该定义还没有派生用例：点「生成用例」手动创建，或用「AI 生成用例」基于契约自动生成"
            />
          ) : (
            <ResizableTable
              size="small"
              rowKey="id"
              dataSource={cases}
              pagination={{ pageSize: 20, showSizeChanger: false, size: 'small', showTotal: (total) => `共 ${total} 条` }}
              columns={[
                { title: '方法', dataIndex: 'method', width: 80, render: (m: string) => <MethodLabel method={m} /> },
                { title: '名称', dataIndex: 'name', ellipsis: true },
                { title: '地址', dataIndex: 'url', ellipsis: true },
                {
                  title: '状态', dataIndex: 'sync_state', width: 92,
                  render: (state: string) => (state === 'stale'
                    ? <Tag color="orange" style={{ marginRight: 0 }}>待同步</Tag>
                    : state === 'synced' ? <Tag bordered={false} style={{ marginRight: 0 }}>已同步</Tag>
                      : <span className="muted">—</span>),
                },
                { title: '更新时间', dataIndex: 'updated_at', width: 150, render: (v: string) => String(v || '').slice(0, 16).replace('T', ' ') },
                {
                  title: '操作', key: 'actions', width: 88,
                  render: (_: unknown, record: DefinitionCaseRow) => (record.sync_state === 'stale' ? (
                    <Button size="small" type="link" icon={<SyncOutlined />} onClick={() => setSyncTarget(record)}>同步</Button>
                  ) : null),
                },
              ]}
            />
          )}
        </div>
      ),
    },
    {
      key: 'mock',
      label: `Mock${mockGroups.reduce((n, g) => n + g.rules.length, 0) ? ` (${mockGroups.reduce((n, g) => n + g.rules.length, 0)})` : ''}`,
      children: (
        <div className="api-def-scroll">
          {mockError ? (
            <AreaError text={mockError} onRetry={() => void loadMockGroups()} />
          ) : mockLoading ? (
            <AreaState emotion={GROK_EMOTION.thinking} text="正在加载 Mock 规则…" />
          ) : !mockGroups.length ? (
            <AreaState
              emotion={GROK_EMOTION.happy}
              text="还没有挂接到该定义的 Mock 规则，点下方按钮新建"
              extra={<Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => onOpenMockDrawer(definition.id)}>新建 Mock 场景 / 规则</Button>}
            />
          ) : (
            <>
              <div className="api-def-tab-toolbar">
                <span className="muted">挂接到该定义的响应规则（命中优先级最高且条件全满足的一条）</span>
                <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => onOpenMockDrawer(definition.id)}>新建 Mock 场景 / 规则</Button>
              </div>
              {mockGroups.map((group) => (
                <section className="api-def-block" key={group.scenario.id}>
                  <div className="api-def-block-title">
                    场景「{group.scenario.name}」 · {location.origin}/mock/{group.scenario.token}/
                  </div>
                  <Table
                    rowKey="id"
                    size="small"
                    dataSource={group.rules}
                    pagination={false}
                    columns={[
                      { title: '优先级', dataIndex: 'priority', width: 72 },
                      { title: '规则名', dataIndex: 'name', ellipsis: true, render: (v: string) => v || '—' },
                      { title: '状态码', dataIndex: 'response_status', width: 80, render: (v: number) => <Tag color={v < 400 ? 'success' : 'error'} style={{ marginRight: 0 }}>{v}</Tag> },
                      { title: '命中', dataIndex: 'hit_count', width: 64, align: 'center' as const },
                      {
                        title: '启用', dataIndex: 'enabled', width: 64,
                        render: (enabled: number, record: MockRuleRow) => <Switch size="small" checked={Boolean(enabled)} onChange={() => void toggleMockRule(record)} />,
                      },
                    ]}
                  />
                </section>
              ))}
            </>
          )}
        </div>
      ),
    },
    {
      key: 'references',
      label: '引用',
      children: (
        <DefinitionReferencesTab
          references={references}
          loading={refLoading}
          error={refError}
          onReload={() => void loadReferences()}
          onOpenAutomation={() => navigate('/automation')}
        />
      ),
    },
    {
      key: 'history',
      label: '历史',
      children: (
        <DefinitionHistoryTab
          rows={history}
          loading={historyLoading}
          error={historyError}
          onReload={() => void loadHistory()}
        />
      ),
    },
  ];

  return (
    <div className="api-def-detail">
      <div className="api-def-detail-head">
        <Button size="small" type="text" icon={<ArrowLeftOutlined />} onClick={onBack}>返回列表</Button>
        <MethodLabel method={definition.method} />
        <span className="api-def-detail-name">{definition.name}</span>
        <code className="api-def-detail-path">{definition.path}</code>
      </div>
      <Tabs className="api-def-tabs" size="small" activeKey={tab} onChange={setTab} items={detailTabs} />
      <SyncCaseModal
        definition={definition}
        caseRow={syncTarget}
        onClose={() => setSyncTarget(null)}
        onSynced={async () => {
          setSyncTarget(null);
          await loadCases();
          await onDataChanged();
        }}
      />
      {aiGenOpen && (
        <AiApiCaseGenerationDrawer
          open={aiGenOpen}
          projectId={projectId}
          definitionId={definition.id}
          definitionName={definition.name}
          onClose={() => setAiGenOpen(false)}
          onImported={() => { void loadCases(); void onDataChanged(); }}
        />
      )}

    </div>
  );
}

/* ---------- 定义编辑抽屉 ---------- */
