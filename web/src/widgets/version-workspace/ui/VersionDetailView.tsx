/** 版本工作区：成员、执行轮次、用例选择和差异比较。 */
import { Button, Tag, Space, Select, Input, Tabs, Progress, App as AntApp, Alert, Tooltip, Empty, Popconfirm } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { PlayCircleOutlined, DeleteOutlined, DiffOutlined, PlusOutlined, ImportOutlined, TeamOutlined, UserSwitchOutlined, FileWordOutlined } from '@ant-design/icons';
import { CASE_STATUS_MAP } from '../../../entities/case';
import { PageFrame, ResizableTable, GrokBall, GROK_EMOTION } from '../../../shared/ui';


import { useVersionDetail } from '../model/useVersionDetail';
import { PRIORITY_OPTIONS, RESULT_FILTER_OPTIONS, ROUND_PHASE_META } from '../model/versionDetailShared';
import { buildVersionCaseColumns } from './versionCaseColumns';
import VersionDialogs from './VersionDialogs';

export default function VersionDetailView() {
  const {
    version,
    recordMap,
    roundNameMap,
    endpointNameMap,
    message,
    cases,
    caseBodyHeight,
    rounds,
    selected,
    setSelected,
    setAddOpen,
    setCopyOpen,
    diff,
    risks,
    planReportLoading,
    versions,
    modules,
    setMembersOpen,
    memberIds,
    setAssignOpen,
    setAssignmentUserId,
    setAiDrawerOpen,
    caseQuery,
    setCaseQuery,
    caseSort,
    setCaseSort,
    casePage,
    setCasePage,
    casePageSize,
    setCasePageSize,
    id,
    user,
    canWrite,
    caseTableCardRef,
    statsRoundName,
    openRoundModal,
    openRoundEdit,
    closeRound,
    canManageVersion,
    openRiskModal,
    deleteRisk,
    exportPlanReport,
    onRemoveCases,
    openStatusImport,
    latestRound,
    runningRound,
    roundExecuted,
    roundCaseTotal,
    roundPassRate,
    compactSelectPopup,
    filteredCases,
    caseFilterActive,
    typeOptions,
    tagOptions,
    caseFixedWidth,
    caseTitleWidth,
    addOpen,
    copyOpen,
    roundModal,
    setRoundModal,
    roundName,
    setRoundName,
    roundScope,
    setRoundScope,
    roundCaseFilter,
    setRoundCaseFilter,
    roundQuickScope,
    setRoundQuickScope,
    roundPreset,
    setRoundPreset,
    roundPhase,
    setRoundPhase,
    roundGoal,
    setRoundGoal,
    roundDates,
    setRoundDates,
    roundEdit,
    setRoundEdit,
    riskModal,
    setRiskModal,
    riskEditing,
    riskForm,
    setRiskForm,
    endpointOptions,
    statusOpen,
    setStatusOpen,
    statusPreview,
    importingStatus,
    membersOpen,
    memberCandidates,
    setMemberIds,
    assignOpen,
    assignmentUserId,
    aiDrawerOpen,
    navigate,
    lastRoundHint,
    load,
    inVersionCaseIds,
    onStartRound,
    roundSubmitting,
    saveRoundEdit,
    saveRisk,
    saveMembers,
    saveAssignments,
    onCopy,
    onDiff,
    onImportStatus,
    moduleTreeData,
    roundQuickScopeOptions,
    roundFilteredCases,
    roundFilterActive,
  } = useVersionDetail();
  const columns = buildVersionCaseColumns({ navigate, recordMap, version, id, caseTitleWidth, roundNameMap, endpointNameMap });
  const dialogProps = {
    version,
    cases,
    rounds,
    selected,
    addOpen,
    setAddOpen,
    copyOpen,
    setCopyOpen,
    diff,
    roundModal,
    setRoundModal,
    roundName,
    setRoundName,
    roundScope,
    setRoundScope,
    roundCaseFilter,
    setRoundCaseFilter,
    roundQuickScope,
    setRoundQuickScope,
    roundPreset,
    setRoundPreset,
    roundPhase,
    setRoundPhase,
    roundGoal,
    setRoundGoal,
    roundDates,
    setRoundDates,
    roundEdit,
    setRoundEdit,
    riskModal,
    setRiskModal,
    riskEditing,
    riskForm,
    setRiskForm,
    endpointOptions,
    versions,
    modules,
    statusOpen,
    setStatusOpen,
    statusPreview,
    importingStatus,
    membersOpen,
    setMembersOpen,
    memberCandidates,
    memberIds,
    setMemberIds,
    assignOpen,
    setAssignOpen,
    assignmentUserId,
    setAssignmentUserId,
    aiDrawerOpen,
    setAiDrawerOpen,
    id,
    navigate,
    lastRoundHint,
    load,
    inVersionCaseIds,
    onStartRound,
    roundSubmitting,
    saveRoundEdit,
    saveRisk,
    saveMembers,
    saveAssignments,
    onCopy,
    onDiff,
    onImportStatus,
    typeOptions,
    tagOptions,
    moduleTreeData,
    roundQuickScopeOptions,
    roundFilteredCases,
    roundFilterActive
  };

  return (
    <PageFrame className="version-detail-page" title={version?.name || '版本测试'} subtitle={`用例集 ${cases.length} 条 · 负责人 ${version?.owner || '—'}`} actions={<Space className="version-detail-actions" wrap>
        {canWrite && (
            <>
              <Button icon={<ImportOutlined />} onClick={openStatusImport}>导入测试状态</Button>
              <Button icon={<DiffOutlined />} disabled={!versions.length} onClick={() => setCopyOpen(true)}>复制历史版本</Button>
              <Tooltip title="AI 助手：基于当前版本问答与检索"><Button type="primary" ghost icon={<GrokBall emotion={GROK_EMOTION.curious} size={18} lite />} aria-label="AI 助手" onClick={() => setAiDrawerOpen(true)} /></Tooltip>
              <Button icon={<PlusOutlined />} onClick={() => setAddOpen(true)}>加入用例</Button>
              {canManageVersion && <Button icon={<TeamOutlined />} onClick={() => setMembersOpen(true)}>协作成员</Button>}
              {canManageVersion && selected.length > 0 && (
                <Space.Compact>
                  <Button icon={<UserSwitchOutlined />} onClick={() => { setAssignmentUserId(memberIds.find((memberId) => memberId !== user?.id)); setAssignOpen(true); }}>分配给 {selected.length}</Button>
                  <Button danger icon={<DeleteOutlined />} onClick={onRemoveCases}>移除</Button>
                </Space.Compact>
              )}
            </>
          )}
          <Button
            type="primary"
            icon={<PlayCircleOutlined />}
            onClick={() => {
              if (!cases.length) {
                message.info('用例集为空，请先「加入用例」或「复制历史版本」');
                return;
              }
              // 已有进行中轮次时直接继续执行：筛选零命中不应拦住既有轮次的入口
              if (rounds.some((r) => r.status === 'running')) {
                window.open(`/execute/${runningRound!.id}`, '_blank');
                return;
              }
              // 已勾选用例时优先按勾选建轮次（openRoundModal 的 preset 顺序），筛选零命中不应拦住
              if (!selected.length && caseFilterActive && !filteredCases.length) {
                message.info('当前筛选没有匹配的用例，请调整筛选后再开始执行');
                return;
              }
              openRoundModal();
            }}
          >
            {rounds.some((r) => r.status === 'running')
              ? '继续执行'
              : selected.length
                ? `开始执行（已选 ${selected.length} 条）`
                : '开始执行'}
          </Button>
        </Space>}>

      <div className="version-stat-grid">
        <div className="version-stat-card is-total">
          <span className="version-stat-mark">{cases.length}</span>
          <div><div className="version-stat-label">用例总数</div><div className="version-stat-value">{cases.length}</div></div>
        </div>
        <div className="version-stat-card is-progress">
          <span className="version-stat-mark">{roundExecuted}</span>
          <div><div className="version-stat-label">最新轮次已执行{statsRoundName ? ` · ${statsRoundName}` : ''}</div><div className="version-stat-value">{roundExecuted}<small> / {roundCaseTotal}</small></div></div>
        </div>
        <div className="version-stat-card is-success">
          <span className="version-stat-mark">{roundPassRate}</span>
          <div><div className="version-stat-label">最新轮次通过率{statsRoundName ? ` · ${statsRoundName}` : ''}</div><div className="version-stat-value">{roundPassRate}<small>%</small></div></div>
        </div>
        <div className="version-stat-card is-round">
          <span className="version-stat-mark">{rounds.length}</span>
          <div><div className="version-stat-label">执行轮次</div><div className="version-stat-value">{rounds.length}</div></div>
        </div>
      </div>

      {latestRound?.status === 'running' && (
        <Alert
          type="info"
          showIcon
          className="version-round-notice"
          message={`当前执行中的「${latestRound.name}」已冻结 ${latestRound.case_count} 条用例范围`}
          description={null}
        />
      )}

      <section className="version-workspace">
      <Tabs
        className="version-workspace-tabs"
        items={[
          {
            key: 'cases',
            label: `用例集（${cases.length}）`,
            children: (
              <div className="table-card" ref={caseTableCardRef}>
                <div className="version-case-toolbar">
                  <Input.Search allowClear value={caseQuery.keyword} onChange={(event) => setCaseQuery((current) => ({ ...current, keyword: event.target.value }))} onSearch={() => undefined} placeholder="搜索编号或标题" />
                  <Select {...compactSelectPopup} allowClear value={caseQuery.module || undefined} onChange={(value) => setCaseQuery((current) => ({ ...current, module: value || '' }))} placeholder="模块" options={modules.map((module) => ({ value: String(module.id), label: module.name }))} />
                  <Select {...compactSelectPopup} allowClear value={caseQuery.priority || undefined} onChange={(value) => setCaseQuery((current) => ({ ...current, priority: value || '' }))} placeholder="优先级" options={PRIORITY_OPTIONS} />
                  <Select {...compactSelectPopup} allowClear value={caseQuery.status || undefined} onChange={(value) => setCaseQuery((current) => ({ ...current, status: value || '' }))} placeholder="状态" options={Object.entries(CASE_STATUS_MAP).map(([value, label]) => ({ value, label }))} />
                  <Select {...compactSelectPopup} allowClear value={caseQuery.latestResult || undefined} onChange={(value) => setCaseQuery((current) => ({ ...current, latestResult: value || '' }))} placeholder="最近执行" options={RESULT_FILTER_OPTIONS} />
                  <Select {...compactSelectPopup} allowClear value={caseQuery.type || undefined} onChange={(value) => setCaseQuery((current) => ({ ...current, type: value || '' }))} placeholder="类型" options={typeOptions} />
                  <Select {...compactSelectPopup} allowClear value={caseQuery.tag || undefined} onChange={(value) => setCaseQuery((current) => ({ ...current, tag: value || '' }))} placeholder="标签" options={tagOptions} />
                  <Select {...compactSelectPopup} value={caseSort} onChange={setCaseSort} options={[{ value: 'default', label: '默认顺序' }, { value: 'title', label: '按标题' }, { value: 'priority', label: '按优先级' }, { value: 'latest', label: '按最近执行' }]} />
                  <Button onClick={() => { setCaseQuery({ keyword: '', module: '', priority: '', status: '', latestResult: '', type: '', tag: '' }); setCaseSort('default'); }}>重置</Button>
                </div>
                <div className="version-case-toolbar-summary">显示 {filteredCases.length} / {cases.length} 条用例</div>
                <ResizableTable
                  shellClassName="version-case-table-shell"
                  rowKey="id"
                  size="middle"
                  dataSource={filteredCases}
                  columns={columns as any}
                  rowSelection={canManageVersion ? { selectedRowKeys: selected, onChange: (k) => setSelected(k as number[]) } : undefined}
                  scroll={{ x: caseFixedWidth + caseTitleWidth, y: caseBodyHeight }}
                  pagination={{
                    current: casePage,
                    pageSize: casePageSize,
                    showSizeChanger: true,
                    showTotal: (t) => `共 ${t} 条`,
                    onChange: (nextPage, nextPageSize) => {
                      const changedSize = nextPageSize !== casePageSize;
                      setCasePageSize(nextPageSize);
                      setCasePage(changedSize ? 1 : nextPage);
                    },
                  }}
                  locale={{ emptyText: <Empty description="用例集为空，点击「加入用例」或「复制历史版本」" style={{ padding: '40px 0' }} /> }}
                />
              </div>
            ),
          },
          {
            key: 'rounds',
            label: `执行轮次（${rounds.length}）`,
            children: (
              <div className="table-card">
                {!rounds.length ? (
                  <Empty description="暂无执行轮次" style={{ padding: 40 }} />
                ) : (
                  <ResizableTable
                    rowKey="id"
                    size="middle"
                    dataSource={rounds}
                    pagination={false}
                    columns={[
                      {
                        title: '轮次', dataIndex: 'name',
                        render: (v: string, r: any) => (
                          <div>
                            <div>{v}</div>
                            {r.goal && <div className="round-goal-line" title={r.goal}>{r.goal}</div>}
                          </div>
                        ),
                      },
                      {
                        title: '阶段', width: 120,
                        render: (_: any, r: any) => {
                          const meta = ROUND_PHASE_META[r.phase_type || ''];
                          return (
                            <Space size={4} wrap>
                              {meta ? <Tag color={meta.color}>{meta.label}</Tag> : <span className="muted">—</span>}
                              {r.scope_source === 'regression' && <Tag color="purple">变更</Tag>}
                            </Space>
                          );
                        },
                      },
                      {
                        title: '计划时间', width: 185,
                        render: (_: any, r: any) => {
                          if (!r.start_at && !r.end_at) return <span className="muted">—</span>;
                          const overdue = r.status === 'running' && r.end_at && r.end_at < dayjs().format('YYYY-MM-DD');
                          return (
                            <span className={overdue ? 'round-plan-overdue' : undefined}>
                              {r.start_at || '…'} ~ {r.end_at || '…'}
                              {overdue && <div>已超期 {dayjs().diff(dayjs(r.end_at), 'day')} 天</div>}
                            </span>
                          );
                        },
                      },
                      { title: '冻结范围', dataIndex: 'case_count', width: 95, render: (value: number) => <span className="mono">{value} 条</span> },
                      { title: '创建人', dataIndex: 'created_by', width: 120, render: (v: string) => v || '—' },
                      { title: '创建时间', dataIndex: 'created_at', width: 150, render: (v: string) => v?.slice(0, 16) || '—' },
                      { title: '状态', dataIndex: 'status', width: 100, render: (v: string) => <Tag color={v === 'running' ? 'processing' : 'default'}>{v === 'running' ? '进行中' : '已关闭'}</Tag> },
                      {
                        title: '完成度', width: 170,
                        render: (_: any, r: any) => {
                          const total = r.case_count || 0;
                          const percent = total ? Math.round(((r.exec_count || 0) / total) * 100) : 0;
                          return <Space size={8}><Progress percent={percent} size="small" style={{ width: 90 }} /><span className="mono muted">{r.exec_count || 0}/{total}</span></Space>;
                        },
                      },
                      {
                        title: '结果统计', width: 300,
                        render: (_: any, r: any) => {
                          const pass = r.pass_count || 0;
                          const fail = r.fail_count || 0;
                          const blocked = r.blocked_count || 0;
                          const skipped = r.skipped_count || 0;
                          return (
                            <Space size={8} style={{ fontSize: 13 }}>
                              <span><span style={{ color: '#2e8b57' }}>通过 {pass}</span></span>
                              <span><span style={{ color: '#c0392b' }}>失败 {fail}</span></span>
                              <span><span style={{ color: '#d98e32' }}>阻塞 {blocked}</span></span>
                              <span className="muted">跳过 {skipped}</span>
                            </Space>
                          );
                        },
                      },
                      {
                        title: '', width: 176,
                        render: (_: any, r: any) => (
                          <Space size={4}>
                            <Button size="small" type="link" onClick={() => window.open(`/execute/${r.id}`, '_blank')}>
                              {r.status === 'running' ? '继续执行' : '查看'}
                            </Button>
                            {canWrite && <Button size="small" type="link" onClick={() => openRoundEdit(r)}>编辑</Button>}
                            {canWrite && r.status === 'running' && (
                              <Button size="small" type="link" onClick={() => void closeRound(r)}>关闭</Button>
                            )}
                          </Space>
                        ),
                      },
                    ]}
                  />
                )}
              </div>
            ),
          },
          {
            key: 'risks',
            label: `风险登记（${risks.length}）`,
            children: (
              <div className="table-card">
                <div className="version-case-toolbar">
                  <Button icon={<PlusOutlined />} disabled={!canManageVersion} onClick={() => openRiskModal()}>登记风险</Button>
                  <Button icon={<FileWordOutlined />} loading={planReportLoading} onClick={() => void exportPlanReport()}>导出计划报告</Button>
                </div>
                {!risks.length ? (
                  <Empty description="暂无登记风险" style={{ padding: 40 }} />
                ) : (
                  <ResizableTable
                    rowKey="id"
                    size="middle"
                    dataSource={risks}
                    pagination={false}
                    columns={[
                      {
                        title: '风险', dataIndex: 'title',
                        render: (v: string, r: any) => (
                          <div>
                            <div>{v}</div>
                            {r.mitigation && <div className="round-goal-line" title={r.mitigation}>应对：{r.mitigation}</div>}
                          </div>
                        ),
                      },
                      { title: '级别', dataIndex: 'level', width: 80, render: (v: string) => <Tag color={v === 'high' ? 'red' : v === 'medium' ? 'orange' : 'blue'}>{v === 'high' ? '高' : v === 'medium' ? '中' : '低'}</Tag> },
                      { title: '状态', dataIndex: 'status', width: 90, render: (v: string) => <Tag color={v === 'open' ? 'gold' : v === 'mitigated' ? 'green' : 'default'}>{v === 'open' ? '待应对' : v === 'mitigated' ? '已缓解' : '已关闭'}</Tag> },
                      { title: '负责人', dataIndex: 'owner', width: 100, render: (v: string) => v || '—' },
                      { title: '更新时间', dataIndex: 'updated_at', width: 150, render: (v: string) => v?.slice(0, 16) || '—' },
                      ...(canManageVersion ? [{
                        title: '', width: 120,
                        render: (_: any, r: any) => (
                          <Space size={4}>
                            <Button size="small" type="link" onClick={() => openRiskModal(r)}>编辑</Button>
                            <Popconfirm title="确定删除该风险？" okText="删除" onConfirm={() => void deleteRisk(r)}>
                              <Button size="small" type="link" danger>删除</Button>
                            </Popconfirm>
                          </Space>
                        ),
                      }] : []),
                    ]}
                  />
                )}
              </div>
            ),
          },
        ]}
      />
      </section>

      <VersionDialogs {...dialogProps} />
    </PageFrame>

  );
}
