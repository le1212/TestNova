/** 压测运行详情抽屉：运行摘要、阈值判定、分轴趋势与错误输出。
 *  加载/失败态由 useRunDetail 驱动：loading 显示骨架提示，error 显示原因 + 重试按钮，
 *  与「成功但空数据」明确区分（空数据走既有 Empty 展示）。 */
import { Alert, Button, Drawer, Empty, Spin, Tag } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { Metric, MetricStrip, TrendAreaChart, TrendLegend, type TrendPointLike } from '../../../shared/ui';
import { formatDuration, formatRatePercent, KEY_METRICS, metricValue, RUN_STATUS_META, summaryStat, THRESHOLD_OK_LABEL } from '../lib/metrics';
import type { RunRow } from '../model/types';

interface DeltaValue { pct: number; good: boolean | null }

interface Props {
  detailRun: RunRow | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
  summary: Record<string, any> | null;
  deltas: { baseTime: string; avg: DeltaValue | null; p95: DeltaValue | null; rps: DeltaValue | null; errors: DeltaValue | null } | null;
  thresholds: Array<{ key: string; metric: string; rule: string; ok: boolean | null }>;
  chart: Array<TrendPointLike<'rps' | 'p95' | 'errors'>>;
  hasRpsSeries: boolean;
  hasDurationSeries: boolean;
  history: Array<TrendPointLike<'p95'>>;
  onClose: () => void;
}

const DURATION_SERIES = [{ key: 'p95' as const, label: '响应时间采样 ms', color: '#2e6be6' }];
const HISTORY_P95_SERIES = [{ key: 'p95' as const, label: 'P95 响应 ms', color: '#2e6be6' }];
const REQUEST_SERIES = [{ key: 'rps' as const, label: '请求数', color: '#8a5cf6' }];

function percentText(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
}

function ChartEmpty({ running, label }: { running: boolean; label: string }) {
  return (
    <div className="perf-chart-card perf-chart-empty">
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={running ? '压测运行中，结束后展示曲线' : `本次运行没有${label}采样数据`}
      />
    </div>
  );
}

