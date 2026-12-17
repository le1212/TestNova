/** 变更回归：三个页签内容（推送历史/批次/仓库与规则）。 */
import { Alert, App as AntApp, Button, DatePicker, Empty, Form, Input, InputNumber, Popconfirm, Progress, Select, Space, Switch, Tag, Tooltip } from 'antd';
import { BranchesOutlined, DeleteOutlined, EditOutlined, ExperimentOutlined, PlayCircleOutlined, PlusOutlined, SearchOutlined, SyncOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { formatDate } from '../../../shared/lib/date';
import { RULE_TYPE_META, SYNC_STATUS } from '../../../entities/gitlab';
import { WorkspaceSection, ResizableTable } from '../../../shared/ui';

import type { RegressionView } from '../model/regressionView';
import { formatDateTime } from '../model/regressionShared';


export function buildRegressionPanes(view: RegressionView) {
  const {
    repos,
    connections,
    rules,
    syncRuns,
    batches,
    configLoading,
    pushes,
    pushTotal,
    pushPage,
    setPushPage,
    pushPageSize,
    setPushPageSize,
    pushLoading,
    draftFilters,
    setDraftFilters,
    selectedPushIds,
    setSelectedPushIds,
    bulkAnalyzing,
    expandedPushKeys,
    mappings,
    syncForm,
    projectForm,
    moduleNameById,
    openMappingModal,
    removeMapping,
    message,
    navigate,
    isAdmin,
    canWrite,
    applyFilters,
    resetFilters,
    openDetail,
    bulkAnalyze,
    openCrossBatch,
    openCoreBatch,
    openBatchDetail,
    startSync,
    toggleRepo,
    openConnectionModal,
    testConnection,
    rotateWebhookSecret,
    removeConnection,
    openRepoModal,
    removeRepo,
    openRuleModal,
    removeRule,
    saveSyncSettings,
    saveProjectSettings,
    handleExpandRows,
    renderPushExpand,
  } = view;
  const pushPane = (
    <WorkspaceSection
      title="推送历史"
      extra={(
        <Space size={8} wrap>
          {selectedPushIds.length > 0 && (
            <span className="regression-muted">已选 {selectedPushIds.length} 条推送</span>
          )}
          <Button size="small" icon={<ExperimentOutlined />} loading={bulkAnalyzing} disabled={!selectedPushIds.length || !canWrite} onClick={bulkAnalyze}>AI 分析</Button>
          <Button size="small" type="primary" ghost icon={<PlayCircleOutlined />} disabled={!selectedPushIds.length || !canWrite} onClick={() => void openCrossBatch()}>生成回归</Button>
          <Button size="small" onClick={() => setSelectedPushIds([])} disabled={!selectedPushIds.length}>清空选择</Button>
        </Space>
      )}
    >
      <div className="regression-filter-bar">
        <Select
          allowClear
          placeholder="全部仓库"
          style={{ width: 190 }}
          value={draftFilters.repository_id}
          onChange={(value) => setDraftFilters((prev) => ({ ...prev, repository_id: value }))}
          options={repos.map((repo) => ({ value: repo.id, label: repo.name }))}
        />
        <Input
          allowClear
          placeholder="作者"
          style={{ width: 130 }}
          value={draftFilters.author}
          onChange={(event) => setDraftFilters((prev) => ({ ...prev, author: event.target.value }))}
          onPressEnter={applyFilters}
        />
        <Input
          allowClear
          placeholder="分支"
          style={{ width: 140 }}
          value={draftFilters.branch}
          onChange={(event) => setDraftFilters((prev) => ({ ...prev, branch: event.target.value }))}
          onPressEnter={applyFilters}
        />
        <Input
          allowClear
          placeholder="提交信息 / 标题关键词"
          style={{ width: 220 }}
          value={draftFilters.keyword}
          onChange={(event) => setDraftFilters((prev) => ({ ...prev, keyword: event.target.value }))}
          onPressEnter={applyFilters}
        />
        <DatePicker.RangePicker
          value={draftFilters.range}
          onChange={(value) => setDraftFilters((prev) => ({ ...prev, range: value }))}
          style={{ width: 240 }}
        />
        <label className="regression-inline-switch">
          <Switch size="small" checked={draftFilters.has_pending} onChange={(checked) => setDraftFilters((prev) => ({ ...prev, has_pending: checked }))} />
          <span>仅有待评审</span>
        </label>
        <Button type="primary" icon={<SearchOutlined />} onClick={applyFilters}>查询</Button>
        <Button onClick={resetFilters}>重置</Button>
      </div>
      <ResizableTable
        rowKey="id"
        size="middle"
        loading={pushLoading}
        dataSource={pushes}
        shellClassName="regression-table-shell"
        scroll={{ x: 1440 }}
        expandable={{
          expandedRowKeys: expandedPushKeys,
          onExpandedRowsChange: (keys) => handleExpandRows(keys),
          expandedRowRender: (row: any) => renderPushExpand(row),
          columnWidth: 44,
        }}
        rowSelection={{
          columnWidth: 44,
          selectedRowKeys: selectedPushIds,
          onChange: (keys) => setSelectedPushIds(keys.map(Number)),
        }}
        pagination={{
          current: pushPage,
          pageSize: pushPageSize,
          total: pushTotal,
          showSizeChanger: true,
          pageSizeOptions: [20, 50, 100],
          showTotal: (total) => `共 ${total} 条`,
          onChange: (page, size) => {
            setPushPage(page);
            setPushPageSize(size);
            setSelectedPushIds([]);
          },
        }}
        locale={{
          emptyText: (
            <Empty
              description={<span>暂无推送记录。请先在「仓库与规则」接入 GitLab 仓库并执行同步。</span>}
              style={{ padding: '32px 0' }}
            />
          ),
        }}
        columns={[
          {
            title: '推送时间', dataIndex: 'pushed_at', width: 130,
            render: (value: string) => <Tooltip title={formatDateTime(value)}><span className="regression-time">{formatDate(value, 'MM-DD HH:mm')}</span></Tooltip>,
          },
          {
            title: '仓库', dataIndex: 'repository_name', width: 185,
            render: (_: any, row: any) => (
              <div className="regression-repo-cell">
                <strong title={row.path_with_namespace}>{row.repository_name}</strong>
                <span className="regression-muted" title={row.path_with_namespace}>{row.path_with_namespace}</span>
              </div>
            ),
          },
          {
            title: '分支', dataIndex: 'ref', width: 130,
            render: (value: string) => value ? <Tag icon={<BranchesOutlined />}>{value}</Tag> : <span className="muted">—</span>,
          },
          {
            title: '提交信息', dataIndex: 'title', width: 240,
            render: (value: string) => value
              ? <Tooltip title={value} placement="topLeft"><span className="regression-commit-cell">{value}</span></Tooltip>
              : <span className="muted">—</span>,
          },
          { title: '作者', dataIndex: 'author_name', width: 110, render: (value: string) => value || '—' },
          { title: '提交', dataIndex: 'commit_rows', width: 70, render: (value: number) => <span className="mono">{Number(value || 0)}</span> },
          { title: '变更文件', dataIndex: 'file_count', width: 86, render: (value: number, row: any) => <span className="mono">{Number(value || 0)}{!row.files_complete ? ' *' : ''}</span> },
          {
            title: '候选用例', width: 175,
            render: (_: any, row: any) => (
              <Space size={4} wrap>
                {Number(row.must_count) > 0 && <Tag color="green">必测 {Number(row.must_count)}</Tag>}
                <Tag color={Number(row.pending_count) ? 'gold' : 'default'}>待评审 {Number(row.pending_count || 0)}</Tag>
                {Number(row.accepted_count) > 0 && <Tag color="blue">已确认 {Number(row.accepted_count)}</Tag>}
              </Space>
            ),
          },
          {
            title: '分析', dataIndex: 'analysis_status', width: 100,
            render: (value: string, row: any) => {
              if (value === 'failed') return <Tooltip title={row.analysis_error || '分析失败'}><Tag color="error">分析失败</Tag></Tooltip>;
              if (value === 'pending') return <Tag>待分析</Tag>;
              return <Tag color="success">已分析</Tag>;
            },
          },
          {
            title: '操作', width: 92, fixed: 'right' as const,
            render: (_: any, row: any) => <Button type="link" size="small" onClick={() => void openDetail(Number(row.id))}>评审</Button>,
          },
        ]}
      />
    </WorkspaceSection>
  );

  const batchPane = (
    <WorkspaceSection title="回归批次">
      <ResizableTable
        rowKey="id"
        size="middle"
        dataSource={batches}
        shellClassName="regression-table-shell"
        scroll={{ x: 1450 }}
        pagination={false}
        locale={{ emptyText: <Empty description="暂无回归批次。在推送详情中确认候选用例后即可生成。" style={{ padding: '32px 0' }} /> }}
        columns={[
          {
            title: '批次', dataIndex: 'name', width: 230,
            render: (value: string, row: any) => (
              <div className="regression-repo-cell">
                <strong>{value}</strong>
                <span className="regression-muted">{row.push_count} 条推送 · {row.case_count} 条用例</span>
              </div>
            ),
          },
          { title: '版本', dataIndex: 'version_name', width: 150, render: (value: string, row: any) => <Button type="link" size="small" onClick={() => navigate(`/versions/${row.version_id}`)}>{value}</Button> },
          { title: '执行轮次', dataIndex: 'round_name', width: 150, render: (value: string) => value || '—' },
          {
            title: '进度', width: 190,
            render: (_: any, row: any) => {
              const total = Number(row.case_count || 0);
              const percent = total ? Math.round((Number(row.executed_count || 0) / total) * 100) : 0;
              return <Space size={8}><Progress percent={percent} size="small" style={{ width: 100 }} /><span className="regression-muted">{Number(row.executed_count || 0)}/{total}</span></Space>;
            },
          },
          {
            title: '结果', width: 160,
            render: (_: any, row: any) => (
              <Space size={8}>
                <span style={{ color: '#15803d' }}>通过 {Number(row.passed_count || 0)}</span>
                <span style={{ color: '#b91c1c' }}>失败 {Number(row.failed_count || 0)}</span>
              </Space>
            ),
          },
          {
            title: '状态', dataIndex: 'round_status', width: 100,
            render: (value: string) => <Tag color={value === 'running' ? 'processing' : 'default'}>{value === 'running' ? '进行中' : '已关闭'}</Tag>,
          },
          { title: '创建人', dataIndex: 'created_by_name', width: 110, render: (value: string) => value || '—' },
          { title: '创建时间', dataIndex: 'created_at', width: 150, render: (value: string) => formatDateTime(value) },
          {
            title: '操作', width: 160, fixed: 'right' as const,
            render: (_: any, row: any) => (
              <Space size={4}>
                <Button type="link" size="small" icon={<PlayCircleOutlined />} onClick={() => window.open(`/execute/${row.round_id}`, '_blank')}>执行</Button>
                <Button type="link" size="small" onClick={() => void openBatchDetail(Number(row.id))}>详情</Button>
              </Space>
            ),
          },
        ]}
      />
    </WorkspaceSection>
  );

  const configPane = (
    <div className="regression-config">
      <WorkspaceSection
        title="GitLab 连接"
        extra={isAdmin ? <Button size="small" icon={<PlusOutlined />} onClick={() => openConnectionModal()}>新增连接</Button> : <span className="regression-muted">仅系统管理员可管理</span>}
      >
        {!isAdmin ? (
          <Alert type="info" showIcon message="GitLab 连接由系统管理员配置；项目成员可在下方查看仓库绑定与匹配规则。" />
        ) : connections.length ? (
          <ResizableTable
            rowKey="id"
            size="small"
            dataSource={connections}
            pagination={false}
            shellClassName="regression-table-shell"
            columns={[
              { title: '名称', dataIndex: 'name', width: 160 },
              { title: '实例地址', dataIndex: 'base_url', width: 260, render: (value: string) => <span className="regression-mono">{value}</span> },
              { title: 'Token', dataIndex: 'token_hint', width: 130, render: (value: string) => <span className="regression-mono">{value}</span> },
              {
                title: 'Webhook', dataIndex: 'secret_configured', width: 110,
                render: (value: boolean | undefined, row: any) => value === undefined
                  ? <span className="muted">—</span>
                  : value
                    ? <Tag color="green">已配置</Tag>
                    : <Button type="link" size="small" onClick={() => void rotateWebhookSecret(row)}>生成</Button>,
              },
              { title: '仓库', dataIndex: 'repo_count', width: 80, render: (value: number) => `${value} 个` },
              { title: '启用', dataIndex: 'enabled', width: 80, render: (value: boolean) => <Tag color={value ? 'green' : 'default'}>{value ? '启用' : '停用'}</Tag> },
              {
                title: '操作', width: 210,
                render: (_: any, row: any) => (
                  <Space size={4}>
                    <Button type="link" size="small" onClick={() => void testConnection(row)}>测试</Button>
                    <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openConnectionModal(row)}>编辑</Button>
                    <Popconfirm title="删除该连接？" disabled={Number(row.repo_count) > 0} onConfirm={() => void removeConnection(row)}>
                      <Button type="link" size="small" danger icon={<DeleteOutlined />} disabled={Number(row.repo_count) > 0}>删除</Button>
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
        ) : (
          <Empty description="尚未配置 GitLab 连接" style={{ padding: '28px 0' }} />
        )}
      </WorkspaceSection>

      <WorkspaceSection
        title="仓库绑定"
        extra={<Button size="small" icon={<PlusOutlined />} disabled={!isAdmin} onClick={() => openRepoModal()}>接入仓库</Button>}
      >
        {!isAdmin && (
          <div className="regression-rule-hint">仓库接入由系统管理员完成；项目管理员可编辑分支规则，并维护下方的用例匹配规则。</div>
        )}
        <ResizableTable
          rowKey="id"
          size="middle"
          dataSource={repos}
          pagination={false}
          loading={configLoading}
          shellClassName="regression-table-shell"
          locale={{ emptyText: <Empty description={isAdmin ? '尚未接入 GitLab 仓库' : '尚未接入仓库；请联系项目管理员或系统管理员配置'} style={{ padding: '32px 0' }} /> }}
          columns={[
            {
              title: '仓库', dataIndex: 'name', width: 230,
              render: (value: string, row: any) => (
                <div className="regression-repo-cell">
                  <strong>{value}</strong>
                  <span className="regression-muted" title={row.path_with_namespace}>{row.path_with_namespace}</span>
                </div>
              ),
            },
            { title: '连接', dataIndex: 'connection_name', width: 130 },
            { title: '默认分支', dataIndex: 'default_branch', width: 120, render: (value: string) => value ? <Tag>{value}</Tag> : '—' },
            {
              title: '分支规则', dataIndex: 'branch_patterns', width: 220,
              render: (value: string[]) => value?.length ? <Space size={4} wrap>{value.map((item) => <Tag key={item}>{item}</Tag>)}</Space> : <span className="regression-muted">仅默认分支</span>,
            },
            {
              title: '同步', dataIndex: 'sync_enabled', width: 90,
              render: (value: boolean, row: any) => <Switch size="small" checked={value} loading={row.syncing} disabled={!canWrite} onChange={(checked) => void toggleRepo(row, checked)} />,
            },
            {
              title: '最近同步', width: 190,
              render: (_: any, row: any) => {
                const meta = SYNC_STATUS[row.last_sync_status] || SYNC_STATUS.idle;
                return (
                  <div className="regression-repo-cell">
                    <Space size={4}><Tag color={meta.color}>{meta.label}</Tag>{row.syncing && <Tag color="processing">同步中</Tag>}</Space>
                    <span className="regression-muted">{formatDateTime(row.last_synced_at)}</span>
                    {row.last_error && <Tooltip title={row.last_error}><span className="regression-error-text">查看错误</span></Tooltip>}
                  </div>
                );
              },
            },
            { title: '待评审', dataIndex: 'pending_candidates', width: 86, render: (value: number) => <span className="mono">{Number(value || 0)}</span> },
            {
              title: '操作', width: 200, fixed: 'right' as const,
              render: (_: any, row: any) => (
                <Space size={4}>
                  <Button type="link" size="small" icon={<SyncOutlined />} disabled={!canWrite || row.syncing} onClick={() => void startSync(Number(row.id))}>同步</Button>
                  <Button type="link" size="small" icon={<EditOutlined />} disabled={!canWrite} onClick={() => openRepoModal(row)}>编辑</Button>
                  <Popconfirm title="删除该仓库及其推送记录？" onConfirm={() => void removeRepo(row)} disabled={!canWrite}>
                    <Button type="link" size="small" danger icon={<DeleteOutlined />} disabled={!canWrite}>删除</Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </WorkspaceSection>

      <WorkspaceSection
        title="常驻标签规则"
        extra={<Button size="small" icon={<PlusOutlined />} disabled={!canWrite} onClick={() => openRuleModal()}>新增规则</Button>}
      >
        <div className="regression-rule-hint">
          候选用例由 AI 影响分析自动产生：每条推送会用「提交信息 + 变更文件」检索项目知识库并交由 AI 判定哪些用例受影响，无需配置路径或编号规则。
          此处仅维护「常驻标签规则」——打了指定标签的用例（如 <span className="regression-mono">regression</span>）在每次分析时都会作为候选补充。
        </div>
        <ResizableTable
          rowKey="id"
          size="middle"
          dataSource={rules}
          pagination={false}
          shellClassName="regression-table-shell"
          locale={{ emptyText: <Empty description="暂无常驻标签规则；AI 分析不受影响，标签规则只负责把特定用例常驻候选。" style={{ padding: '32px 0' }} /> }}
          columns={[
            {
              title: '类型', dataIndex: 'rule_type', width: 90,
              render: (value: string) => {
                const meta = RULE_TYPE_META[value] || { label: value, color: 'default' };
                return <Tag color={meta.color}>{meta.label}</Tag>;
              },
            },
            { title: '标签名', dataIndex: 'pattern', width: 260, render: (value: string) => <span className="regression-rule-pattern">{value}</span> },
            {
              title: '限定模块', dataIndex: 'module_id', width: 160,
              render: (value: number, row: any) => value ? <span>{moduleNameById.get(Number(value)) || `#${value}`}{row.include_subtree ? '（含子模块）' : ''}</span> : <span className="muted">不限模块</span>,
            },
            { title: '优先级', dataIndex: 'priority', width: 80, render: (value: number) => <span className="mono">{value}</span> },
            { title: '启用', dataIndex: 'enabled', width: 76, render: (value: boolean) => <Tag color={value ? 'green' : 'default'}>{value ? '启用' : '停用'}</Tag> },
            { title: '备注', dataIndex: 'note', width: 150, render: (value: string) => value || <span className="muted">—</span> },
            {
              title: '操作', width: 140, fixed: 'right' as const,
              render: (_: any, row: any) => (
                <Space size={4}>
                  <Button type="link" size="small" icon={<EditOutlined />} disabled={!canWrite} onClick={() => openRuleModal(row)}>编辑</Button>
                  <Popconfirm title="删除该规则？" onConfirm={() => void removeRule(row)} disabled={!canWrite}>
                    <Button type="link" size="small" danger icon={<DeleteOutlined />} disabled={!canWrite}>删除</Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </WorkspaceSection>

      <WorkspaceSection
        title="需求点 ↔ 代码路径映射"
        extra={<Button size="small" icon={<PlusOutlined />} disabled={!canWrite} onClick={openMappingModal}>新增映射</Button>}
      >
        <div className="regression-rule-hint">
          人工先验：命中映射的需求点在 AI 影响分析时无条件进入召回（优先于语义）。路径支持 glob（如 <span className="regression-mono">src/order/**</span>），关键词匹配提交信息（如 <span className="regression-mono">refund</span>）。两者至少填一项。
        </div>
        <ResizableTable
          rowKey="id"
          size="middle"
          dataSource={mappings}
          pagination={false}
          shellClassName="regression-table-shell"
          locale={{ emptyText: <Empty description="暂无映射。建议为核心需求点标注其代码位置，显著提升必测准确率。" style={{ padding: '28px 0' }} /> }}
          columns={[
            { title: '需求点', dataIndex: 'point_title', width: 260, render: (value: string) => value || '—' },
            { title: '路径规则', dataIndex: 'path_glob', width: 240, render: (value: string) => value ? <span className="regression-rule-pattern">{value}</span> : <span className="muted">—</span> },
            { title: '关键词', dataIndex: 'keyword', width: 150, render: (value: string) => value ? <Tag>{value}</Tag> : <span className="muted">—</span> },
            { title: '仓库', dataIndex: 'repository_name', width: 140, render: (value: string) => value || <span className="muted">全部</span> },
            { title: '备注', dataIndex: 'note', width: 150, render: (value: string) => value || <span className="muted">—</span> },
            {
              title: '操作', width: 100, fixed: 'right' as const,
              render: (_: any, row: any) => (
                <Popconfirm title="删除该映射？" onConfirm={() => void removeMapping(row)} disabled={!canWrite}>
                  <Button type="link" size="small" danger icon={<DeleteOutlined />} disabled={!canWrite}>删除</Button>
                </Popconfirm>
              ),
            },
          ]}
        />
      </WorkspaceSection>

      <div className="regression-settings-grid">
        <WorkspaceSection title="每日同步">
          <Form form={syncForm} layout="vertical" className="regression-config-form" onFinish={() => void saveSyncSettings()}>
            <Form.Item name="enabled" label="启用每日同步" valuePropName="checked">
              <Switch disabled={!isAdmin} />
            </Form.Item>
            <div className="regression-form-row">
              <Form.Item name="hour" label="执行时刻">
                <Select disabled={!isAdmin} options={Array.from({ length: 24 }, (_, hour) => ({ value: hour, label: `${String(hour).padStart(2, '0')}:00` }))} />
              </Form.Item>
              <Form.Item name="lookback_days" label="首次回填天数">
                <InputNumber min={1} max={90} disabled={!isAdmin} style={{ width: '100%' }} />
              </Form.Item>
            </div>
            <Form.Item name="retention_days" label="推送数据保留天数" extra="超过保留期的推送会被清理；已被回归批次引用的除外。">
              <InputNumber min={7} max={365} disabled={!isAdmin} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="analysis_group_minutes" label="AI 分析聚合窗口（分钟）" extra="窗口内同仓库多条推送合并为一次 AI 分析（最新一条为准），避免同一功能多次推送产生重复候选；0 = 逐推送分析。">
              <InputNumber min={0} max={1440} disabled={!isAdmin} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="core_batch_weekday" label="核心回归定时批次" extra="每周该日随每日同步自动生成核心回归批次并通知项目成员；-1 = 关闭。">
              <Select
                disabled={!isAdmin}
                options={[
                  { value: -1, label: '关闭（手动生成）' },
                  { value: 1, label: '每周一' },
                  { value: 2, label: '每周二' },
                  { value: 3, label: '每周三' },
                  { value: 4, label: '每周四' },
                  { value: 5, label: '每周五' },
                ]}
              />
            </Form.Item>
            {!isAdmin && <Alert type="info" showIcon message="同步设置仅系统管理员可修改。" />}
            <Button type="primary" htmlType="submit" disabled={!isAdmin}>保存同步设置</Button>
          </Form>
        </WorkspaceSection>

        <WorkspaceSection
          title="核心回归基线"
          extra={<Button size="small" icon={<PlayCircleOutlined />} disabled={!canWrite} onClick={openCoreBatch}>生成核心回归批次</Button>}
        >
          <Form form={projectForm} layout="vertical" className="regression-config-form" onFinish={() => void saveProjectSettings()}>
            <Form.Item name="core_baseline_enabled" label="自动纳入核心回归" valuePropName="checked" extra="默认关闭。P0/P1、regression/回归标签、近 30 天失败用例进入候选。">
              <Switch disabled={!canWrite} />
            </Form.Item>
            <Form.Item name="core_baseline_max" label="单次推送最多纳入条数">
              <InputNumber min={0} max={200} disabled={!canWrite} style={{ width: '100%' }} />
            </Form.Item>
            <Button type="primary" htmlType="submit" disabled={!canWrite}>保存基线设置</Button>
          </Form>
        </WorkspaceSection>
      </div>

      <WorkspaceSection title="同步运行记录">
        <ResizableTable
          rowKey="id"
          size="small"
          dataSource={syncRuns}
          pagination={false}
          shellClassName="regression-table-shell"
          locale={{ emptyText: <Empty description="暂无同步记录" style={{ padding: '28px 0' }} /> }}
          columns={[
            { title: '开始时间', dataIndex: 'started_at', width: 160, render: (value: string) => formatDateTime(value) },
            { title: '仓库', dataIndex: 'repository_name', width: 180, render: (value: string) => value || '—' },
            { title: '触发', dataIndex: 'trigger', width: 80, render: (value: string) => <Tag>{value === 'auto' ? '每日' : '手动'}</Tag> },
            {
              title: '状态', dataIndex: 'status', width: 100,
              render: (value: string) => <Tag color={SYNC_STATUS[value]?.color || 'default'}>{SYNC_STATUS[value]?.label || value}</Tag>,
            },
            { title: '推送', dataIndex: 'pushes_created', width: 80, render: (value: number) => <span className="mono">+{Number(value || 0)}</span> },
            { title: '候选', dataIndex: 'candidates_created', width: 80, render: (value: number) => <span className="mono">+{Number(value || 0)}</span> },
            { title: '耗时', width: 100, render: (_: any, row: any) => row.finished_at ? `${Math.max(1, Math.round((dayjs(row.finished_at).valueOf() - dayjs(row.started_at).valueOf()) / 1000))}s` : '进行中' },
            { title: '错误', dataIndex: 'error', render: (value: string) => value ? <Tooltip title={value}><span className="regression-error-text">查看错误</span></Tooltip> : <span className="muted">—</span> },
          ]}
        />
      </WorkspaceSection>
    </div>
  );
  return { pushPane, batchPane, configPane };
}
