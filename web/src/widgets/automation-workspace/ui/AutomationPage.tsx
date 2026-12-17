/**
 * 自动化测试工作台：左侧场景列表（含批量勾选），右侧「编辑 / 版本历史 / 关联用例 / 运行记录」四页签。
 * 场景三格式：steps（步骤编排）/ script（Playwright 脚本）/ api（接口流程 JSON）。
 * 批量与单独执行走同一 POST /automation/runs，运行事实在「运行中心」抽屉实时轮询。
 */
import { useEffect, useMemo, useState } from 'react';
import { App as AntApp, Alert, Button, Card, Checkbox, Empty, Input, Modal, Segmented, Select, Space, Table, Tabs, Tag, Tooltip } from 'antd';
import {
  ClockCircleOutlined, DiffOutlined, EyeOutlined, FormatPainterOutlined, InboxOutlined, PlayCircleOutlined,
  PlusOutlined, RollbackOutlined, SaveOutlined, ThunderboltOutlined, UndoOutlined,
} from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import { GrokBall, GROK_EMOTION, DangerConfirm, ScriptEditor } from '../../../shared/ui';

import { ApiFlowEditor, StepsEditor } from '../../../features/automation-scenario';
import type { ScenarioStep } from '../../../features/automation-scenario';

import { BatchRunModal, RunCenterDrawer } from '../../../features/automation-run';
import { ScenarioCasesTab, ScenarioRunsTab, ScenarioVersionsTab } from './ScenarioDetailTabs';
import CreateFormatCards from './CreateFormatCards';

import { ScheduleDrawer } from '../../../features/automation-schedule';
import { addAutomationScenarioCase, createAutomationScenario, getAutomationScenario, getAutomationScenarioRevision, listAutomationEnvironments, listAutomationScenarioCases, listAutomationScenarioRevisions, listAutomationScenarioRuns, listAutomationScenarios, previewAutomationScenario, removeAutomationScenarioCase, searchLinkableCases, startAutomationRuns, updateAutomationScenario } from '../../../entities/automation';
import { useStore } from '../../../entities/session';
import { AiCaseParseDrawer } from '../../../features/ai';
import { diffLines } from '../../../shared/lib/textDiff';

import {
  API_TEMPLATE,
  FORMAT_LABEL,
  FORMAT_TAG_COLOR,
  parseStepsSource,
  SCRIPT_TEMPLATE,
  STEPS_TEMPLATE,
  stringifyStepsSource,
  type LinkedCase,
  type RevisionRow,
  type RunOutcome,
  type ScenarioFormat,
  type ScenarioListItem,
} from '../lib/scenarioSource';