export default function RunDetailDrawer({ detailRun, loading, error, onRetry, summary, deltas, thresholds, chart, hasRpsSeries, hasDurationSeries, history, onClose }: Props) {
  const p95Points = chart.map((point) => ({ date: point.date, p95: point.p95 }));
  const rpsPoints = chart.map((point) => ({ date: point.date, rps: point.rps }));
  const running = detailRun?.status === 'running';
  const scenarioName = detailRun?.scenario_name || (detailRun?.scenario_id ? `场景 #${detailRun.scenario_id}` : '已删除场景');
  const deltaItems: Array<[string, DeltaValue | null]> = deltas
    ? [['平均响应', deltas.avg], ['P95 响应', deltas.p95], ['吞吐 RPS', deltas.rps], ['错误率', deltas.errors]]
    : [];

  return (
    <Drawer
      title={detailRun ? `运行详情 #${detailRun.id}` : '运行详情'}
      width={840}
      open={Boolean(detailRun) || loading || Boolean(error)}
      onClose={onClose}
      className="perf-run-detail"
      destroyOnClose
    >
      {loading && (
        <div className="perf-chart-card perf-chart-empty" style={{ display: 'flex', justifyContent: 'center', padding: '48px 0' }}>
          <Spin tip="正在加载运行详情…" />
        </div>
      )}
      {!loading && error && (
        <div className="perf-chart-card perf-chart-empty">
          <Alert
            type="error"
            showIcon
            message="运行详情加载失败"
            description={error}
            action={<Button size="small" icon={<ReloadOutlined />} onClick={onRetry}>重试</Button>}
          />
        </div>
      )}
      {!loading && !error && detailRun && (
        <div className="perf-detail">
          <section className="perf-detail-summary">
            <div className="perf-detail-summary-head">
              <div className="perf-detail-heading">
                <div className="perf-detail-eyebrow">运行结果</div>
                <div className="perf-detail-title">{scenarioName}</div>
              </div>
              <div className="perf-detail-summary-meta">
                <span className={`perf-run-state perf-run-state-${detailRun.status}`}>
                  <i />{RUN_STATUS_META[detailRun.status].label}
                </span>
                <span>开始 {detailRun.created_at}</span>
                <span>耗时 {formatDuration(detailRun.duration_ms)}</span>
              </div>
            </div>
            <MetricStrip className="perf-detail-metrics">
              {KEY_METRICS.map((metric) => {
                const stat = summaryStat(summary, metric.key, metric.stat);
                return (
                  <Metric
                    key={`${metric.key}-${metric.stat}`}
                    label={metric.label}
                    // rateLike 指标（错误率）是 0..1 的 rate：经 rateToPercent 统一换算百分比，
                    // 不走 metricValue 的通用数值格式（会把 0.05 显示成 "0.05" 而非 "5.00%"）
                    value={metric.rateLike ? formatRatePercent(stat) : `${metricValue(summary, metric.key, metric.stat)}${metric.unit ? ` ${metric.unit}` : ''}`}
                    tone={metric.rateLike
                      ? stat === null ? 'default' : stat > 0.05 ? 'danger' : 'success'
                      : 'default'}
                  />
                );
              })}
            </MetricStrip>
          </section>

          {deltas && (
            <section className="perf-detail-section">
              <div className="perf-detail-section-head">
                <div>
                  <h3>与上次对比</h3>
                  <p>基准：{String(deltas.baseTime).slice(5, 16)} 的运行</p>
                </div>
              </div>
              <div className="perf-detail-deltas">
                {deltaItems.map(([label, delta]) => (
                  <div key={label} className="perf-delta-card">
                    <span>{label}</span>
                    {delta ? (
                      <Tag color={delta.good === null ? 'default' : delta.good ? 'success' : 'error'}>
                        {percentText(delta.pct)}
                      </Tag>
                    ) : <span className="perf-muted">—</span>}
                  </div>
                ))}
              </div>
            </section>
          )}

          {thresholds.length > 0 && (
            <section className="perf-detail-section">
              <div className="perf-detail-section-head">
                <div>
                  <h3>阈值判定</h3>
                  <p>按本次运行实际指标值与规则重新计算</p>
                </div>
                <span className="perf-count">{thresholds.length}</span>
              </div>
              <div className="perf-threshold-table">
                <div className="perf-threshold-head">
                  <span>指标</span>
                  <span>规则</span>
                  <span>结果</span>
                </div>
                {thresholds.map((row) => (
                  <div key={row.key} className="perf-threshold-line">
                    <code>{row.metric}</code>
                    <code>{row.rule}</code>
                    <span>
                      {row.ok === null
                        ? <Tag>—</Tag>
                        : <Tag color={row.ok ? 'success' : 'error'}>{THRESHOLD_OK_LABEL[row.ok ? 'true' : 'false']}</Tag>}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="perf-detail-section">
            <div className="perf-detail-section-head">
              <div>
                <h3>响应时间采样</h3>
                <p>本次运行采样序列</p>
              </div>
              <TrendLegend points={p95Points} series={DURATION_SERIES} />
            </div>
            {hasDurationSeries
              ? <div className="perf-chart-card"><TrendAreaChart points={p95Points} series={DURATION_SERIES} label="响应时间采样" height={210} /></div>
              : <ChartEmpty running={running} label="响应时间" />}
          </section>

          <section className="perf-detail-section">
            <div className="perf-detail-section-head">
              <div>
                <h3>请求数采样</h3>
                <p>本次运行采样序列</p>
              </div>
              <TrendLegend points={rpsPoints} series={REQUEST_SERIES} />
            </div>
            {hasRpsSeries
              ? <div className="perf-chart-card"><TrendAreaChart<'rps'> points={rpsPoints} series={REQUEST_SERIES} label="请求数采样" height={180} /></div>
              : <ChartEmpty running={running} label="吞吐" />}
          </section>

          {history.length > 1 && (
            <section className="perf-detail-section">
              <div className="perf-detail-section-head">
                <div>
                  <h3>场景历史 P95</h3>
                  <p>近 {history.length} 次已完成运行</p>
                </div>
                <TrendLegend points={history} series={HISTORY_P95_SERIES} />
              </div>
              <div className="perf-chart-card">
                <TrendAreaChart points={history} series={HISTORY_P95_SERIES} label="场景历史 P95" height={150} />
              </div>
            </section>
          )}

          {detailRun.error && (
            <section className="perf-detail-section">
              <div className="perf-detail-section-head">
                <div>
                  <h3>错误输出</h3>
                  <p>压测进程的 stderr 尾部</p>
                </div>
              </div>
              <pre className="perf-detail-error">{detailRun.error}</pre>
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
}
