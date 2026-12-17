/** 版本工作区：成员、执行轮次、用例选择和差异比较。 */
import { Button, Tag, Space, Modal, Select, TreeSelect, Input, App as AntApp, Alert, Empty, DatePicker, InputNumber, Segmented } from 'antd';
import { CopyOutlined, DiffOutlined } from '@ant-design/icons';
import { ResizableTable } from '../../../shared/ui';

import { AiCaseParseDrawer } from '../../../features/ai';
import { VersionCasePicker } from '../../../features/case-picker';

import { PRIORITY_OPTIONS, RESULT_FILTER_OPTIONS, ROUND_PHASE_OPTIONS, EMPTY_ROUND_FILTER, type RoundQuickScope } from '../model/versionDetailShared';

export default function VersionDialogs(props: any) {
  const {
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
    roundFilterActive,
  } = props;
  return (
<>
<Modal title="协作成员" open={membersOpen} onCancel={() => setMembersOpen(false)} onOk={() => void saveMembers()} okText="保存成员">
        <Select
          mode="multiple"
          value={memberIds}
          onChange={setMemberIds}
          style={{ width: '100%' }}
          optionFilterProp="label"
          options={memberCandidates.map((item: any) => ({ value: item.user_id, label: `${item.display_name || item.username}（${item.username}）` }))}
        />
      </Modal>

      <Modal title={`分配 ${selected.length} 条用例`} open={assignOpen} onCancel={() => setAssignOpen(false)} onOk={() => void saveAssignments()} okText="确认分配" okButtonProps={{ disabled: !assignmentUserId }}>
        <div className="muted" style={{ marginBottom: 12 }}>执行人员只能提交分配给自己的用例，版本创建者和管理员可以处理全部用例。</div>
        <Select
          value={assignmentUserId}
          onChange={setAssignmentUserId}
          style={{ width: '100%' }}
          placeholder="选择协作成员"
          options={memberCandidates.filter((item: any) => memberIds.includes(item.user_id)).map((item: any) => ({ value: item.user_id, label: item.display_name || item.username }))}
        />
      </Modal>

      <VersionCasePicker
        open={addOpen}
        projectId={version?.project_id}
        versionId={Number(id)}
        modules={modules}
        endpoints={endpointOptions}
        inVersionIds={inVersionCaseIds}
        onClose={() => setAddOpen(false)}
        onAdded={load}
      />

      <Modal title="复制历史版本用例集" open={copyOpen} onCancel={() => setCopyOpen(false)} footer={null}>
        <Space direction="vertical" style={{ width: '100%' }}>
          {versions.map((v: any) => (
            <div key={v.id} className="card-panel" style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>
                <b>{v.name}</b>
                <span className="muted" style={{ marginLeft: 8, fontSize: 13 }}>{v.case_count} 条用例</span>
              </span>
              <Space>
                <Button size="small" icon={<CopyOutlined />} onClick={() => onCopy(v.id)}>复制到当前版本</Button>
                <Button size="small" icon={<DiffOutlined />} onClick={() => onDiff(v.id)}>查看差异</Button>
              </Space>
            </div>
          ))}
          {!versions.length && <Empty description="没有可复制的历史版本" />}
        </Space>
        {diff && (
          <div style={{ marginTop: 16 }}>
            <Alert
              type="info"
              showIcon
              message={`与对比版本差异：新增 ${diff.added_count} 条，移除 ${diff.removed_count} 条`}
              style={{ marginBottom: 8 }}
            />
            <ResizableTable
              size="small"
              rowKey="id"
              pagination={{ pageSize: 6 }}
              dataSource={[
                ...diff.added.map((c: any) => ({ ...c, diff: 'added' })),
                ...diff.removed.map((c: any) => ({ ...c, diff: 'removed' })),
              ]}
              columns={[
                {
                  title: '变更', dataIndex: 'diff', width: 80,
                  render: (v: string) => <Tag color={v === 'added' ? 'green' : 'red'}>{v === 'added' ? '新增' : '移除'}</Tag>,
                },
    { title: '标题', dataIndex: 'title', ellipsis: true, render: (v: string, r: any) => <a onClick={() => navigate(`/cases/${r.id}`)}>{v}</a> },
                { title: '模块', dataIndex: 'module_name', width: 120 },
                { title: '优先级', dataIndex: 'priority', width: 80 },
              ]}
            />
          </div>
        )}
      </Modal>

      <Modal
        title="开始执行"
        open={roundModal}
        onCancel={() => { setRoundModal(false); setRoundPreset(null); }}
        onOk={onStartRound}
        okText={`开始执行（${roundFilteredCases.length} 条）`}
        confirmLoading={roundSubmitting}
        okButtonProps={{ disabled: !roundFilteredCases.length || roundSubmitting }}
      >
        <p className="muted" style={{ fontSize: 13, marginBottom: 12 }}>
          将创建一个新的执行轮次（默认「第 {rounds.length + 1} 轮」），随后进入专注执行模式。轮次会冻结此刻所选的用例与端范围，之后编辑用例集不影响本轮。
          筛选项「最近执行」按本版本跨轮次统计：未执行 = 本版本从未执行过。
        </p>
        <Input value={roundName} onChange={(e: any) => setRoundName(e.target.value)} placeholder={`轮次名称，默认「第 ${rounds.length + 1} 轮」`} />
        <div className="round-plan-grid" style={{ marginTop: 12 }}>
          <div>
            <div className="round-scope-label"><span>测试阶段</span></div>
            <Select allowClear style={{ width: '100%' }} placeholder="选择阶段"
              value={roundPhase} onChange={setRoundPhase} options={ROUND_PHASE_OPTIONS} />
          </div>
          <div>
            <div className="round-scope-label"><span>计划时间</span><span>超出结束日期会标记超期</span></div>
            <DatePicker.RangePicker style={{ width: '100%' }} value={roundDates}
              onChange={setRoundDates} allowEmpty={[true, true]} />
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <div className="round-scope-label"><span>测试目标</span></div>
          <Input.TextArea value={roundGoal} onChange={(e: any) => setRoundGoal(e.target.value)}
            placeholder="本轮要验证什么，如：核心下单链路达到可发布标准" autoSize={{ minRows: 1, maxRows: 3 }} />
        </div>
        <div style={{ marginTop: 12 }}>
          <div className="round-scope-label"><span>测试范围（端）</span><span>留空 = 覆盖全部端</span></div>
          <Select mode="multiple" allowClear maxTagCount="responsive" style={{ width: '100%' }} placeholder="选择本轮要覆盖的端"
            value={roundScope} onChange={setRoundScope}
            options={endpointOptions.map((e: any) => ({ value: e.id, label: e.name }))} />
        </div>
        <div style={{ marginTop: 12 }}>
          <div className="round-scope-label">
            <span>用例范围</span>
            <span>{roundPreset ? `留空 = 沿用带入的 ${roundPreset.ids.length} 条` : `留空 = 纳入全部 ${cases.length} 条用例`}</span>
          </div>
          {roundPreset && (
            <div className="round-scope-preset">
              <span>
                范围来自{roundPreset.source === 'selection' ? '页面勾选' : '页面筛选'}，共 <b>{roundPreset.ids.length}</b> 条
              </span>
              <Button type="link" size="small" onClick={() => setRoundPreset(null)}>改用全部用例</Button>
            </div>
          )}
          <div className="round-quick-scope">
            <div className="round-scope-label">
              <span>快捷范围</span>
              <span>{lastRoundHint}</span>
            </div>
            <Segmented
              block
              value={roundQuickScope}
              onChange={(value) => setRoundQuickScope(value as RoundQuickScope)}
              options={roundQuickScopeOptions}
            />
          </div>
          <div className="round-case-filter-grid">
            <Input allowClear className="round-filter-span2" placeholder="搜索编号或标题"
              value={roundCaseFilter.keyword}
              onChange={(e: any) => setRoundCaseFilter((current: any) => ({ ...current, keyword: e.target.value }))} />
            <TreeSelect
              allowClear treeCheckable treeDefaultExpandAll maxTagCount="responsive"
              showCheckedStrategy={TreeSelect.SHOW_ALL}
              treeNodeFilterProp="title"
              dropdownStyle={{ maxWidth: 320 }}
              placeholder="模块（勾选父级含子级）"
              value={roundCaseFilter.moduleIds}
              onChange={(value) => setRoundCaseFilter((current: any) => ({ ...current, moduleIds: value || [] }))}
              treeData={moduleTreeData}
            />
            <Select mode="multiple" allowClear maxTagCount="responsive" placeholder="优先级"
              options={PRIORITY_OPTIONS}
              value={roundCaseFilter.priorities}
              onChange={(value) => setRoundCaseFilter((current: any) => ({ ...current, priorities: value || [] }))} />
            <Select mode="multiple" allowClear maxTagCount="responsive" placeholder="最近执行"
              options={RESULT_FILTER_OPTIONS}
              value={roundCaseFilter.latestResults}
              onChange={(value) => setRoundCaseFilter((current: any) => ({ ...current, latestResults: value || [] }))} />
            <Select mode="multiple" allowClear maxTagCount="responsive" placeholder="类型"
              options={typeOptions}
              value={roundCaseFilter.types}
              onChange={(value) => setRoundCaseFilter((current: any) => ({ ...current, types: value || [] }))} />
            <Select mode="multiple" allowClear maxTagCount="responsive" placeholder="标签"
              options={tagOptions}
              value={roundCaseFilter.tags}
              onChange={(value) => setRoundCaseFilter((current: any) => ({ ...current, tags: value || [] }))} />
          </div>
          <div className={`round-case-preview${roundFilteredCases.length ? '' : ' is-empty'}${roundFilteredCases.length === cases.length ? ' is-full' : ''}`}>
            {roundFilteredCases.length
              ? (
                <span>
                  将冻结 <b>{roundFilteredCases.length}</b> 条用例
                  {roundFilteredCases.length === cases.length ? '（版本全部用例）' : `（版本共 ${cases.length} 条）`}
                </span>
              )
              : <span>没有符合条件的用例，请调整筛选</span>}
            {roundFilterActive && (
              <Button type="link" size="small" className="round-filter-clear" onClick={() => { setRoundCaseFilter(EMPTY_ROUND_FILTER); setRoundQuickScope('all'); }}>清空筛选</Button>
            )}
          </div>
        </div>
      </Modal>

      <Modal
        title={roundEdit ? `编辑轮次计划 · ${roundEdit.name}` : '编辑轮次计划'}
        open={Boolean(roundEdit)}
        onCancel={() => setRoundEdit(null)}
        onOk={() => void saveRoundEdit()}
        okText="保存"
      >
        {roundEdit && (
          <div>
            <div className="round-plan-grid">
              <div>
                <div className="round-scope-label"><span>测试阶段</span></div>
                <Select allowClear style={{ width: '100%' }} placeholder="选择阶段"
                  value={roundEdit.phase} onChange={(value) => setRoundEdit({ ...roundEdit, phase: value })}
                  options={ROUND_PHASE_OPTIONS} />
              </div>
              <div>
                <div className="round-scope-label"><span>计划时间</span><span>超出结束日期会标记超期</span></div>
                <DatePicker.RangePicker style={{ width: '100%' }} value={roundEdit.dates}
                  onChange={(value) => setRoundEdit({ ...roundEdit, dates: value })} allowEmpty={[true, true]} />
              </div>
            </div>
            <div style={{ marginTop: 12 }}>
              <div className="round-scope-label"><span>测试目标</span></div>
              <Input.TextArea value={roundEdit.goal} onChange={(e: any) => setRoundEdit({ ...roundEdit, goal: e.target.value })}
                placeholder="本轮要验证什么，如：核心下单链路达到可发布标准" autoSize={{ minRows: 1, maxRows: 3 }} />
            </div>
            <div style={{ marginTop: 12 }}>
              <div className="round-scope-label"><span>准出准则</span><span>关闭轮次时校验；留空 = 不设闸</span></div>
              <div className="round-criteria-grid">
                <div>
                  <div className="round-criteria-label">执行率 ≥</div>
                  <InputNumber style={{ width: '100%' }} min={0} max={100} precision={0} addonAfter="%"
                    placeholder="默认 100" value={roundEdit.criteria.min_exec_rate}
                    onChange={(value) => setRoundEdit({ ...roundEdit, criteria: { ...roundEdit.criteria, min_exec_rate: value } })} />
                </div>
                <div>
                  <div className="round-criteria-label">开放 P0 ≤</div>
                  <InputNumber style={{ width: '100%' }} min={0} precision={0}
                    placeholder="默认 0" value={roundEdit.criteria.max_open_p0}
                    onChange={(value) => setRoundEdit({ ...roundEdit, criteria: { ...roundEdit.criteria, max_open_p0: value } })} />
                </div>
                <div>
                  <div className="round-criteria-label">开放 P1 ≤</div>
                  <InputNumber style={{ width: '100%' }} min={0} precision={0}
                    placeholder="默认 0" value={roundEdit.criteria.max_open_p1}
                    onChange={(value) => setRoundEdit({ ...roundEdit, criteria: { ...roundEdit.criteria, max_open_p1: value } })} />
                </div>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        title={riskEditing ? '编辑风险' : '登记风险'}
        open={riskModal}
        onCancel={() => setRiskModal(false)}
        onOk={() => void saveRisk()}
        okText="保存"
      >
        <div style={{ display: 'grid', gap: 12 }}>
          <div>
            <div className="round-scope-label"><span>风险描述</span></div>
            <Input.TextArea value={riskForm.title} onChange={(e: any) => setRiskForm({ ...riskForm, title: e.target.value })}
              placeholder="如：支付服务联调环境不稳定，可能阻塞核心链路执行" autoSize={{ minRows: 1, maxRows: 3 }} />
          </div>
          <div className="round-plan-grid">
            <div>
              <div className="round-scope-label"><span>级别</span></div>
              <Select style={{ width: '100%' }} value={riskForm.level} onChange={(value) => setRiskForm({ ...riskForm, level: value })}
                options={[{ value: 'high', label: '高' }, { value: 'medium', label: '中' }, { value: 'low', label: '低' }]} />
            </div>
            <div>
              <div className="round-scope-label"><span>状态</span></div>
              <Select style={{ width: '100%' }} value={riskForm.status} onChange={(value) => setRiskForm({ ...riskForm, status: value })}
                options={[{ value: 'open', label: '待应对' }, { value: 'mitigated', label: '已缓解' }, { value: 'closed', label: '已关闭' }]} />
            </div>
          </div>
          <div>
            <div className="round-scope-label"><span>负责人</span></div>
            <Input value={riskForm.owner} onChange={(e: any) => setRiskForm({ ...riskForm, owner: e.target.value })} placeholder="风险跟进人" />
          </div>
          <div>
            <div className="round-scope-label"><span>应对措施</span></div>
            <Input.TextArea value={riskForm.mitigation} onChange={(e: any) => setRiskForm({ ...riskForm, mitigation: e.target.value })}
              placeholder="如：提前准备独立 mock 环境，联调窗口前完成部署" autoSize={{ minRows: 1, maxRows: 3 }} />
          </div>
        </div>
      </Modal>

      <Modal title="导入存量测试状态" open={statusOpen} onCancel={() => setStatusOpen(false)} width={520}
        okText="确认导入" confirmLoading={importingStatus} onOk={onImportStatus}>
        {statusPreview && (
          <div>
            <Alert type="info" showIcon style={{ marginBottom: 12 }}
              message={`项目中共有 ${statusPreview.total} 条用例带导入的测试状态`} />
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <Tag color="green" style={{ fontSize: 13, padding: '4px 12px' }}>通过 {statusPreview.stats.passed}</Tag>
              <Tag color="red" style={{ fontSize: 13, padding: '4px 12px' }}>失败 {statusPreview.stats.failed}</Tag>
              <Tag color="orange" style={{ fontSize: 13, padding: '4px 12px' }}>阻塞 {statusPreview.stats.blocked}</Tag>
              <Tag style={{ fontSize: 13, padding: '4px 12px' }}>跳过 {statusPreview.stats.skipped}</Tag>
              {statusPreview.stats.unrecognized > 0 && (
                <Tag color="default" style={{ fontSize: 13, padding: '4px 12px' }}>未识别 {statusPreview.stats.unrecognized}</Tag>
              )}
            </div>
            <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>
              将创建一个「导入测试状态」轮次，为上述用例生成执行记录（失败用例备注带入导入的实际结果），并计入本版本统计。
            </p>
          </div>
        )}
      </Modal>

      {/* AI 助手抽屉：版本上下文随对话注入，筛选/分析诉求直接对话完成 */}
      <AiCaseParseDrawer
        projectId={version?.project_id || 0}
        open={aiDrawerOpen}
        onClose={() => setAiDrawerOpen(false)}
        getPageContext={() => ({
          page: 'version_detail',
          version_id: Number(id),
          version_name: version?.name,
          case_count: cases.length,
          case_ids: cases.slice(0, 100).map((row: any) => row.id),
        })}
      />
</>
  );
}
