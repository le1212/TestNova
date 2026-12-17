/**
 * 接口测试工作台（对齐 Postman）：
 * - 主视图切换（Segmented，按项目记忆）：调试视图 | 接口定义视图（DefinitionWorkbench）
 * - 调试视图左侧栏三分区：集合（文件夹树，支持拖拽移动/重命名/删除）、环境、历史
 * - 调试工作区自上而下：请求标签栏（右侧环境选择 + 变量面板）→ 面包屑（集合 › 文件夹 › 请求 + 保存）→
 *   请求行（方法 + 地址 + 发送/仅发送）→ 页签（文档 | 参数 | 请求头 | 请求体 | 断言）
 * - 响应区：状态灯/耗时/大小、Pretty·Raw、行号 + JSON 语法高亮、断言 n/n、复制/下载/重发
 * - 快捷键：Ctrl+Enter 发送、Ctrl+S 保存；参数与请求头支持批量编辑（key:value 每行一条）
 */
import { Button, Dropdown, Input, Segmented, Select, Space, Tabs, Tooltip } from 'antd';
import { AlignLeftOutlined, BarsOutlined, CaretRightOutlined, CheckCircleOutlined, ClockCircleOutlined, DatabaseOutlined, EyeOutlined, FolderOpenOutlined, PlusOutlined, SaveOutlined, SearchOutlined, SettingOutlined, UploadOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION, PageFrame } from '../../../shared/ui';
import { METHOD_COLOR } from '../../../entities/api-test';
import { DefinitionWorkbench } from '../../../features/api-test-definition';
import { useApiTestPage } from '../model/useApiTestPage';
import { METHOD_OPTIONS, statusColor, SIDE_DEFAULT, TruncatedText } from '../model/apiTestShared';
import { ApiTestCollectionTree } from './ApiTestCollectionTree';
import { ApiTestDialogs } from './ApiTestDialogs';
import { ApiTestResponsePane } from './ApiTestResponsePane';
import { buildRequestTabs } from './ApiTestRequestTabs';
export default function ApiTest() {
  const view = useApiTestPage();
  const { cases, keyword, setKeyword, collectionsOpen, setCollectionsOpen, envsOpen, setEnvsOpen, historyOpen, setHistoryOpen, dragOverPath, setDragOverPath, historyList, historyError, environmentsError, setAiOpen, setImportOpen, mainView, setEnvManagerOpen, tabs, setActiveKey, environments, environment, reqTab, setReqTab, saving, setSaveModal, sideWidth, resizing, rowMode, definitionIdParam, onEditTabs, switchMainView, setEnvironment, toggleRowMode, applySideWidth, beginResize, moveResize, endResize, nudgeSideWidth, editActive, loadHistory, loadEnvironments, onDropToFolder, openDebugCase, addTab, editUrl, project, message, tab, sendTab, saveActive, saveAutomationAsset, openHistory, openVars } = view;
  const requestTabs = buildRequestTabs(view);
  return (
    <PageFrame
      className="api-shell"
      title="接口测试"
      subtitle="Ctrl+Enter 发送 / Ctrl+S 保存"
      actions={(
        <Space size={8}>
          <Tooltip title="AI 助手：基于当前页面问答与检索">
            <Button type="primary" ghost icon={<GrokBall emotion={GROK_EMOTION.curious} size={18} lite />} aria-label="AI 助手" onClick={() => setAiOpen(true)} />
          </Tooltip>
          {mainView === 'debug' && <Button type="primary" icon={<PlusOutlined />} onClick={addTab}>新建接口</Button>}
        </Space>
      )}
    >
      <div className="api-main-view-bar">
        <Segmented
          value={mainView}
          onChange={(value) => switchMainView(value as 'debug' | 'definition')}
          options={[
            { label: '调试', value: 'debug' },
            { label: '接口定义', value: 'definition' },
          ]}
        />
      </div>
      {mainView === 'definition' ? (
        <DefinitionWorkbench
          projectId={project?.id}
          onOpenDebugCase={openDebugCase}
          initialDefinitionId={definitionIdParam}
        />
      ) : (
      <div
        className={`api-work ${resizing ? 'is-resizing' : ''}`}
        style={{ '--api-side-w': `${sideWidth}px` } as React.CSSProperties}
      >
        {/* 侧栏：集合 / 环境 / 历史 */}
        <aside className="api-side">
          <div className="api-side-head">
            <Input
              size="small"
              allowClear
              placeholder="搜索请求、文件夹"
              prefix={<SearchOutlined style={{ color: '#a7b1c2' }} />}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
            <div className="api-side-tools">
              <Tooltip title={rowMode === 'wrap' ? '切换为单行显示' : '切换为两行显示（长名称完整展示）'}>
                <Button size="small" icon={rowMode === 'wrap' ? <BarsOutlined /> : <AlignLeftOutlined />} onClick={toggleRowMode} />
              </Tooltip>
              <Tooltip title="新建请求">
                <Button size="small" icon={<PlusOutlined />} onClick={addTab} />
              </Tooltip>
              <Tooltip title="导入 Postman 集合 / 环境 JSON">
                <Button size="small" icon={<UploadOutlined />} onClick={() => setImportOpen(true)} />
              </Tooltip>
            </div>
          </div>
          <div className="api-side-scroll">
            <section className="api-side-section">
              <button className="api-section-head" onClick={() => setCollectionsOpen((v) => !v)}>
                <CaretRightOutlined className={`api-caret ${collectionsOpen ? 'open' : ''}`} />
                <span className="api-section-title">集合</span>
                <span className="api-section-count">{cases.length}</span>
              </button>
              {collectionsOpen && (
                <div
                  className={`api-tree ${rowMode === 'wrap' ? 'is-wrap' : ''} ${dragOverPath === '' ? 'drag-over' : ''}`}
                  onDragOver={(e) => { e.preventDefault(); setDragOverPath(''); }}
                  onDragLeave={() => setDragOverPath((path) => (path === '' ? null : path))}
                  onDrop={(e) => onDropToFolder(e, '')}
                >
                  <ApiTestCollectionTree view={view} />
                </div>
              )}
            </section>

            <section className="api-side-section">
              <button className="api-section-head" onClick={() => setEnvsOpen((v) => !v)}>
                <CaretRightOutlined className={`api-caret ${envsOpen ? 'open' : ''}`} />
                <span className="api-section-title">环境</span>
                <span className="api-section-count">{environments.length}</span>
              </button>
              {envsOpen && (
                <div className="api-env-list">
                  {environmentsError ? (
                    <div className="api-side-note" style={{ padding: '4px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span>{environmentsError}</span>
                      <Button size="small" type="link" onClick={() => void loadEnvironments()}>重试</Button>
                    </div>
                  ) : (
                    !environments.length && <div className="api-side-note" style={{ padding: '4px 10px' }}>暂无环境，点击下方「管理环境」创建</div>
                  )}
                  {environments.map((e) => (
                    <div
                      key={e.id}
                      className={`api-env-item ${environment === e.name ? 'active' : ''}`}
                      onClick={() => setEnvironment(e.name)}
                    >
                      <div className="api-env-top">
                        <span className="api-env-dot" />
                        <TruncatedText className="api-env-name text-ellipsis" text={e.name} hint={e.base_url || '未配置基础地址'} />
                        <span className="api-env-actions">
                          <Tooltip title="使用该环境">
                            <CheckCircleOutlined onClick={(ev) => { ev.stopPropagation(); setEnvironment(e.name); }} />
                          </Tooltip>
                          <Tooltip title="查看变量">
                            <EyeOutlined onClick={(ev) => { ev.stopPropagation(); openVars(e.name); }} />
                          </Tooltip>
                        </span>
                      </div>
                      <TruncatedText className="api-env-url text-ellipsis" text={e.base_url || '未配置基础地址'} />
                    </div>
                  ))}
                  {/* 环境管理收口（一期）：环境创建/编辑不再跳转「自动化资产」，域内直管 */}
                  {project && (
                    <Button block size="small" type="text" icon={<SettingOutlined />} style={{ marginTop: 4 }} onClick={() => setEnvManagerOpen(true)}>
                      管理环境
                    </Button>
                  )}
                </div>
              )}
            </section>

            <section className="api-side-section">
              <button
                className="api-section-head"
                onClick={() => {
                  const next = !historyOpen;
                  setHistoryOpen(next);
                  if (next) void loadHistory();
                }}
              >
                <CaretRightOutlined className={`api-caret ${historyOpen ? 'open' : ''}`} />
                <span className="api-section-title">历史</span>
                <span className="api-section-count">{historyList.length}</span>
              </button>
              {historyOpen && (
                <div className="api-history-list">
                  {historyError ? (
                    <div className="api-side-empty">
                      <ClockCircleOutlined />
                      <div>{historyError}</div>
                      <Button size="small" onClick={() => void loadHistory()}>重试</Button>
                    </div>
                  ) : !historyList.length ? (
                    <div className="api-side-empty">
                      <ClockCircleOutlined />
                      <div>暂无请求历史</div>
                    </div>
                  ) : (
                    historyList.map((h) => (
                      <div key={h.id} className="api-history-item" onClick={() => void openHistory(h)}>
                        <span className="api-status-dot" style={{ background: statusColor(h.status || 0) }} />
                        <span className="api-method" style={{ color: METHOD_COLOR[h.method] }}>{h.method}</span>
                        <TruncatedText className="api-history-name text-ellipsis" text={h.name || h.url} hint={h.name ? h.url : undefined} />
                        <span className="api-history-time">{String(h.created_at || '').slice(5, 16)}</span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </section>
          </div>
        </aside>

        {/* 拖拽分隔条：调整集合栏宽度，双击复位 */}
        <div
          className="api-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整集合栏宽度"
          tabIndex={0}
          title="拖动调整宽度，双击复位"
          onPointerDown={beginResize}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onDoubleClick={() => applySideWidth(SIDE_DEFAULT)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              nudgeSideWidth(-24);
            }
            if (event.key === 'ArrowRight') {
              event.preventDefault();
              nudgeSideWidth(24);
            }
          }}
        />

        {/* 工作区 */}
        <section className="api-main">
          <div className="api-tabbar-row">
            <Tabs
              className="api-tabbar"
              type="editable-card"
              size="small"
              hideAdd={false}
              activeKey={tab.key}
              onChange={setActiveKey}
              onEdit={onEditTabs}
              items={tabs.map((t) => ({
                key: t.key,
                closable: true,
                label: (
                  <span className="api-tab-label">
                    <i className="api-tab-dot" style={{ background: METHOD_COLOR[t.method] }} />
                    <span className="api-tab-name">{t.name || '未命名请求'}</span>
                    {t.dirty && <i className="api-tab-dirty" title="未保存" />}
                  </span>
                ),
              }))}
            />
            <div className="api-tabbar-right">
              <Select
                className="api-env-select"
                value={environment}
                onChange={setEnvironment}
                allowClear
                placeholder="不使用环境"
                popupMatchSelectWidth={false}
                options={environments.map((e) => ({ value: e.name, label: e.name }))}
              />
              <Tooltip title={environment ? '查看当前环境变量' : '先选择运行环境'}>
                <Button
                  size="small"
                  className="api-vars-btn"
                  icon={<DatabaseOutlined />}
                  disabled={!environment}
                  onClick={() => environment && openVars(environment)}
                />
              </Tooltip>
            </div>
          </div>

          <div className="api-crumb-row">
            <div className="api-crumb text-ellipsis">
              <FolderOpenOutlined className="api-crumb-icon" />
              <span className="api-crumb-seg">集合</span>
              {tab.folder.split('/').filter(Boolean).map((segment, index) => (
                <span className="api-crumb-seg" key={`${segment}-${index}`}>
                  <span className="api-crumb-sep">›</span>{segment}
                </span>
              ))}
              <span className="api-crumb-seg">
                <span className="api-crumb-sep">›</span>
                <b className="api-crumb-name">{tab.name || '未命名请求'}</b>
              </span>
            </div>
            <div className="api-crumb-actions">
              <Dropdown.Button
                size="small"
                className="api-save-btn"
                icon={<SaveOutlined />}
                loading={saving}
                onClick={saveActive}
                menu={{
                  items: [
                    { key: 'new', icon: <PlusOutlined />, label: '另存为新请求' },
                    { key: 'asset', icon: <SaveOutlined />, label: '保存为自动化资产' },
                  ],
                  onClick: ({ key }) => {
                    if (key === 'new') {
                      if (!tab.url.trim()) {
                        message.warning('请先填写请求地址');
                        return;
                      }
                      setSaveModal({ open: true, name: tab.name, description: tab.description, folder: tab.folder });
                    } else {
                      void saveAutomationAsset();
                    }
                  },
                }}
              >
                保存
              </Dropdown.Button>
            </div>
          </div>

          <div className="api-req-pane">
            <div className="api-urlbar-row">
              <div className="api-urlbar">
                <Select
                  className="api-method-select"
                  value={tab.method}
                  onChange={(v) => editActive({ method: v })}
                  options={METHOD_OPTIONS}
                  popupMatchSelectWidth={false}
                  showArrow={false}
                />
                <Input
                  className="api-url-input"
                  placeholder="https://api.example.com/v1/users 或 {{base_url}}/path"
                  value={tab.url}
                  spellCheck={false}
                  onChange={(e) => editUrl(e.target.value)}
                  onPressEnter={() => void sendTab(tab)}
                />
              </div>
              <Dropdown.Button
                className="api-send-btn"
                type="primary"
                loading={tab.sending}
                onClick={() => void sendTab(tab)}
                menu={{
                  items: [{ key: 'nosave', label: '发送（不保存到历史）' }],
                  onClick: ({ key }) => {
                    if (key === 'nosave') void sendTab(tab, false);
                  },
                }}
              >
                发送
              </Dropdown.Button>
            </div>
            <Tabs className="api-req-tabs" size="small" activeKey={reqTab} onChange={setReqTab} items={requestTabs} />
          </div>
          <div className="api-resp-pane">
            <ApiTestResponsePane view={view} />
          </div>
        </section>
      </div>
      )}

      <ApiTestDialogs view={view} />
    </PageFrame>
  );
}
