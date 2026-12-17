/**
 * 性能测试页（对标 MeterSphere 性能测试域 + Grafana k6 运行模型）：
 * - 左：压测场景列表（脚本 + 压力配置编辑抽屉）
 * - 右：运行记录表 + 详情抽屉（指标卡 / 阈值判定表 / TPS·响应时间·错误率时间序列曲线）
 * - k6 未安装时空态引导安装（winget / MSI），不影响场景管理。
 * 页面只做路由级装配：场景/运行列表状态在 model hooks（竞态守卫、窗口与全量口径、
 * 失败/空态区分），详情状态在 useRunDetail，派生视图在 useRunDetailDerived。
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Form, Space, message } from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useStore } from '../entities/session';
import { cancelPerformanceRun, createPerformanceScenario, DEFAULT_SCRIPT, deletePerformanceScenario, getK6Status, startPerformanceRun, updatePerformanceScenario, useLatestRunDetail, usePerformanceRuns, usePerformanceScenarios, useRunDetail, useRunDetailDerived, type RunRow, type Scenario, type StageRow, type ThresholdRow, PerformanceBoards, RunDetailDrawer, ScenarioEditorDrawer } from '../features/performance';
import { PageFrame } from '../shared/ui';
import '../styles/performance.css';
import { errorText } from '../shared/lib/errorText';

export default function Performance() {
  const project = useStore((state) => state.project);
  const [searchParams] = useSearchParams();
  const [k6Available, setK6Available] = useState<boolean | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorScenario, setEditorScenario] = useState<Scenario | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  // 场景/运行列表统一走 model：项目切换自动清空、请求序号防旧响应覆盖、失败态与空态分离
  const scenarioState = usePerformanceScenarios(project?.id);
  const runState = usePerformanceRuns(project?.id);

  // 详情状态统一走 useRunDetail：深链 ?run_id= 与列表开详情共用完整加载态（run/previous/history/loading/error/retry）
  const detail = useRunDetail(null);

  useEffect(() => {
    if (!project) return;
    // 项目切换：详情属于旧项目，必须关闭（列表清空由 model hooks 负责）
    detail.clear();
    getK6Status().then((response) => setK6Available(Boolean(response.data.available))).catch((error: any) => setK6Available(error?.response?.status === 403 ? null : false));
    // detail.clear 是稳定回调；依赖展开会让本 effect 在每次 detail 对象重建时误触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  // 通知深链：/performance?run_id= 直开详情抽屉（与列表开详情共用同一加载路径）
  useEffect(() => {
    const runId = Number(searchParams.get('run_id'));
    if (runId) detail.open(runId);
    // detail.open 是稳定回调
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const { runs, stats, loading: loadingRuns, error: runsError, reload: reloadRuns } = runState;
  const latestRun = runs[0] ?? null;
  const { metrics: latestMetrics } = useLatestRunDetail(latestRun);

  const openEditor = (scenario: Scenario | null) => {
    setEditorScenario(scenario);
    if (scenario) {
      let options: Record<string, any> = {};
      try { options = JSON.parse(scenario.options_json || '{}'); } catch { options = {}; }
      form.setFieldsValue({
        name: scenario.name,
        description: scenario.description,
        script: scenario.script,
        vus: options.vus,
        duration: options.duration,
        stages: (options.stages || []).map((stage: { duration: string; target: number }, index: number) => ({ key: index, duration: stage.duration, target: stage.target })),
        thresholds: Object.entries(options.thresholds || {}).flatMap(([metric, rules]) => (rules as string[]).map((rule, index) => {
          const match = /^(.+?)\s*<\s*([\d.]+)$/.exec(rule);
          return { key: `${metric}-${index}`, metric, stat: match?.[1] ?? rule, bound: match ? Number(match[2]) : 0 };
        })),
      });
    } else {
      form.setFieldsValue({
        name: '', description: '', script: DEFAULT_SCRIPT, vus: undefined, duration: undefined,
        stages: [], thresholds: [],
      });
    }
    setEditorOpen(true);
  };

  const saveScenario = async () => {
    const values = await form.validateFields();
    const options: Record<string, any> = {};
    if (values.vus) options.vus = Number(values.vus);
    if (values.duration) options.duration = values.duration;
    const stages = (values.stages || []).filter((stage: StageRow) => stage.duration && stage.target);
    if (stages.length) options.stages = stages.map((stage: StageRow) => ({ duration: stage.duration, target: Number(stage.target) }));
    const thresholds: Record<string, string[]> = {};
    for (const row of (values.thresholds || []) as ThresholdRow[]) {
      if (!row.metric || !row.stat) continue;
      (thresholds[row.metric] ??= []).push(`${row.stat}<${row.bound}`);
    }
    if (Object.keys(thresholds).length) options.thresholds = thresholds;
    setSaving(true);
    try {
      const payload = {
        project_id: project!.id,
        name: values.name,
        description: values.description || '',
        script: values.script || '',
        options_json: JSON.stringify(options),
      };
      if (editorScenario) {
        await updatePerformanceScenario(editorScenario.id, payload);
        message.success('场景已更新');
      } else {
        await createPerformanceScenario(payload);
        message.success('场景已创建');
      }
      setEditorOpen(false);
      scenarioState.reload();
    } catch (error: unknown) {
      message.error(errorText(error, '场景保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const startRun = async (scenario: Scenario) => {
    try {
      await startPerformanceRun(scenario.id);
      message.success(`已启动压测：${scenario.name}`);
      reloadRuns();
    } catch (error: unknown) {
      message.error(errorText(error, '压测启动失败'));
    }
  };

  const cancelRun = async (run: RunRow) => {
    try {
      await cancelPerformanceRun(run.id);
      message.success('已发送取消信号');
      reloadRuns();
    } catch (error: unknown) {
      // 取消失败如实反馈，不得虚报成功
      message.error(errorText(error, '取消运行失败'));
    }
  };

  const removeScenario = async (scenario: Scenario) => {
    try {
      await deletePerformanceScenario(scenario.id);
      message.success('场景已删除');
      if (detail.run && detail.run.scenario_id === scenario.id) detail.clear();
      scenarioState.reload();
      reloadRuns();
    } catch (error: unknown) {
      message.error(errorText(error, '场景删除失败'));
    }
  };

  // 详情派生视图（deltas/趋势/summary/图表/阈值行）收口到 feature model（AGENTS §2.10）
  const { deltas: detailDeltas, historyTrend, summary: detailSummary, chart: detailChart, thresholds: detailThresholds } = useRunDetailDerived(detail.run, detail.previous, detail.history);

  return (
    <PageFrame
      title="性能测试"
      actions={(
        <Space>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => { scenarioState.reload(); reloadRuns(); }}
          >
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openEditor(null)}>新建场景</Button>
        </Space>
      )}
    >
      <PerformanceBoards
        k6Available={k6Available}
        scenarios={scenarioState.scenarios}
        latestRuns={scenarioState.latestRuns}
        runs={runs}
        runStats={stats}
        loadingScenarios={scenarioState.loading}
        loadingRuns={loadingRuns}
        scenariosError={scenarioState.error}
        runsError={runsError}
        keyword={scenarioState.keyword}
        latestMetrics={latestMetrics}
        onSearch={scenarioState.search}
        onRetryScenarios={scenarioState.reload}
        onRetryRuns={reloadRuns}
        onCreate={() => openEditor(null)}
        onRun={(scenario) => void startRun(scenario)}
        onEdit={openEditor}
        onRemove={(scenario) => void removeScenario(scenario)}
        onOpenDetail={(run) => detail.open(run.id)}
        onCancelRun={(run) => void cancelRun(run)}
      />

      <ScenarioEditorDrawer
        open={editorOpen}
        scenario={editorScenario}
        form={form}
        saving={saving}
        onClose={() => setEditorOpen(false)}
        onSave={() => void saveScenario()}
      />

      <RunDetailDrawer
        detailRun={detail.run}
        loading={detail.loading}
        error={detail.error}
        onRetry={detail.retry}
        summary={detailSummary}
        deltas={detailDeltas}
        thresholds={detailThresholds}
        chart={detailChart.points}
        hasRpsSeries={detailChart.hasRps}
        hasDurationSeries={detailChart.hasDuration}
        history={historyTrend}
        onClose={detail.clear}
      />

    </PageFrame>
  );
}