export default function Automation() {
  const { project, user } = useStore();
  const { message, modal } = AntApp.useApp();
  const [searchParams, setSearchParams] = useSearchParams();

  const [scenarios, setScenarios] = useState<ScenarioListItem[]>([]);
  const [keyword, setKeyword] = useState('');
  const [formatFilter, setFormatFilter] = useState<'all' | ScenarioFormat>('all');
  const [statusFilter, setStatusFilter] = useState<'active' | 'retired'>('active');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [selected, setSelected] = useState<(ScenarioListItem & { source?: string; description?: string; timeout_ms?: number }) | null>(null);
  const [creating, setCreating] = useState(false);
  const [createFormat, setCreateFormat] = useState<ScenarioFormat | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [source, setSource] = useState('');
  const [baseline, setBaseline] = useState({ name: '', description: '', source: '' });
  const [activeTab, setActiveTab] = useState('edit');
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [runOutcome, setRunOutcome] = useState<RunOutcome | null>(null);
  const [environments, setEnvironments] = useState<Array<{ name: string; base_url: string }>>([]);
  const [runEnv, setRunEnv] = useState<string | undefined>();
  const [revisions, setRevisions] = useState<RevisionRow[] | null>(null);
  const [linkedCases, setLinkedCases] = useState<LinkedCase[] | null>(null);
  const [caseLinkKeyword, setCaseLinkKeyword] = useState('');
  const [caseSearchResults, setCaseSearchResults] = useState<Array<{ id: number; title: string; priority: string }> | null>(null);
  const [runsData, setRunsData] = useState<{ rows: Array<{ id: number; run_id: number; result: string | null; status: string; duration_ms: number; error_message: string | null; finished_at: string | null; revision_no: number | null; trigger_type: string; schedule_id?: number | null; creator_name: string | null }>; summary: { total: number; passed: number } } | null>(null);
  const [viewing, setViewing] = useState<{ version_no: number; source: string } | null>(null);
  const [diffPair, setDiffPair] = useState<[number | undefined, number | undefined]>([undefined, undefined]);
  const [diffResult, setDiffResult] = useState<{ a: number; b: number; lines: ReturnType<typeof diffLines> } | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [runCenterOpen, setRunCenterOpen] = useState(false);
  const [runCenterRunId, setRunCenterRunId] = useState<number | null>(null);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);

  // 写权限客户端预判（服务端 requireRole 兜底）：只读访客不展示定时任务管理入口
  const canWrite = ['admin', 'member'].includes(user?.role || '');

  const dirty = name !== baseline.name || description !== baseline.description || source !== baseline.source;
  const currentFormat: ScenarioFormat = selected?.format || createFormat || 'steps';
  const steps = useMemo<ScenarioStep[]>(() => (currentFormat === 'steps' ? parseStepsSource(source) : []), [currentFormat, source]);

  const load = async () => {
    if (!project?.id) return;
    const { data } = await listAutomationScenarios(project.id, {
      keyword: keyword || undefined,
      format: formatFilter === 'all' ? undefined : formatFilter,
      status: statusFilter,
    });
    setScenarios(data || []);
  };
  useEffect(() => { void load(); }, [project?.id, keyword, formatFilter, statusFilter]);

  useEffect(() => {
    if (!project?.id) return;
    // 环境列表失败必须可见：静默吞掉会让用户误以为项目没配环境
    listAutomationEnvironments(project.id)
      .then(({ data }) => setEnvironments(data || []))
      .catch(() => message.error('自动化环境列表加载失败'));
  }, [project?.id, message]);

  // 通知深链 ?run_id=N：进入页面即打开运行中心定位该次运行
  useEffect(() => {
    const runId = Number(searchParams.get('run_id'));
    if (runId > 0) {
      setRunCenterRunId(runId);
      setRunCenterOpen(true);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  // 有未保存修改时拦截页面关闭/刷新
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);

  const confirmDiscard = (next: () => void) => {
    if (!dirty) { next(); return; }
    modal.confirm({ title: '有未保存的修改', content: '离开将丢失当前编辑内容', okText: '丢弃修改', cancelText: '留在本页', onOk: next });
  };

  const resetWorkbench = () => {
    setRunOutcome(null); setViewing(null); setRevisions(null); setLinkedCases(null); setRunsData(null); setActiveTab('edit');
  };

  const openScenario = (scenario: ScenarioListItem) => {
    if (selected?.id === scenario.id && !creating) return;
    confirmDiscard(() => {
      void (async () => {
        const { data } = await getAutomationScenario(scenario.id);
        setSelected({ ...scenario, ...data });
        setName(data.name); setDescription(data.description || ''); setSource(data.source || '');
        setBaseline({ name: data.name, description: data.description || '', source: data.source || '' });
        setCreating(false); setCreateFormat(null);
        resetWorkbench();
      })();
    });
  };

  const startCreate = () => confirmDiscard(() => {
    setSelected(null); setCreating(true); setCreateFormat(null);
    setName('新自动化场景'); setDescription(''); setSource(SCRIPT_TEMPLATE);
    setBaseline({ name: '新自动化场景', description: '', source: SCRIPT_TEMPLATE });
    resetWorkbench();
  });

  const chooseCreateFormat = (format: ScenarioFormat) => {
    const template = format === 'steps' ? stringifyStepsSource(STEPS_TEMPLATE) : format === 'script' ? SCRIPT_TEMPLATE : API_TEMPLATE;
    setCreateFormat(format); setSource(template);
    setBaseline({ name, description, source: template });
  };

  const save = async () => {
    if (!project?.id) return;
    if (!name.trim()) { message.warning('请填写场景名称'); return; }
    setSaving(true);
    try {
      if (selected) {
        const { data } = await updateAutomationScenario(selected.id, { name, description, source, timeout_ms: selected.timeout_ms });
        setSelected((prev) => (prev ? { ...prev, ...data } : data));
        setSource(data.source || source);
        setBaseline({ name: data.name, description: data.description || '', source: data.source || source });
      } else {
        const { data } = await createAutomationScenario({ project_id: project.id, name, description, format: createFormat || 'steps', source });
        await load();
        const { data: detail } = await getAutomationScenario(data.id);
        setSelected({ ...detail });
        setName(detail.name); setDescription(detail.description || ''); setSource(detail.source || '');
        setBaseline({ name: detail.name, description: detail.description || '', source: detail.source || '' });
        setCreating(false); setCreateFormat(null);
      }
      message.success('已保存为新版本');
      setViewing(null); setRevisions(null);
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally { setSaving(false); }
  };

  /** 试运行（不入库）：以编辑器当前内容即时反馈。 */
  const previewRun = async () => {
    if (!selected && !creating) { message.info('请先保存场景后再试运行'); return; }
    setRunning(true);
    try {
      const { data } = await previewAutomationScenario(selected!.id, { source, environment: runEnv || undefined });
      setRunOutcome(data);
    } catch (error: any) { }
    finally { setRunning(false); }
  };

  /** 正式执行（入库）：单场景走 POST /runs 单条，完成后打开运行中心。 */
  const executeOnce = async () => {
    if (!selected) { message.info('请先保存场景后再执行'); return; }
    try {
      const { data } = await startAutomationRuns({ project_id: project!.id, scenario_ids: [selected.id], environment: runEnv || undefined });
      message.success(`已提交运行 #${data.id}（共 ${data.total_count} 个场景）`);
      setRunCenterRunId(data.id);
      setRunCenterOpen(true);
      await load();
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    }
  };

  const formatJson = () => {
    try { setSource(JSON.stringify(JSON.parse(source), null, 2)); } catch (error: any) { message.error(`JSON 无效：${error.message}`); }
  };

  const toggleStatus = async (scenario: ScenarioListItem) => {
    const next = scenario.status === 'active' ? 'retired' : 'active';
    await updateAutomationScenario(scenario.id, { status: next });
    message.success(next === 'retired' ? '场景已归档，可在「归档」筛选中恢复' : '场景已恢复');
    await load();
  };

  const onTabChange = (key: string) => {
    setActiveTab(key);
    if (!selected) return;
    if (key === 'versions' && !revisions) {
      listAutomationScenarioRevisions(selected.id).then(({ data }) => {
        setRevisions(data);
        setDiffPair([data[1]?.id, data[0]?.id]);
      }).catch(() => setRevisions([]));
    }
    if (key === 'cases' && !linkedCases) {
      listAutomationScenarioCases(selected.id).then(({ data }) => setLinkedCases(data)).catch(() => setLinkedCases([]));
    }
    if (key === 'runs' && !runsData) {
      listAutomationScenarioRuns(selected.id).then(({ data }) => setRunsData(data)).catch(() => setRunsData({ rows: [], summary: { total: 0, passed: 0 } }));
    }
  };

  const viewRevision = async (revision: RevisionRow) => {
    if (!selected) return;
    const { data } = await getAutomationScenarioRevision(selected.id, revision.id);
    setViewing({ version_no: data.version_no, source: data.source });
    setActiveTab('edit');
  };

  const rollbackRevision = async (revision: RevisionRow) => {
    if (!selected) return;
    const { data } = await getAutomationScenarioRevision(selected.id, revision.id);
    setSource(data.source); setViewing(null); setActiveTab('edit');
    message.info(`已载入 v${data.version_no} 内容，保存后将成为新版本`);
  };

  const runDiff = async () => {
    if (!selected || !diffPair[0] || !diffPair[1] || diffPair[0] === diffPair[1]) { message.warning('请选择两个不同的版本'); return; }
    const [a, b] = await Promise.all(diffPair.map((id) => getAutomationScenarioRevision(selected.id, id as number).then(({ data }) => data)));
    setDiffResult({ a: a.version_no, b: b.version_no, lines: diffLines(String(a.source).split('\n'), String(b.source).split('\n')) });
  };

  const unlinkCase = async (caseId: number) => {
    if (!selected) return;
    await removeAutomationScenarioCase(selected.id, caseId);
    message.success('已移除关联');
    listAutomationScenarioCases(selected.id)
      .then(({ data }) => setLinkedCases(data))
      .catch(() => message.error('关联用例列表刷新失败'));
  };

  const searchCases = (keyword: string) => {
    setCaseLinkKeyword(keyword);
    if (!project?.id || !keyword.trim()) { setCaseSearchResults(null); return; }
    searchLinkableCases(project.id, keyword)
      .then(({ data }) => setCaseSearchResults((data?.cases || data || []).slice(0, 8)))
      .catch(() => setCaseSearchResults([]));
  };

  const linkCase = async (caseId: number) => {
    if (!selected) return;
    await addAutomationScenarioCase(selected.id, caseId);
    message.success('已关联用例');
    listAutomationScenarioCases(selected.id)
      .then(({ data }) => setLinkedCases(data))
      .catch(() => message.error('关联用例列表刷新失败'));
  };

  const visibleScenarios = useMemo(
    () => scenarios.filter((scenario) => (statusFilter === 'retired' ? scenario.status === 'retired' : scenario.status === 'active')),
    [scenarios, statusFilter],
  );
  // 批量执行只包含当前列表里仍可见的勾选项：已归档/被筛选隐藏的场景不再计数，避免「已选 N」与实际提交数不一致；
  // 勾选框只出现在可见 active 行上，勾选态直接判 selectedIds 即与 checkedScenarios 一致
  const checkedScenarios = useMemo(
    () => visibleScenarios.filter((scenario) => selectedIds.includes(scenario.id)),
    [visibleScenarios, selectedIds],
  );
  const revisionOptions = useMemo(() => (revisions || []).map((rev) => ({ value: rev.id, label: `v${rev.version_no} · ${(rev.created_at || '').slice(0, 16)}` })), [revisions]);
  const diffChanged = diffResult ? diffResult.lines.filter((line) => line.type !== 'same').length : 0;

  // 运行终态后由 RunCenterDrawer 触发：只刷新列表，保持当前选中与页签（避免闭包过期跳回默认项）
  const refreshAfterRun = () => { void load(); };

  if (!project) return <Empty description="请先选择项目" />;

  const renderEditor = () => {
    if (creating && !createFormat) {
      return <CreateFormatCards onChoose={chooseCreateFormat} />;
    }

    const editorBody = viewing ? (
      <ScriptEditor value={viewing.source} readOnly />
    ) : currentFormat === 'steps' ? (
      <StepsEditor steps={steps} onChange={(next) => setSource(stringifyStepsSource(next))} />
    ) : currentFormat === 'api' ? (
      // api 格式：可视化编排为主、源码模式兜底（编辑器内部切换，引擎契约零改动）
      <ApiFlowEditor source={source} onChange={setSource} projectId={project?.id} />
    ) : (
      <ScriptEditor value={source} onChange={setSource} ariaLabel="场景源码" />
    );
    return (
      <>
        {viewing && (
          <Alert
            className="automation-view-banner"
            type="info"
            showIcon
            message={`正在查看历史版本 v${viewing.version_no}（只读）`}
            action={
              <Space>
                <Button size="small" onClick={() => { setSource(viewing.source); setViewing(null); }}>载入到编辑器</Button>
                <Button size="small" type="text" onClick={() => setViewing(null)}>退出查看</Button>
              </Space>
            }
          />
        )}
        {editorBody}
        {currentFormat === 'steps' && !viewing && (
          <div className="muted automation-editor-hint">
            步骤说明：地址类取值支持 {'{{BASE_URL}}'} 等环境变量插值；断言失败、元素不存在都会留下截图证据；整段步骤在保存时可再校验。
          </div>
        )}
        {currentFormat === 'script' && !viewing && (
          <div className="muted automation-editor-hint">
            可用上下文：page（Playwright 页面）· variables.*（环境变量，含 BASE_URL）· timeout_ms · expect · session.save('名称')（保存当前登录态，配合项目默认会话实现全项目复用）
          </div>
        )}
        {currentFormat === 'api' && !viewing && (
          <div className="muted automation-editor-hint">
            结构：{'{ steps: [{ name, method, url, headers, body, body_type, assertions }] }'}，URL 与请求体支持 {'{{变量}}'} 插值
          </div>
        )}
        {runOutcome && (
          <Card size="small" className={`automation-run-outcome ${runOutcome.result === 'passed' ? 'is-pass' : 'is-fail'}`} title={<Space size={8}>{runOutcome.result === 'passed' ? <Tag color="green" style={{ marginRight: 0 }}>通过</Tag> : <Tag color="red" style={{ marginRight: 0 }}>失败</Tag>}<span className="muted" style={{ fontSize: 12 }}>{runOutcome.duration_ms} ms</span></Space>}>
            <pre className="automation-run-log">{runOutcome.log || '（无日志输出）'}</pre>
            {runOutcome.artifacts.filter((item) => /\.(png|jpe?g)$/i.test(item.stored_name || '')).map((item) => (
              <img key={item.stored_name} src={`/api/execution/attachments/${item.stored_name}?token=${localStorage.getItem('tcm_token') || ''}`} alt={item.name || '运行截图'} style={{ maxWidth: '100%', marginTop: 8, border: '1px solid #eee', borderRadius: 6 }} />
            ))}
          </Card>
        )}
      </>
    );
  };

  const workbenchHead = creating ? (
    <strong>新建场景</strong>
  ) : selected ? (
    <Space size={8} wrap>
      <strong>{selected.name}</strong>
      <Tag color={FORMAT_TAG_COLOR[selected.format]} style={{ marginRight: 0 }}>{FORMAT_LABEL[selected.format]}</Tag>
      {selected.status === 'retired' && <Tag color="default" style={{ marginRight: 0 }}>已归档</Tag>}
      {dirty && <Tooltip title="有未保存的修改"><span className="automation-dirty-dot" /></Tooltip>}
    </Space>
  ) : (
    <strong>未选择场景</strong>
  );

  const workbenchMeta = selected
    ? `v${selected.revision_no} · ${selected.owner_name || '未设置负责人'} · 更新于 ${(selected.updated_at || '').slice(0, 16)} · 关联 ${selected.case_count} 个用例`
    : '';

  return <div className="page-shell automation-assets-page">
    <header className="page-header">
      <div><h1>自动化测试</h1></div>
      <Space size={8}>
        <Tooltip title="AI 助手：基于当前页面问答与检索">
          <Button type="primary" ghost icon={<GrokBall emotion={GROK_EMOTION.curious} size={18} lite />} aria-label="AI 助手" onClick={() => setAiOpen(true)} />
        </Tooltip>
        <Tooltip title="运行中心：历次运行记录与实时进度">
          <Button icon={<ThunderboltOutlined />} onClick={() => { setRunCenterRunId(null); setRunCenterOpen(true); }}>运行中心</Button>
        </Tooltip>
        {canWrite && (
          <Tooltip title="定时任务：按节奏自动执行场景">
            <Button icon={<ClockCircleOutlined />} onClick={() => setScheduleOpen(true)}>定时任务</Button>
          </Tooltip>
        )}
        <Button type="primary" icon={<PlusOutlined />} onClick={startCreate}>新建场景</Button>
      </Space>
    </header>
    <div className="automation-assets-layout">
      <Card
        className="automation-assets-list"
        title="场景列表"
        extra={<Input.Search allowClear value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索场景" />}
      >
        <div className="automation-assets-filters">
          <Segmented block size="small" className="automation-filter-format" value={formatFilter} onChange={(value) => setFormatFilter(value as 'all' | ScenarioFormat)} options={[{ value: 'all', label: '全部' }, { value: 'steps', label: '步骤' }, { value: 'script', label: '脚本' }, { value: 'api', label: '接口' }]} />
          <Segmented size="small" className="automation-filter-status" value={statusFilter} onChange={(value) => setStatusFilter(value as 'active' | 'retired')} options={[{ value: 'active', label: '启用' }, { value: 'retired', label: '归档' }]} />
        </div>
        {checkedScenarios.length > 0 && statusFilter === 'active' && (
          <div className="automation-batch-bar">
            <span>已选 <strong>{checkedScenarios.length}</strong> 个场景</span>
            <Space size={4}>
              <Button size="small" type="primary" icon={<PlayCircleOutlined />} onClick={() => setBatchModalOpen(true)}>批量执行</Button>
              <Button size="small" type="text" onClick={() => setSelectedIds([])}>清空</Button>
            </Space>
          </div>
        )}
        <div className="automation-assets-rows">
          {visibleScenarios.map((scenario) => (
            <div
              key={scenario.id}
              className={`automation-asset-row ${selected?.id === scenario.id && !creating ? 'is-selected' : ''}`}
              onClick={() => openScenario(scenario)}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => { if (event.key === 'Enter') openScenario(scenario); }}
            >
              {scenario.status === 'active' && (
                <Checkbox
                  className="automation-asset-check"
                  checked={selectedIds.includes(scenario.id)}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => setSelectedIds((prev) => (event.target.checked ? [...prev, scenario.id] : prev.filter((id) => id !== scenario.id)))}
                  aria-label={`选择 ${scenario.name}`}
                />
              )}
              <span className="automation-asset-run-dot" data-result={scenario.last_result || 'none'} title={scenario.last_result ? `最近运行：${scenario.last_result === 'passed' ? '通过' : '失败'}` : '暂无运行记录'} />
              <span className="automation-asset-main">                <strong>{scenario.name}</strong>
                <small>{FORMAT_LABEL[scenario.format]} · v{scenario.revision_no} · {(scenario.updated_at || '').slice(0, 10)} · {scenario.case_count} 用例</small>
              </span>
              <Tooltip title={scenario.status === 'active' ? '归档场景' : '恢复场景'}>
                <Button
                  className="automation-asset-archive"
                  type="text"
                  size="small"
                  aria-label={scenario.status === 'active' ? `归档 ${scenario.name}` : `恢复 ${scenario.name}`}
                  icon={scenario.status === 'active' ? <InboxOutlined /> : <UndoOutlined />}
                  onClick={(event) => { event.stopPropagation(); void toggleStatus(scenario); }}
                />
              </Tooltip>
            </div>
          ))}
          {!visibleScenarios.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={statusFilter === 'retired' ? '暂无归档场景' : '暂无自动化场景'} />}
        </div>
      </Card>
      <section className="automation-workbench card-panel">
        <div className="automation-workbench-head">
          <div className="automation-workbench-title">{workbenchHead}</div>
          {workbenchMeta && <div className="muted automation-workbench-meta">{workbenchMeta}</div>}
        </div>
        {selected || creating ? (
          <Tabs
            activeKey={activeTab}
            onChange={onTabChange}
            items={[
              {
                key: 'edit',
                label: '编辑',
                children: (
                  <>
                    <div className="automation-edit-toolbar">
                      <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：登录流程" style={{ maxWidth: 300 }} addonBefore="名称" />
                      <Input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="例如：登录后跳转首页" style={{ maxWidth: 280 }} addonBefore="说明" />
                      <Space size={8} style={{ marginInlineStart: 'auto' }}>
                        {currentFormat === 'api' && <Button icon={<FormatPainterOutlined />} onClick={formatJson}>格式化 JSON</Button>}
                        <Select
                          allowClear
                          placeholder="不指定则用项目默认环境"
                          style={{ minWidth: 170 }}
                          value={runEnv}
                          onChange={setRunEnv}
                          options={environments.map((env) => ({ value: env.name, label: `${env.name}（${env.base_url || '未设 BASE_URL'}）` }))}
                        />
                        <Tooltip title="以当前内容单次运行（不入库运行记录）">
                          <Button icon={<PlayCircleOutlined />} loading={running} disabled={!selected} onClick={() => void previewRun()}>试运行</Button>
                        </Tooltip>
                        <Tooltip title="提交正式运行（入库运行记录，可在运行中心查看进度）">
                          <Button icon={<ThunderboltOutlined />} disabled={!selected} onClick={() => void executeOnce()}>执行</Button>
                        </Tooltip>
                        <Button type="primary" icon={<SaveOutlined />} loading={saving} disabled={viewing ? true : !dirty} onClick={() => void save()}>保存版本</Button>
                      </Space>
                    </div>
                    {renderEditor()}
                  </>
                ),
              },
              {
                key: 'versions',
                label: `版本历史${revisions ? ` (${revisions.length})` : ''}`,
                children: (
                  <ScenarioVersionsTab
                    revisions={revisions}
                    currentRevisionNo={selected?.revision_no}
                    revisionOptions={revisionOptions}
                    diffPair={diffPair}
                    onDiffPairChange={setDiffPair}
                    onRunDiff={() => void runDiff()}
                    onViewRevision={(revision) => void viewRevision(revision)}
                    onRollbackRevision={(revision) => void rollbackRevision(revision)}
                  />
                ),
              },
              {
                key: 'cases',
                label: `关联用例${linkedCases ? ` (${linkedCases.length})` : ''}`,
                children: (
                  <ScenarioCasesTab
                    cases={linkedCases}
                    keyword={caseLinkKeyword}
                    onSearch={searchCases}
                    searchResults={caseSearchResults}
                    onLink={(id) => void linkCase(id)}
                    onUnlink={(caseId) => void unlinkCase(caseId)}
                  />
                ),
              },
              {
                key: 'runs',
                label: '运行记录',
                children: (
                  <ScenarioRunsTab
                    data={runsData}
                    onOpenRunCenter={(runId) => { setRunCenterRunId(runId); setRunCenterOpen(true); }}
                  />
                ),
              },
            ]}
          />
        ) : (
          <Empty className="automation-workbench-empty" description="从左侧选择场景，或点击「新建场景」" />
        )}
      </section>
    </div>
    <Modal
      title={`版本对比 v${diffResult?.a ?? ''} → v${diffResult?.b ?? ''}`}
      open={Boolean(diffResult)}
      onCancel={() => setDiffResult(null)}
      footer={null}
      width={860}
    >
      <div className="muted" style={{ marginBottom: 8 }}>{diffChanged ? `${diffChanged} 行变更` : '两个版本内容完全一致'}</div>
      <pre className="automation-diff-view">
        {(diffResult?.lines || []).map((line, index) => (
          <div key={index} className={`automation-diff-line is-${line.type}`}>
            <span className="automation-diff-mark">{line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '}</span>
            <span>{line.text || ' '}</span>
          </div>
        ))}
      </pre>
    </Modal>
    <RunCenterDrawer
      open={runCenterOpen}
      onClose={() => setRunCenterOpen(false)}
      projectId={project.id}
      focusRunId={runCenterRunId}
      onRunSettled={refreshAfterRun}
    />
    <BatchRunModal
      open={batchModalOpen}
      onClose={() => setBatchModalOpen(false)}
      project={project}
      scenarios={checkedScenarios}
      environments={environments}
      onSubmitted={(runId) => {
        setSelectedIds([]);
        setRunCenterRunId(runId);
        setRunCenterOpen(true);
        void load();
      }}
    />
    <ScheduleDrawer
      open={scheduleOpen}
      onClose={() => setScheduleOpen(false)}
      projectId={project.id}
      scenarios={scenarios}
      environments={environments}
      canWrite={canWrite}
      onOpenRun={(runId) => {
        setRunCenterRunId(runId);
        setRunCenterOpen(true);
        void load();
      }}
    />
    <AiCaseParseDrawer open={aiOpen} projectId={project.id} onClose={() => setAiOpen(false)} getPageContext={() => ({ page: 'automation', keyword: keyword || undefined, selected_name: selected?.name })} />
  </div>;
}
