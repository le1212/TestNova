/** 版本列表：发布控制台——以版本卡片呈现测试窗口、执行进度与质量信号。 */
import {
  useEffect,
  useMemo,
  useState } from 'react';
import {
  App as AntApp,
  Button,
  Checkbox,
  DatePicker,
  Drawer,
  Dropdown,
  Form,
  Input,
  Modal,
  Spin,
  Tooltip,
  Empty,
} from 'antd';
import {
  CheckCircleOutlined, DeleteOutlined, EditOutlined, EllipsisOutlined, PlusOutlined, RollbackOutlined, UnorderedListOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useStore } from '../entities/session';
import {
  createVersion,
  deleteVersion,
  getVersionFailedCases,
  listVersions,
  patchVersionStatus,
  updateVersion,
} from '../entities/version';
import { Metric, MetricStrip, PageFrame, WorkspaceSection, openDangerConfirm, GrokBall, GROK_EMOTION } from '../shared/ui';
import { buildVersionView, VersionCard, VersionEditorModal, VersionFailedDrawer, type VersionView } from '../entities/version';

export default function Versions() {
  const { project } = useStore();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { message, modal } = AntApp.useApp();
  const user = useStore((s) => s.user);
  const canWrite = ['admin', 'member'].includes(user?.role || '');
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [editor, setEditor] = useState<{ mode: 'create' } | { mode: 'edit'; version: any } | null>(null);
  const [form] = Form.useForm();
  const [runningOnly, setRunningOnly] = useState(false);
  const [showReleased, setShowReleased] = useState(false);
  const [failed, setFailed] = useState<{ version: any } | null>(null);
  const [failedItems, setFailedItems] = useState<any[]>([]);
  const [failedLoading, setFailedLoading] = useState(false);

  const load = async () => {
    if (!project) return;
    setLoading(true);
    try {
      const { data } = await listVersions(project.id);
      setData(data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [project?.id]);

  const openCreate = () => {
    form.resetFields();
    setEditor({ mode: 'create' });
  };

  useEffect(() => {
    if (searchParams.get('open_create') !== '1' || !canWrite) return;
    openCreate();
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, canWrite]);

  const views = useMemo(() => data.map(buildVersionView), [data]);
  const visible = views.filter((v) => (runningOnly ? v.hasRunning : true) && (showReleased || !v.released));
  const runningRoundCount = views.reduce((n, v) => n + v.rounds.filter((r) => r.status === 'running').length, 0);
  const roundTotal = views.reduce((n, v) => n + v.rounds.length, 0);
  // 本轮口径：只统计已建轮次的版本，按各自最近一轮累加；累计口径按「每个用例取全轮最新结果」另算。
  const withRounds = views.filter((v) => v.rounds.length > 0);
  const totalCases = withRounds.reduce((n, v) => n + v.total, 0);
  const executedCases = withRounds.reduce((n, v) => n + v.executed, 0);
  const passedCases = withRounds.reduce((n, v) => n + v.passed, 0);
  const roundFailedCases = withRounds.reduce((n, v) => n + v.failed, 0);
  const blockedCases = withRounds.reduce((n, v) => n + v.blocked, 0);
  const skippedCases = withRounds.reduce((n, v) => n + v.skipped, 0);
  const openFailedCases = views.reduce((n, v) => n + v.openFailed, 0);
  const versionTotalCases = views.reduce((n, v) => n + v.versionTotal, 0);
  const cumExecutedCases = withRounds.reduce((n, v) => n + v.cumulative.executed, 0);
  const cumPassedCases = withRounds.reduce((n, v) => n + v.cumulative.passed, 0);
  const cumFailedCases = withRounds.reduce((n, v) => n + v.cumulative.failed, 0);
  const cumBlockedCases = withRounds.reduce((n, v) => n + v.cumulative.blocked, 0);
  const cumSkippedCases = withRounds.reduce((n, v) => n + v.cumulative.skipped, 0);
  const cumulativeRate = cumExecutedCases ? Math.round((cumPassedCases / cumExecutedCases) * 100) : null;
  const executionRate = totalCases ? Math.round((executedCases / totalCases) * 100) : 0;
  const passRate = executedCases ? Math.round((passedCases / executedCases) * 100) : 0;
  const fmtCount = (n: number) => Number(n || 0).toLocaleString('en-US');

  const openEdit = (raw: any) => {
    form.setFieldsValue({
      name: raw.name,
      code: raw.code,
      owner: raw.owner,
      description: raw.description,
      plan_start: raw.plan_start && raw.plan_end ? [dayjs(raw.plan_start), dayjs(raw.plan_end)] : undefined,
    });
    setEditor({ mode: 'edit', version: raw });
  };

  const onEditorFinish = async (values: any) => {
    const payload = {
      name: values.name,
      code: values.code,
      owner: values.owner,
      description: values.description,
      plan_start: values.plan_start?.[0]?.format('YYYY-MM-DD'),
      plan_end: values.plan_start?.[1]?.format('YYYY-MM-DD'),
    };
    if (editor?.mode === 'edit') {
      await updateVersion(editor.version.id, { ...payload, status: editor.version.status || 'active' });
      message.success('版本已更新');
    } else {
      await createVersion({ ...payload, project_id: project?.id });
      message.success('版本已创建');
    }
    setEditor(null);
    form.resetFields();
    load();
  };

  // 不再一键按全量创建轮次：进入版本后由「开始执行」弹窗确认冻结范围（可沿用勾选/筛选）。
  const startRound = (raw: any) => {
    navigate(`/versions/${raw.id}`, { state: { openRound: true } });
  };

  const confirmDelete = (raw: any) => {
    openDangerConfirm(modal, {
      title: '删除版本将同时删除其执行记录？',
      content: `「${raw.name}」的轮次、执行记录与用例范围关联会一并删除。`,
      onConfirm: async () => {
        await deleteVersion(raw.id);
        message.success('已删除');
        load();
      },
    });
  };

  const onCardMenu = (view: VersionView, key: string) => {
    if (key === 'edit') openEdit(view.raw);
    if (key === 'records') window.open(`/records?version_id=${view.raw.id}`);
    if (key === 'release') confirmRelease(view.raw);
    if (key === 'reopen') confirmReopen(view.raw);
    if (key === 'delete') confirmDelete(view.raw);
  };

  const toggleVersionStatus = async (raw: any, release: boolean) => {
    await patchVersionStatus(raw.id, release ? 'released' : 'active');
    message.success(release ? '版本已标记为已发布' : '版本已重新开启');
    load();
  };

  const confirmRelease = (raw: any) => {
    modal.confirm({
      title: `将「${raw.name}」标记为已发布？`,
      content: '发布后该版本不再提示超期与进度落后，统计数据保留展示；后续可在菜单中重新开启。',
      okText: '标记已发布',
      onOk: () => toggleVersionStatus(raw, true),
    });
  };

  const confirmReopen = (raw: any) => {
    modal.confirm({
      title: `重新开启「${raw.name}」？`,
      content: '版本回到测试中状态，恢复测试窗口的超期与进度提示。',
      okText: '重新开启',
      onOk: () => toggleVersionStatus(raw, false),
    });
  };

  const openFailed = async (raw: any) => {
    setFailed({ version: raw });
    setFailedLoading(true);
    try {
      const { data: items } = await getVersionFailedCases(raw.id);
      setFailedItems(items);
    } finally {
      setFailedLoading(false);
    }
  };

  return (
    <PageFrame
      className="versions-page"
      title="版本测试"
      actions={canWrite && <Button className="versions-create-button" type="primary" icon={<PlusOutlined />} onClick={openCreate}>新建版本</Button>}
    >
      <MetricStrip className="versions-metrics">
        <Metric label="版本总数" value={views.length} hint={roundTotal ? `累计 ${roundTotal} 个测试轮次` : '尚未创建轮次'} tone="accent" />
        <Metric
          label="执行中的轮次"
          value={runningRoundCount}
          hint="跨全部版本"
          tone={runningRoundCount ? 'warning' : 'default'}
        />
        <Metric
          label="本轮执行率"
          value={<><span>{executionRate}%</span><span className="metric-bar"><i style={{ width: `${executionRate}%` }} /></span></>}
          hint={totalCases ? `本轮 ${fmtCount(executedCases)} / ${fmtCount(totalCases)} 条 · 版本共 ${fmtCount(versionTotalCases)} 条` : '创建轮次后开始统计'}
          tone={totalCases ? (executionRate >= 80 ? 'success' : 'warning') : 'default'}
        />
        <Metric
          label="本轮通过率"
          value={`${passRate}%`}
          hint={
            <span className="versions-rate-hint" title="本轮通过率 = 本轮通过用例 ÷ 本轮已执行用例（含跳过）">
              <span>本轮 {fmtCount(passedCases)} 通过 / {fmtCount(roundFailedCases)} 失败{blockedCases > 0 ? ` / ${fmtCount(blockedCases)} 阻塞` : ''} / {fmtCount(skippedCases)} 跳过</span>
              {cumulativeRate !== null && (
                <span title={`版本累计：通过 ${fmtCount(cumPassedCases)} / 失败 ${fmtCount(cumFailedCases)} / 阻塞 ${fmtCount(cumBlockedCases)} / 跳过 ${fmtCount(cumSkippedCases)}`}>
                  版本累计 {cumulativeRate}%（{fmtCount(cumPassedCases)} / {fmtCount(cumExecutedCases)}）
                </span>
              )}
              {openFailedCases > 0 && <span className="metric-hint-danger">跨轮未闭环失败 {fmtCount(openFailedCases)} 条</span>}
            </span>
          }
          tone={executedCases ? (passRate >= 80 ? 'success' : 'danger') : 'default'}
        />
      </MetricStrip>

      <WorkspaceSection
        className="versions-list-section"
        title={<span>版本发布线 <em>{visible.length}</em></span>}
        extra={
          <span className="versions-section-extra">
            <Checkbox checked={showReleased} onChange={(event) => setShowReleased(event.target.checked)}>显示已发布</Checkbox>
            <Checkbox checked={runningOnly} onChange={(event) => setRunningOnly(event.target.checked)}>仅看执行中</Checkbox>
          </span>
        }
      >
        <Spin spinning={loading}>
          {!views.length ? (
            <div className="versions-empty">
              <GrokBall emotion={GROK_EMOTION.curious} size={120} gaze label="版本测试空态小球" />
              <p className="versions-empty-title">还没有版本</p>
              <p className="versions-empty-hint">从圈定第一个版本的用例范围开始，让每次发布都有迹可循。</p>
              {canWrite && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>新建版本</Button>}
            </div>
          ) : (
            <div className="version-cards">
              {visible.map((view) => (
                <VersionCard
                  view={view}
                  canWrite={canWrite}
                  formatCount={fmtCount}
                  onOpen={(versionId) => navigate(`/versions/${versionId}`)}
                  onMenu={onCardMenu}
                  onEdit={openEdit}
                  onOpenFailed={openFailed}
                  onStartRound={startRound}
                />
              ))}
              {canWrite && !runningOnly && (
                <button type="button" className="version-card version-card-new" onClick={openCreate}>
                  <PlusOutlined />
                  <span className="version-card-new-title">新建版本</span>
                  <span className="version-card-new-hint">圈定用例范围，开启第一轮</span>
                </button>
              )}
              {runningOnly && !visible.length && (
                <div className="versions-filter-empty">没有执行中的版本，<a onClick={() => setRunningOnly(false)}>查看全部</a></div>
              )}
            </div>
          )}
        </Spin>
      </WorkspaceSection>

      <VersionEditorModal
        editor={editor}
        form={form}
        onCancel={() => setEditor(null)}
        onSubmit={onEditorFinish}
      />

      <VersionFailedDrawer
        failed={failed}
        items={failedItems}
        loading={failedLoading}
        onClose={() => setFailed(null)}
      />
    </PageFrame>
  );
}
