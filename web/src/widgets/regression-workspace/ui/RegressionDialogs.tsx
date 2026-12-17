/** 变更回归：评审抽屉与批量/配置弹窗。 */
import { Alert, App as AntApp, Button, Drawer, Empty, Form, Input, InputNumber, Modal, Select, Space, Spin, Switch, Table, Tabs, Tag, TreeSelect } from 'antd';
import { CheckOutlined, CloseOutlined, ExperimentOutlined, PlayCircleOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { CANDIDATE_STATUS, FILE_CHANGE_META, PRIORITY_COLOR, REASON_META, TIER_META } from '../../../entities/gitlab';
import { WorkspaceSection } from '../../../shared/ui';

import { CoverageGovernor } from '../../../features/requirement-coverage-audit';
import { formatDateTime, reasonTags } from '../../../widgets/regression-workspace/model/regressionShared';


import type { RegressionView } from '../model/regressionView';

export function RegressionDialogs({ view }: { view: RegressionView }) {
  const {
    setRefreshTick,
    connections,
    rules,
    versions,
    endpoints,
    pushes,
    selectedPushIds,
    reanalyzing,
    detailOpen,
    setDetailOpen,
    detailPushId,
    detailLoading,
    detailError,
    detail,
    detailTab,
    setDetailTab,
    selectedCandidateIds,
    setSelectedCandidateIds,
    batchOpen,
    setBatchOpen,
    batchSubmitting,
    batchPushIds,
    batchCaseIds,
    crossOpen,
    setCrossOpen,
    crossLoading,
    crossSubmitting,
    crossCandidates,
    crossSelectedIds,
    setCrossSelectedIds,
    coreOpen,
    setCoreOpen,
    coreSubmitting,
    coreCount,
    governorOpen,
    setGovernorOpen,
    mappingModal,
    setMappingModal,
    mappingSaving,
    batchAutomation,
    batchAutomationLoading,
    batchAutomationLaunching,
    batchDetailOpen,
    setBatchDetailOpen,
    batchDetail,
    batchDetailLoading,
    connectionModal,
    setConnectionModal,
    repoModal,
    setRepoModal,
    ruleModal,
    setRuleModal,
    batchForm,
    crossForm,
    coreForm,
    mappingForm,
    connectionForm,
    repoForm,
    ruleForm,
    moduleTree,
    pointTree,
    launchBatchAutomation,
    saveMapping,
    reloadConfig,
    project,
    message,
    navigate,
    canWrite,
    openDetail,
    updateCandidate,
    bulkUpdateCandidates,
    reanalyzePush,
    openBatchModal,
    submitCrossBatch,
    submitCoreBatch,
    submitBatch,
    saveConnection,
    saveRepo,
    saveRule,
    acceptedCaseIds,
    renderBatchFormFields,
  } = view;
  return (
<>
      <Drawer
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        width={980}
        title={detail?.push ? `推送评审 · ${detail.push.repository_name || ''}` : '推送评审'}
        destroyOnClose
      >
        {detailLoading ? (
          <div className="regression-drawer-state"><Spin /></div>
        ) : detailError ? (
          <Alert
            type="error"
            showIcon
            message={detailError}
            action={<Button size="small" onClick={() => detailPushId ? void openDetail(detailPushId) : null}>重试</Button>}
          />
        ) : detail ? (
          <>
            <div className="regression-detail-meta">
              <div className="regression-detail-meta-item"><label>推送时间</label><div>{formatDateTime(detail.push.pushed_at)}</div></div>
              <div className="regression-detail-meta-item"><label>仓库</label><div className="regression-mono">{detail.push.path_with_namespace}</div></div>
              <div className="regression-detail-meta-item"><label>分支</label><div>{detail.push.ref || '—'}</div></div>
              <div className="regression-detail-meta-item"><label>作者</label><div>{detail.push.author_name || '—'}</div></div>
              <div className="regression-detail-meta-item"><label>提交 / 文件</label><div>{detail.commits.length} / {detail.files.length}</div></div>
              <div className="regression-detail-meta-item"><label>分析状态</label><div>{detail.push.analysis_status === 'failed' ? <Tag color="error">分析失败</Tag> : detail.push.analysis_status === 'pending' ? <Tag>待分析</Tag> : <Tag color="success">已分析</Tag>}</div></div>
            </div>
            {detail.push.change_intent && (
              <div className="regression-intent">
                <span>AI 变更意图</span>
                <p>{detail.push.change_intent}</p>
              </div>
            )}
            {!detail.push.files_complete && <Alert type="warning" showIcon message="本次推送的文件明细不完整（GitLab compare 超时或文件过大），AI 可依据的变更信息偏少，候选可能不全。可稍后重新 AI 分析。" style={{ marginBottom: 16 }} />}
            {detail.push.analysis_status === 'failed' && <Alert type="error" showIcon message={detail.push.analysis_error || '分析失败'} style={{ marginBottom: 16 }} />}
            <Tabs
              activeKey={detailTab}
              onChange={setDetailTab}
              items={[
                {
                  key: 'candidates',
                  label: `候选用例（${detail.candidates.length}）`,
                  children: (
                    <>
                      <div className="regression-detail-toolbar">
                        <Space wrap>
                          <Button size="small" icon={<CheckOutlined />} disabled={!selectedCandidateIds.length || !canWrite} onClick={() => void bulkUpdateCandidates('accepted')}>接受选中</Button>
                          <Button size="small" icon={<CloseOutlined />} disabled={!selectedCandidateIds.length || !canWrite} onClick={() => void bulkUpdateCandidates('rejected')}>拒绝选中</Button>
                          <Button size="small" icon={<ExperimentOutlined />} loading={reanalyzing} disabled={!canWrite || reanalyzing} onClick={() => void reanalyzePush()}>重新 AI 分析</Button>
                        </Space>
                        <span className="regression-muted">已选 {selectedCandidateIds.length} 条</span>
                      </div>
                      <Table
                        rowKey="id"
                        size="small"
                        dataSource={detail.candidates}
                        pagination={false}
                        scroll={{ x: 980 }}
                        rowSelection={{
                          selectedRowKeys: selectedCandidateIds,
                          onChange: (keys) => setSelectedCandidateIds(keys.map(Number)),
                        }}
                        locale={{ emptyText: <Empty
                          style={{ padding: '28px 0' }}
                          description={
                            <div>
                              <div>没有候选用例。</div>
                              {detail.push.analysis_status === 'complete' && detail.push.change_intent
                                ? <div style={{ marginTop: 4, color: 'rgba(0,0,0,0.55)' }}>AI 已完成分析：本次变更为全新功能或未匹配到相关既有用例。建议先在「用例库」补充本功能的测试用例，再点击「重新 AI 分析」。</div>
                                : <div style={{ marginTop: 4, color: 'rgba(0,0,0,0.55)' }}>尚未完成 AI 分析。可点击「重新 AI 分析」发起分析；分析仍无候选时，请检查用例库是否已收录相关用例。</div>}
                            </div>
                          }
                        /> }}
                        columns={[
                          {
                            title: '用例', width: 300,
                            render: (_: any, row: any) => (
                              <div className="regression-repo-cell">
                                <strong>{row.title}</strong>
                                <span className="regression-muted">{row.external_id || `#${row.case_id}`}{row.module_name ? ` · ${row.module_name}` : ''}</span>
                              </div>
                            ),
                          },
                          { title: '优先级', dataIndex: 'priority', width: 86, render: (value: string) => <Tag color={PRIORITY_COLOR[value] || 'default'}>{value || '—'}</Tag> },
                          { title: '级别', dataIndex: 'tier', width: 82, render: (value: string) => { const meta = TIER_META[value] || TIER_META.optional; return <Tag color={meta.color}>{meta.label}</Tag>; } },
                          { title: 'AI 影响判定', dataIndex: 'reasons', width: 190, render: (value: any[]) => reasonTags(value) },
                          { title: '影响度', dataIndex: 'score', width: 86, render: (value: number) => <span className="mono">{Number(value || 0).toFixed(2)}</span> },
                          {
                            title: '状态', dataIndex: 'status', width: 92,
                            render: (value: string) => {
                              const meta = CANDIDATE_STATUS[value] || CANDIDATE_STATUS.pending;
                              return <Tag color={meta.color}>{meta.label}</Tag>;
                            },
                          },
                          {
                            title: '操作', width: 130,
                            render: (_: any, row: any) => (
                              <Space size={4}>
                                <Button type="link" size="small" disabled={!canWrite || row.status === 'accepted'} onClick={() => void updateCandidate(Number(row.id), 'accepted')}>接受</Button>
                                <Button type="link" size="small" danger disabled={!canWrite || row.status === 'rejected'} onClick={() => void updateCandidate(Number(row.id), 'rejected')}>拒绝</Button>
                              </Space>
                            ),
                          },
                        ]}
                      />
                      <div className="regression-detail-footer">
                        <span className="regression-muted">已接受/待评审 {acceptedCaseIds.length} 条用例</span>
                        <Space>
                          <Button onClick={() => setDetailOpen(false)}>关闭</Button>
                          <Button type="primary" icon={<PlayCircleOutlined />} disabled={!canWrite || !acceptedCaseIds.length} onClick={() => openBatchModal([Number(detail.push.id)], acceptedCaseIds)}>生成回归批次</Button>
                        </Space>
                      </div>
                    </>
                  ),
                },
                {
                  key: 'commits',
                  label: `提交记录（${detail.commits.length}）`,
                  children: (
                    <Table
                      rowKey="id"
                      size="small"
                      dataSource={detail.commits}
                      pagination={false}
                      locale={{ emptyText: <Empty description="暂无提交记录" /> }}
                      columns={[
                        { title: 'SHA', dataIndex: 'sha', width: 110, render: (value: string) => <span className="regression-mono">{value?.slice(0, 8)}</span> },
                        { title: '提交信息', dataIndex: 'message', render: (value: string, row: any) => <div className="regression-commit-message">{row.title || value?.split('\n')[0] || '—'}</div> },
                        { title: '作者', dataIndex: 'author_name', width: 120 },
                        { title: '时间', dataIndex: 'committed_at', width: 150, render: (value: string) => formatDateTime(value) },
                      ]}
                    />
                  ),
                },
                {
                  key: 'files',
                  label: `变更文件（${detail.files.length}）`,
                  children: (
                    <Table
                      rowKey="id"
                      size="small"
                      dataSource={detail.files}
                      pagination={false}
                      locale={{ emptyText: <Empty description="暂无变更文件" /> }}
                      columns={[
                        { title: '文件', dataIndex: 'path', render: (value: string) => <span className="regression-mono">{value}</span> },
                        {
                          title: '变更', dataIndex: 'change_type', width: 90,
                          render: (value: string) => {
                            const meta = FILE_CHANGE_META[value] || FILE_CHANGE_META.modified;
                            return <Tag color={meta.color}>{meta.label}</Tag>;
                          },
                        },
                        { title: '增/删', width: 110, render: (_: any, row: any) => <span className="regression-mono"><span style={{ color: '#15803d' }}>+{row.additions}</span> / <span style={{ color: '#b91c1c' }}>-{row.deletions}</span></span> },
                      ]}
                    />
                  ),
                },
              ]}
            />
          </>
        ) : null}
      </Drawer>

      <Drawer
        open={crossOpen}
        onClose={() => setCrossOpen(false)}
        width={900}
        title="批量生成回归批次"
        forceRender
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={`已选 ${selectedPushIds.length} 条推送，跨推送去重汇总后命中 ${crossCandidates.length} 条候选用例。`}
          description="默认只勾选「必测」与已确认用例（建议项可手动勾选；已拒绝的不会出现在这里）。生成后纳入的候选会自动标记为「已确认」。"
        />
        <Table
          rowKey="case_id"
          size="small"
          loading={crossLoading}
          dataSource={crossCandidates}
          pagination={crossCandidates.length > 10 ? { pageSize: 10, showSizeChanger: false, showTotal: (total) => `共 ${total} 条` } : false}
          rowSelection={{ selectedRowKeys: crossSelectedIds, onChange: (keys) => setCrossSelectedIds(keys.map(Number)) }}
          locale={{ emptyText: <Empty description="所选推送暂无候选用例。可先「AI 分析」；确认项目 AI 配置可用且用例库已建立索引。" style={{ padding: '24px 0' }} /> }}
          columns={[
            {
              title: '用例', width: 300,
              render: (_: any, row: any) => (
                <div className="regression-repo-cell">
                  <strong>{row.title}</strong>
                  <span className="regression-muted">{row.external_id || `#${row.case_id}`}{row.module_name ? ` · ${row.module_name}` : ''}</span>
                </div>
              ),
            },
            { title: '优先级', dataIndex: 'priority', width: 86, render: (value: string) => <Tag color={PRIORITY_COLOR[value] || 'default'}>{value || '—'}</Tag> },
            { title: '级别', dataIndex: 'tier', width: 82, render: (value: string) => { const meta = TIER_META[value] || TIER_META.optional; return <Tag color={meta.color}>{meta.label}</Tag>; } },
            { title: '来源', dataIndex: 'push_count', width: 90, render: (value: number) => <span className="regression-muted">{Number(value || 0)} 条推送</span> },
            { title: 'AI 影响判定', dataIndex: 'reasons', width: 200, render: (value: any[]) => reasonTags(value) },
            { title: '影响度', dataIndex: 'score', width: 86, render: (value: number) => <span className="mono">{Number(value || 0).toFixed(2)}</span> },
            {
              title: '状态', dataIndex: 'status', width: 92,
              render: (value: string) => {
                const meta = CANDIDATE_STATUS[value] || CANDIDATE_STATUS.pending;
                return <Tag color={meta.color}>{meta.label}</Tag>;
              },
            },
          ]}
        />
        <Form form={crossForm} layout="vertical" className="regression-batch-form">
          {renderBatchFormFields()}
        </Form>
        <div className="regression-detail-footer">
          <span className="regression-muted">已选 {crossSelectedIds.length} / {crossCandidates.length} 条用例</span>
          <Space>
            <Button onClick={() => setCrossOpen(false)}>取消</Button>
            <Button type="primary" icon={<PlayCircleOutlined />} loading={crossSubmitting} disabled={!canWrite || !crossSelectedIds.length} onClick={() => void submitCrossBatch()}>生成回归批次</Button>
          </Space>
        </div>
      </Drawer>

      <Modal
        open={coreOpen}
        title="生成核心回归批次"
        onCancel={() => setCoreOpen(false)}
        onOk={() => void submitCoreBatch()}
        confirmLoading={coreSubmitting}
        okButtonProps={{ disabled: coreCount === 0 }}
        okText="创建并生成轮次"
        cancelText="取消"
        width={520}
        forceRender
      >
        <Alert
          type={coreCount === 0 ? 'warning' : 'info'}
          showIcon
          message={coreCount == null
            ? '正在统计核心用例…'
            : coreCount > 0
              ? `将纳入 ${coreCount} 条核心用例（P0/P1、regression/回归标签、近 30 天失败用例）。`
              : '当前项目没有可纳入核心回归的用例（P0/P1、回归标签或近 30 天失败）。'}
          description="核心回归批次与变更分析独立，不混入每次推送的候选。"
          style={{ marginBottom: 16 }}
        />
        <Form form={coreForm} layout="vertical" className="regression-batch-form">
          <Form.Item name="version_id" label="归属版本" rules={[{ required: true, message: '请选择版本' }]}>
            <Select
              showSearch
              optionFilterProp="label"
              options={versions.map((version: any) => ({ value: version.id, label: `${version.name}${version.status === 'archived' ? '（已归档）' : ''}` }))}
            />
          </Form.Item>
          <Form.Item name="name" label="批次/轮次名称" rules={[{ required: true, message: '请填写名称' }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="limit" label="纳入上限" extra="按 P0/P1、回归标签、近 30 天失败排序取前 N 条；建议先用较小规模验证清单。">
            <InputNumber min={10} max={500} step={10} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="scope_endpoints" label="适用端（留空 = 全部端）">
            <Select mode="multiple" allowClear options={endpoints.map((endpoint: any) => ({ value: endpoint.id, label: endpoint.name }))} placeholder="默认全部端" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={batchOpen}
        title="生成回归批次"
        onCancel={() => setBatchOpen(false)}
        onOk={() => void submitBatch()}
        confirmLoading={batchSubmitting}
        okText="创建并生成轮次"
        cancelText="取消"
        width={560}
        forceRender
      >
        <Alert
          type="info"
          showIcon
          message={`将把 ${batchCaseIds.length} 条用例固化为一个回归执行轮次${batchPushIds.length ? `，来源 ${batchPushIds.length} 条推送` : ''}。生成后对应候选会自动标记为「已确认」。`}
          style={{ marginBottom: 16 }}
        />
        <Form form={batchForm} layout="vertical" className="regression-batch-form">
          {renderBatchFormFields()}
        </Form>
      </Modal>

      <Drawer
        open={batchDetailOpen}
        onClose={() => setBatchDetailOpen(false)}
        width={860}
        title={batchDetail?.batch?.name || '回归批次详情'}
        destroyOnClose
      >
        {batchDetailLoading ? (
          <div className="regression-drawer-state"><Spin /></div>
        ) : batchDetail ? (
          <>
            <div className="regression-detail-meta">
              <div className="regression-detail-meta-item"><label>版本</label><div>{batchDetail.batch.version_name}</div></div>
              <div className="regression-detail-meta-item"><label>执行轮次</label><div>{batchDetail.batch.round_name}</div></div>
              <div className="regression-detail-meta-item"><label>推送 / 用例</label><div>{batchDetail.batch.push_count} / {batchDetail.batch.case_count}</div></div>
              <div className="regression-detail-meta-item"><label>创建人</label><div>{batchDetail.batch.created_by_name || '—'}</div></div>
              <div className="regression-detail-meta-item"><label>创建时间</label><div>{formatDateTime(batchDetail.batch.created_at)}</div></div>
              <div className="regression-detail-meta-item"><label>状态</label><div><Tag color={batchDetail.batch.round_status === 'running' ? 'processing' : 'default'}>{batchDetail.batch.round_status === 'running' ? '进行中' : '已关闭'}</Tag></div></div>
            </div>
            <WorkspaceSection title="来源推送">
              <Table
                rowKey="id"
                size="small"
                dataSource={batchDetail.pushes}
                pagination={false}
                locale={{ emptyText: <Empty description="人工创建的批次，无来源推送" /> }}
                columns={[
                  { title: '时间', dataIndex: 'pushed_at', width: 150, render: (value: string) => formatDateTime(value) },
                  { title: '仓库', dataIndex: 'repository_name', width: 170 },
                  { title: '分支', dataIndex: 'ref', width: 130, render: (value: string) => value || '—' },
                  { title: '作者', dataIndex: 'author_name', width: 110 },
                  { title: '提交信息', dataIndex: 'title', render: (value: string) => value || '—' },
                ]}
              />
            </WorkspaceSection>
            <WorkspaceSection title="回归用例">
              <Table
                rowKey="case_id"
                size="small"
                dataSource={batchDetail.cases}
                pagination={false}
                columns={[
                  { title: '用例', render: (_: any, row: any) => <div className="regression-repo-cell"><strong>{row.title}</strong><span className="regression-muted">{row.external_id || `#${row.case_id}`}</span></div> },
                  { title: '优先级', dataIndex: 'priority', width: 86, render: (value: string) => <Tag color={PRIORITY_COLOR[value] || 'default'}>{value}</Tag> },
                  { title: '来源', dataIndex: 'reason_type', width: 110, render: (value: string) => <Tag>{REASON_META[value]?.label || value}</Tag> },
                  { title: '理由', dataIndex: 'reason', width: 260, render: (value: string) => value || '—' },
                ]}
              />
            </WorkspaceSection>
            {batchDetail.exit && (
              <Alert
                type={batchDetail.exit.gaps.length ? 'warning' : 'success'}
                showIcon
                message={batchDetail.exit.gaps.length ? '未满足准出准则' : '已满足准出准则'}
                description={batchDetail.exit.gaps.length ? batchDetail.exit.gaps.map((gap: any) => `${gap.label}：${gap.actual}${gap.required != null ? ` / 要求 ${gap.required}` : ''}`).join('；') : undefined}
              />
            )}
            <div className="regression-detail-footer">
              <Button onClick={() => navigate(`/versions/${batchDetail.batch.version_id}`)}>查看版本</Button>
              <Button
                icon={<ExperimentOutlined />}
                loading={batchAutomationLoading || batchAutomationLaunching}
                disabled={!batchAutomation?.scenario_count || batchAutomation?.missing_environment}
                onClick={() => void launchBatchAutomation(Number(batchDetail.batch.id))}
              >
                执行自动化{batchAutomation?.scenario_count ? `（${batchAutomation.scenario_count}）` : ''}
              </Button>
              <Button type="primary" icon={<PlayCircleOutlined />} onClick={() => window.open(`/execute/${batchDetail.batch.round_id}`, '_blank')}>去执行</Button>
            </div>
          </>
        ) : null}
      </Drawer>

      <Modal
        open={connectionModal.open}
        title={connectionModal.record ? '编辑 GitLab 连接' : '新增 GitLab 连接'}
        onCancel={() => setConnectionModal({ open: false })}
        onOk={() => void saveConnection()}
        okText="保存"
        cancelText="取消"
        forceRender
      >
        <Form form={connectionForm} layout="vertical">
          <Form.Item name="name" label="连接名称" rules={[{ required: true, message: '请填写连接名称' }]}>
            <Input maxLength={100} placeholder="例如：公司 GitLab" />
          </Form.Item>
          <Form.Item name="base_url" label="实例地址" rules={[{ required: true, message: '请填写实例地址' }]}>
            <Input placeholder="https://gitlab.example.com" />
          </Form.Item>
          <Form.Item name="token" label="Personal Access Token" extra={connectionModal.record ? '留空表示不修改；需要 read_api 权限。' : '需要 read_api 权限，仅用于只读拉取。'}>
            <Input.Password autoComplete="new-password" placeholder={connectionModal.record ? '留空不修改' : 'glpat-...'} />
          </Form.Item>
          {connectionModal.record && (
            <Form.Item name="enabled" label="启用连接" valuePropName="checked">
              <Switch />
            </Form.Item>
          )}
        </Form>
      </Modal>

      <Modal
        open={repoModal.open}
        title={repoModal.record ? '编辑仓库绑定' : '接入 GitLab 仓库'}
        onCancel={() => setRepoModal({ open: false })}
        onOk={() => void saveRepo()}
        okText="保存"
        cancelText="取消"
        forceRender
      >
        <Form form={repoForm} layout="vertical">
          {!repoModal.record && (
            <>
              <Form.Item name="connection_id" label="GitLab 连接" rules={[{ required: true, message: '请选择连接' }]}>
                <Select options={connections.map((connection: any) => ({ value: connection.id, label: `${connection.name}（${connection.base_url}）` }))} />
              </Form.Item>
              <Form.Item name="project_path" label="项目路径或 ID" rules={[{ required: true, message: '请填写项目路径或 ID' }]} extra="例如 group/subgroup/project，或 GitLab 项目 ID。">
                <Input placeholder="group/project" />
              </Form.Item>
            </>
          )}
          <Form.Item name="name" label="仓库显示名">
            <Input maxLength={200} placeholder="留空则使用 GitLab 项目名" />
          </Form.Item>
          <Form.Item name="branch_patterns" label="同步分支" extra="留空只同步默认分支；支持 glob，例如 main、release/*、feature/**。">
            <Select mode="tags" tokenSeparators={[',', ' ']} placeholder="默认分支" />
          </Form.Item>
          <Form.Item name="sync_enabled" label="启用同步" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={ruleModal.open}
        title={ruleModal.record ? '编辑匹配规则' : '新增匹配规则'}
        onCancel={() => setRuleModal({ open: false })}
        onOk={() => void saveRule()}
        okText="保存"
        cancelText="取消"
        width={600}
        forceRender
      >
        <Form form={ruleForm} layout="vertical">
          <Form.Item name="pattern" label="用例标签名" rules={[{ required: true, message: '请填写标签名' }]} extra="打了该标签的生效用例会在每次 AI 分析时作为候选常驻补充，例如 regression、回归。">
            <Input maxLength={100} placeholder="例如：regression" />
          </Form.Item>
          <Form.Item name="module_id" label="限定模块">
            <TreeSelect
              allowClear
              showSearch
              treeNodeFilterProp="title"
              treeData={moduleTree}
              placeholder="不限模块"
            />
          </Form.Item>
          <Form.Item name="include_subtree" label="包含子模块" valuePropName="checked">
            <Switch />
          </Form.Item>
          <div className="regression-form-row">
            <Form.Item name="priority" label="优先级">
              <InputNumber min={0} max={1000} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="enabled" label="启用" valuePropName="checked">
              <Switch />
            </Form.Item>
          </div>
          <Form.Item name="note" label="备注">
            <Input maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>
      <CoverageGovernor
        projectId={project?.id ?? null}
        open={governorOpen}
        onClose={() => setGovernorOpen(false)}
        onChanged={() => { setRefreshTick((value: any) => value + 1); void reloadConfig(); }}
      />

      <Modal
        open={mappingModal}
        title="新增需求点路径映射"
        onCancel={() => setMappingModal(false)}
        onOk={() => void saveMapping()}
        confirmLoading={mappingSaving}
        okText="保存"
        cancelText="取消"
        width={600}
        forceRender
      >
        <Form form={mappingForm} layout="vertical">
          <Form.Item name="requirement_point_id" label="需求点" rules={[{ required: true, message: '请选择需求点' }]}>
            <TreeSelect
              showSearch
              treeNodeFilterProp="title"
              treeData={pointTree}
              treeDefaultExpandAll={false}
              placeholder="按需求文档分组选择需求点"
            />
          </Form.Item>
        </Form>
      </Modal>
</>
  );
}
