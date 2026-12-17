/** 性能工作台主体：KPI 概览、压测场景卡片与运行表现。 */
import { Alert, Button, Empty, Input, Spin, Table, Tag } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { Metric, MetricStrip, WorkspaceSection } from '../../../shared/ui';
import { buildRunColumns } from './columns';
import ScenarioCard from './ScenarioCard';
import { RUN_STATUS_META, THRESHOLD_OK_LABEL, formatDuration, rateToPercent } from '../lib/metrics';
import type { LatestRunMetrics } from '../model/useLatestRunDetail';
import type { RunRow, RunStats, Scenario } from '../model/types';

interface Props {
  k6Available: boolean | null;
  scenarios: Scenario[];
  /** 按场景下发的最近一次运行（不受运行列表窗口限制） */
  latestRuns: Record<number, RunRow>;
  runs: RunRow[];
  /** 全量运行聚合：KPI 不得使用列表窗口条数 */
  runStats: RunStats;
  loadingScenarios: boolean;
  loadingRuns: boolean;
  scenariosError: string;
  runsError: string;
  keyword: string;
  latestMetrics: LatestRunMetrics | null;
  onSearch: (value: string) => void;
  onRetryScenarios: () => void;
  onRetryRuns: () => void;
  onCreate: () => void;
  onRun: (scenario: Scenario) => void;
  onEdit: (scenario: Scenario) => void;
  onRemove: (scenario: Scenario) => void;
  onOpenDetail: (run: RunRow) => void;
  onCancelRun: (run: RunRow) => void;
}

/** 列表加载失败：与「成功空态」区分，给出原因与重试入口。 */
function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Alert
      type="error"
      showIcon
      message="加载失败"
      description={message}
      action={<Button size="small" onClick={onRetry}>重试</Button>}
    />
  );
}

function latestKpi(value: number | null, digits: number): string {
  if (value === null || value === undefined) return '—';
  return value.toFixed(digits);
}

