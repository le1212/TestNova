/** 接口定义工作台：列表三页签（API / CASE / MOCK）的列与内容装配。 */
import { Button, Popconfirm, Space, Switch, Tag, Tooltip } from 'antd';
import { CopyOutlined, DeleteOutlined, EditOutlined, PlusOutlined, PlusSquareOutlined, SyncOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { AreaError, AreaState, MethodLabel } from './workbenchShared';
import { GROK_EMOTION, ResizableTable } from '../../../shared/ui';
import type { ApiDefinition, CaseLinkInfo, MockRowView, WorkbenchCase } from './definitionTypes';

export function buildContentTabs(deps: {
  definitions: ApiDefinition[];
  visibleDefinitions: ApiDefinition[];
  loading: boolean;
  loadError: string;
  loadDefinitions: () => Promise<void> | void;
  setDetailId: (_id: number) => void;
  spawnCaseFromList: (_record: ApiDefinition) => Promise<void> | void;
  openEditor: (_record: ApiDefinition | null) => void;
  removeDefinition: (_record: ApiDefinition) => Promise<void> | void;
  caseRows: WorkbenchCase[];
  caseLinks: Record<number, CaseLinkInfo>;
  caseLoading: boolean;
  caseError: string;
  loadCaseTab: () => Promise<void> | void;
  onOpenDebugCase: (_record: WorkbenchCase) => void;
  setCaseSyncTarget: (_target: { definition: ApiDefinition; caseRow: WorkbenchCase } | null) => void;
  definitionNameById: Map<number, ApiDefinition>;
  mockRows: MockRowView[];
  mockLoading: boolean;
  mockError: string;
  loadMockTab: () => Promise<void> | void;
  setMockDrawer: (_value: { open: boolean; definitionId?: number }) => void;
  toggleMockRuleRow: (_record: MockRowView) => Promise<void> | void;
  copyMockUrl: (_record: MockRowView) => Promise<void> | void;
  origin: string;
}) {
  const {
    definitions, visibleDefinitions, loading, loadError, loadDefinitions, setDetailId,
    spawnCaseFromList, openEditor, removeDefinition,
    caseRows, caseLinks, caseLoading, caseError, loadCaseTab, onOpenDebugCase, setCaseSyncTarget, definitionNameById,
    mockRows, mockLoading, mockError, loadMockTab, setMockDrawer, toggleMockRuleRow, copyMockUrl, origin,
  } = deps;

  /** 三张列表共用分页：工作台是浏览视图，固定 20 条/页、不提供改页大小。 */
  const listPagination = { pageSize: 20, showSizeChanger: false, size: 'small' as const, showTotal: (total: number) => `共 ${total} 条` };

  const apiColumns = [
    { title: '方法', dataIndex: 'method', width: 80, render: (m: string) => <MethodLabel method={m} /> },
    {
      title: '名称', dataIndex: 'name',
      render: (v: string, record: ApiDefinition) => (
        <a className="api-def-name-link" onClick={() => setDetailId(record.id)}>{v}</a>
      ),
    },
    { title: '路径', dataIndex: 'path', ellipsis: true, render: (v: string) => <code className="api-def-path-code">{v}</code> },
    { title: '目录', dataIndex: 'folder', width: 160, ellipsis: true, render: (v: string) => v || '—' },
    { title: '更新时间', dataIndex: 'updated_at', width: 150, render: (v: string) => String(v || '').slice(0, 16).replace('T', ' ') },
    {
      title: '操作', key: 'actions', width: 220,
      render: (_: unknown, record: ApiDefinition) => (
        <Space size={4}>
          <Button size="small" type="link" onClick={() => setDetailId(record.id)}>详情</Button>
          <Tooltip title="生成接口用例"><Button size="small" type="text" icon={<PlusSquareOutlined />} onClick={() => void spawnCaseFromList(record)} /></Tooltip>
          <Tooltip title="编辑定义"><Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEditor(record)} /></Tooltip>
          <Popconfirm title={`删除定义「${record.name}」？关联用例保留为未挂接。`} onConfirm={() => void removeDefinition(record)}>
            <Tooltip title="删除"><Button size="small" type="text" danger icon={<DeleteOutlined />} /></Tooltip>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const caseColumns = [
    { title: '方法', dataIndex: 'method', width: 80, render: (m: string) => <MethodLabel method={m} /> },
    {
      title: '名称', dataIndex: 'name',
      render: (v: string, record: WorkbenchCase) => (
        <a className="api-def-name-link" onClick={() => onOpenDebugCase(record)}>{v}</a>
      ),
    },
    {
      title: '挂接定义', key: 'definition', width: 200, ellipsis: true,
      render: (_: unknown, record: WorkbenchCase) => caseLinks[record.id]?.definitionName ?? <span className="muted">—</span>,
    },
    {
      title: '状态', key: 'sync', width: 92,
      render: (_: unknown, record: WorkbenchCase) => (caseLinks[record.id]?.sync_state === 'stale'
        ? <Tag color="orange" style={{ marginRight: 0 }}>待同步</Tag>
        : null),
    },
    { title: '更新时间', dataIndex: 'updated_at', width: 150, render: (v: string) => String(v || '').slice(0, 16).replace('T', ' ') },
    {
      title: '操作', key: 'actions', width: 140,
      render: (_: unknown, record: WorkbenchCase) => {
        const link = caseLinks[record.id];
        const definition = link ? definitionNameById.get(link.definitionId) : undefined;
        return (
          <Space size={4}>
            <Tooltip title="切到调试视图打开该用例">
              <Button size="small" type="link" icon={<ThunderboltOutlined />} onClick={() => onOpenDebugCase(record)}>调试</Button>
            </Tooltip>
            {link?.sync_state === 'stale' && definition && (
              <Button size="small" type="link" icon={<SyncOutlined />} onClick={() => setCaseSyncTarget({ definition, caseRow: record })}>同步</Button>
            )}
          </Space>
        );
      },
    },
  ];

  const mockColumns = [
    { title: '规则名', dataIndex: 'name', ellipsis: true, render: (v: string) => v || '—' },
    { title: '场景名', dataIndex: 'scenarioName', width: 160, ellipsis: true },
    {
      title: '挂接定义', key: 'definition', width: 180, ellipsis: true,
      render: (_: unknown, record: MockRowView) => (record.definition_id
        ? definitionNameById.get(record.definition_id)?.name ?? <span className="muted">已删除</span>
        : <span className="muted">未挂接</span>),
    },
    { title: '优先级', dataIndex: 'priority', width: 72, sorter: (a: MockRowView, b: MockRowView) => a.priority - b.priority },
    { title: '状态码', dataIndex: 'response_status', width: 80, render: (v: number) => <Tag color={v < 400 ? 'success' : 'error'} style={{ marginRight: 0 }}>{v}</Tag> },
    { title: '命中', dataIndex: 'hit_count', width: 64, align: 'center' as const },
    {
      title: '启用', dataIndex: 'enabled', width: 64,
      render: (enabled: number, record: MockRowView) => <Switch size="small" checked={Boolean(enabled)} onChange={() => void toggleMockRuleRow(record)} />,
    },
    {
      title: '', key: 'actions', width: 56,
      render: (_: unknown, record: MockRowView) => (
        <Tooltip title="复制调用地址">
          <Button size="small" type="text" icon={<CopyOutlined />} onClick={() => void copyMockUrl(record)} />
        </Tooltip>
      ),
    },
  ];

  const contentTabs = [
    {
      key: 'api',
      label: `API (${definitions.length})`,
      children: (
        <div className="api-def-scroll">
          {loadError ? (
            <AreaError text={loadError} onRetry={() => void loadDefinitions()} />
          ) : loading ? (
            <AreaState emotion={GROK_EMOTION.thinking} text="正在加载接口定义…" />
          ) : !visibleDefinitions.length ? (
            <AreaState
              emotion={GROK_EMOTION.happy}
              text={definitions.length ? '当前目录/筛选下暂无接口定义' : '暂无接口定义，点击「新建定义」或导入 OpenAPI 开始契约管理'}
            />
          ) : (
            <ResizableTable
              size="small"
              rowKey="id"
              dataSource={visibleDefinitions}
              pagination={listPagination}
              columns={apiColumns}
            />
          )}
        </div>
      ),
    },
    {
      key: 'case',
      label: `CASE (${caseRows.length})`,
      children: (
        <div className="api-def-scroll">
          {caseError ? (
            <AreaError text={caseError} onRetry={() => void loadCaseTab()} />
          ) : caseLoading ? (
            <AreaState emotion={GROK_EMOTION.thinking} text="正在聚合接口用例…" />
          ) : !caseRows.length ? (
            <AreaState emotion={GROK_EMOTION.happy} text="项目里还没有接口用例，可在 API 列表对定义点「生成用例」" />
          ) : (
            <ResizableTable
              size="small"
              rowKey="id"
              dataSource={caseRows}
              pagination={listPagination}
              columns={caseColumns}
            />
          )}
        </div>
      ),
    },
    {
      key: 'mock',
      label: `MOCK (${mockRows.length})`,
      children: (
        <div className="api-def-scroll">
          {mockError ? (
            <AreaError text={mockError} onRetry={() => void loadMockTab()} />
          ) : mockLoading ? (
            <AreaState emotion={GROK_EMOTION.thinking} text="正在加载 Mock 规则…" />
          ) : !mockRows.length ? (
            <AreaState
              emotion={GROK_EMOTION.happy}
              text="暂无 Mock 场景或规则，点右上角创建一套假响应"
              extra={<Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => setMockDrawer({ open: true })}>新建 Mock 场景 / 规则</Button>}
            />
          ) : (
            <>
              <div className="api-def-tab-toolbar">
                <span className="muted">挂接定义的规则排在前，未挂接的排后；调用地址为 {origin}/mock/&lt;token&gt;/任意路径</span>
                <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => setMockDrawer({ open: true })}>新建 Mock 场景 / 规则</Button>
              </div>
              <ResizableTable
                size="small"
                rowKey="id"
                dataSource={mockRows}
                pagination={listPagination}
                columns={mockColumns}
              />
            </>
          )}
        </div>
      ),
    },
  ];

  return contentTabs;
}