export default function PerformanceBoards({
  k6Available,
  scenarios,
  latestRuns,
  runs,
  runStats,
  loadingScenarios,
  loadingRuns,
  scenariosError,
  runsError,
  keyword,
  latestMetrics,
  onSearch,
  onRetryScenarios,
  onRetryRuns,
  onCreate,
  onRun,
  onEdit,
  onRemove,
  onOpenDetail,
  onCancelRun,
}: Props) {
  const latestRun = runs[0] ?? null;
  const hasRunning = runStats.running > 0;
  // KPI 用服务端全量聚合：runs 只是最近窗口（默认 50 条），不能把窗口条数当历史总数。
  const runningCount = runStats.running;
  // 未达标 = 阈值未通过（failed）或执行异常（error：脚本崩溃/引擎故障）或阈值判定 0。
  const failedCount = runStats.failed;
  const totalRuns = runStats.total || runs.length;
  const engineText = k6Available === true ? 'k6 已就绪' : k6Available === false ? 'k6 未安装' : '引擎状态未知';
  const engineTone = k6Available === true ? 'is-ok' : k6Available === false ? 'is-off' : '';
  const thresholdTag = latestRun
    ? latestRun.status === 'running'
      ? <Tag color="processing">运行中</Tag>
      : latestRun.thresholds_ok === null
        ? <Tag>无阈值</Tag>
        : <Tag color={latestRun.thresholds_ok ? 'success' : 'error'}>{THRESHOLD_OK_LABEL[latestRun.thresholds_ok ? 'true' : 'false']}</Tag>
    : null;
  const p95 = latestMetrics?.p95 ?? null;
  const rps = latestMetrics?.rps ?? null;
  const errorRate = rateToPercent(latestMetrics?.errors);

  return (
    <>
      {k6Available === false && (
        <Alert
          className="perf-engine-alert"
          type="warning"
          showIcon
          message="未检测到 k6 压测引擎"
          description={(
            <span>
              安装后重启服务即可运行压测：Windows 执行 <code>winget install k6 --source winget</code>，
              或将 <code>k6.exe</code> 放入 <code>server/bin/k6/</code> 目录。
            </span>
          )}
        />
      )}

      <MetricStrip className="perf-metrics">
        <Metric
          label="压测场景" value={scenarios.length} tone="accent"
          hint={keyword ? '当前搜索结果' : '可运行的压测脚本'}
        />
        <Metric
          label="运行记录" value={totalRuns}
          hint={totalRuns
            ? `全部 ${totalRuns} 条${runs.length < totalRuns ? ` · 窗口 ${runs.length} 条` : ''} · 最近 ${String(runs[0]?.created_at || '').slice(5, 16)}`
            : '还没有运行记录'}
        />
        <Metric
          label="运行中" value={runningCount}
          tone={runningCount ? 'warning' : 'default'}
          hint={runningCount ? '每 2.5 秒自动刷新' : '当前无运行任务'}
        />
        <Metric
          label="未达标运行" value={failedCount}
          tone={failedCount ? 'danger' : totalRuns ? 'success' : 'default'}
          hint={!totalRuns ? '还没有运行记录' : failedCount ? '阈值未通过或执行异常' : '全部运行达标'}
        />
      </MetricStrip>

      <WorkspaceSection
        title={<>压测场景 <span className="perf-count">{scenarios.length}</span></>}
        className="perf-scenarios-section"
        extra={(
          <div className="perf-section-tools">
            <span className={`perf-engine-chip ${engineTone}`}><i />{engineText}</span>
            <Input.Search
              allowClear
              placeholder="搜索场景名称"
              value={keyword}
              onChange={(event) => onSearch(event.target.value)}
              style={{ width: 220 }}
            />
          </div>
        )}
      >
        {scenariosError && scenarios.length > 0 && <LoadError message={scenariosError} onRetry={onRetryScenarios} />}
        {loadingScenarios && !scenarios.length ? (
          <div className="perf-loading"><Spin /></div>
        ) : scenarios.length ? (
          <div className="perf-scenario-grid">
            {scenarios.map((scenario) => (
              <ScenarioCard
                key={scenario.id}
                scenario={scenario}
                lastRun={latestRuns[scenario.id] ?? null}
                k6Available={k6Available}
                onRun={onRun}
                onEdit={onEdit}
                onRemove={onRemove}
              />
            ))}
            <button type="button" className="perf-scenario-add" onClick={onCreate}>
              <PlusOutlined />
              <span>新建场景</span>
              <small>编写 k6 脚本并配置压力</small>
            </button>
          </div>
        ) : scenariosError ? (
          <LoadError message={scenariosError} onRetry={onRetryScenarios} />
        ) : (
          <div className="perf-empty">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={keyword ? '没有匹配的场景' : '还没有压测场景'}
            />
            {!keyword && (
              <Button type="primary" icon={<PlusOutlined />} onClick={onCreate}>新建第一个场景</Button>
            )}
          </div>
        )}
      </WorkspaceSection>

      <WorkspaceSection
        title={<>运行记录 <span className="perf-count">{totalRuns}</span></>}
        className="perf-runs-section"
        extra={hasRunning ? <Tag color="processing">运行中 · 2.5s 自动刷新</Tag> : undefined}
      >
        {runsError && runs.length > 0 && <LoadError message={runsError} onRetry={onRetryRuns} />}
        {loadingRuns && !runs.length ? (
          <div className="perf-loading"><Spin /></div>
        ) : latestRun ? (
          <>
            <div className="perf-latest">
              <div className="perf-latest-head">
                <div>
                  <div className="perf-latest-eyebrow">最近一次运行</div>
                  <div className="perf-latest-title">{latestRun.scenario_name || '已删除场景'}</div>
                </div>
                <div className="perf-latest-meta">
                  <span className={`perf-run-state perf-run-state-${latestRun.status}`}>
                    <i />{RUN_STATUS_META[latestRun.status].label}
                  </span>
                  <span>{String(latestRun.created_at).slice(0, 16)}</span>
                  <span>耗时 {formatDuration(latestRun.duration_ms)}</span>
                  <Button type="link" size="small" onClick={() => onOpenDetail(latestRun)}>查看详情</Button>
                </div>
              </div>
              <div className="perf-latest-kpis">
                <div className="perf-kpi">
                  <span>P95 响应</span>
                  <strong>{latestKpi(p95, 0)}{p95 !== null && <em>ms</em>}</strong>
                </div>
                <div className="perf-kpi">
                  <span>吞吐</span>
                  <strong>{latestKpi(rps, 2)}{rps !== null && <em>req/s</em>}</strong>
                </div>
                <div className="perf-kpi">
                  <span>错误率</span>
                  <strong>{latestKpi(errorRate, 2)}{errorRate !== null && <em>%</em>}</strong>
                </div>
                <div className="perf-kpi">
                  <span>阈值判定</span>
                  {thresholdTag}
                </div>
              </div>
            </div>
            <Table
              rowKey="id"
              size="middle"
              className="perf-run-table"
              loading={loadingRuns}
              columns={buildRunColumns({ onOpenDetail, onCancelRun })}
              dataSource={runs}
              scroll={{ x: 760 }}
              pagination={{ pageSize: 10, hideOnSinglePage: true, showTotal: (total) => `窗口 ${total} 条${runStats.total > total ? ` · 全部 ${runStats.total} 条` : ''}` }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无运行记录" /> }}
            />
          </>
        ) : runsError ? (
          <LoadError message={runsError} onRetry={onRetryRuns} />
        ) : (
          <div className="perf-empty">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有运行记录" />
            <div className="perf-empty-desc">运行任意场景后，这里会展示耗时、阈值判定与最近一次的核心性能指标。</div>
          </div>
        )}
      </WorkspaceSection>
    </>
  );
}
