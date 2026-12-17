/** 版本执行统计内容区：筛选、指标与趋势。作为「质量报告」页的「数据统计」页签内容使用。 */
import {
  useEffect,
  useMemo,
  useState } from 'react';
import { Select,
  Row,
  Col,
  Progress,
  Tag,
  Button,
  Card,
  Alert,
  Space,
  Dropdown,
  Pagination,
  Tooltip,
  Empty,
} from 'antd';
import { DownloadOutlined, RobotOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION, MetricStrip, Metric, WorkspaceSection, ResizableTable } from '../shared/ui';
import { downloadServerFile, triggerDownload } from '../shared/api/client';
import { EMPTY_SCENARIO_COVERAGE, generateVersionStatsReport, PRIORITY_COLOR, rateColor, readVersionStats, SCENARIO_KIND_LABEL, TREND_TARGET } from '../entities/stats';
import { listVersions } from '../entities/version';
import { AiCaseParseDrawer } from '../features/ai';
import { useStore } from '../entities/session';
import { useNavigate } from 'react-router-dom';

export default function Stats() {
  const { project } = useStore();
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const navigate = useNavigate();
  const [versions, setVersions] = useState<any[]>([]);
  const [versionId, setVersionId] = useState<number | null>(null);
  const [stats, setStats] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [unePage, setUnePage] = useState(1);
  const unexecutedPage = useMemo(() => {
    const start = (unePage - 1) * 10;
    return (stats?.unexecuted || []).slice(start, start + 10);
  }, [stats, unePage]);

  useEffect(() => {
    setUnePage(1);
  }, [stats]);

  useEffect(() => {
    if (!project) return;
    listVersions(project.id).then(({ data }) => {
      setVersions(data);
      if (data.length && !data.some((v: any) => v.id === versionId)) setVersionId(data[0].id);
    });
  }, [project?.id]);

  useEffect(() => {
    if (!versionId) return;
    setLoading(true);
    readVersionStats(versionId)
      .then(({ data }) => setStats(data))
      .finally(() => setLoading(false));
  }, [versionId]);

  const onExportReport = async (format: 'docx' | 'md' | 'html' = 'docx') => {
    // AI 增强叙事 + WPS 烘焙目录，服务端预算 90-120s，默认 30s 会误杀
    const { data } = await generateVersionStatsReport(versionId as number, format);
    const blob = await downloadServerFile(data.file);
    triggerDownload(blob, data.file);
  };

  const onAnalyzeFailures = async () => {
    const rounds = stats?.round_stats || [];
    if (!rounds.length) return;
    const roundId = rounds[rounds.length - 1].round.id;
    navigate('/ai', { state: { action: 'analyze-failures', roundId } });
  };

  const rounds = stats?.round_stats || [];
  const latest = rounds[rounds.length - 1];
  const prevRound = rounds[rounds.length - 2];
  const rateDelta = latest && prevRound ? latest.pass_rate - prevRound.pass_rate : null;
  const deltaText = rateDelta == null ? '' : rateDelta > 0 ? `+${rateDelta}pp` : rateDelta < 0 ? `${rateDelta}pp` : '持平';
  const coverage = stats?.scenario_coverage || EMPTY_SCENARIO_COVERAGE;
  return (
    <>
      <div className="stats-toolbar">
        <Space wrap>
          <Tooltip title="AI 助手：基于当前页面问答与检索"><Button type="primary" ghost icon={<GrokBall emotion={GROK_EMOTION.curious} size={18} lite />} aria-label="AI 助手" onClick={() => setAiDrawerOpen(true)} /></Tooltip>
          <Select
            style={{ width: 200 }}
            placeholder="选择版本"
            value={versionId}
            onChange={setVersionId}
            options={versions.map((v) => ({ value: v.id, label: v.name }))}
          />
        </Space>
        {/* 主操作右置：与左侧筛选分区，成熟后台通行布局 */}
        <Space wrap>
          {versionId && stats?.round_stats?.length > 0 && (
            <Button icon={<RobotOutlined />} onClick={onAnalyzeFailures}>AI 分析失败用例</Button>
          )}
          {versionId && (
            <Dropdown
              menu={{
                items: [
                  { key: 'docx', label: '导出 Word 验收报告' },
                  { key: 'html', label: '导出 HTML 报告' },
                  { key: 'md', label: '导出 Markdown 报告' },
                ],
                onClick: ({ key }) => onExportReport(key as 'docx' | 'md' | 'html'),
              }}
            >
              <Button type="primary" icon={<DownloadOutlined />}>导出测试报告</Button>
            </Dropdown>
          )}
        </Space>
      </div>

      {!stats ? (
        <Card>{!loading && <Empty description="暂无版本统计，请先创建版本并执行用例" style={{ padding: 60 }} />}</Card>
      ) : (
        <>
          {latest && (
            <MetricStrip className="metric-strip-six">
              <Metric label="用例总数" value={stats.total_cases} tone="accent" />
              <Metric label="已执行" value={latest.executed} />
              <Metric label="通过" value={latest.passed} tone="success" />
              <Metric label="失败" value={latest.failed} tone="danger" />
              <Metric label="阻塞 + 跳过" value={latest.blocked + latest.skipped} tone="warning" />
              <Metric label="通过率" value={`${latest.pass_rate}%`} tone={latest.pass_rate >= TREND_TARGET ? 'success' : 'warning'} hint={`目标 ${TREND_TARGET}%`} />
            </MetricStrip>
          )}

          <WorkspaceSection
            title="轮次通过率趋势"
            extra={rateDelta != null && (
              <span className={`trend-delta ${rateDelta > 0 ? 'trend-delta-up' : rateDelta < 0 ? 'trend-delta-down' : 'trend-delta-flat'}`}>
                环比上一轮 {deltaText}
              </span>
            )}
          >
            {!rounds.length ? (
              <div className="muted trend-hint">暂无轮次执行数据</div>
            ) : (
              <div className="trend-body">
                <div className="trend-plot">
                  <div className="trend-target" style={{ bottom: `${TREND_TARGET}%` }}><span>目标 {TREND_TARGET}%</span></div>
                  {rounds.map((s: any) => (
                    <div key={s.round.id} className="trend-col" title={`${s.round.name}：通过 ${s.passed} · 失败 ${s.failed} · 已执行 ${s.executed}/${stats.total_cases}`}>
                      <span className="trend-value" style={{ bottom: `calc(${s.pass_rate}% + 6px)` }}>{s.pass_rate}%</span>
                      <div className="trend-bar" style={{ height: `${Math.max(2, s.pass_rate)}%`, background: rateColor(s.pass_rate) }} />
                    </div>
                  ))}
                </div>
                <div className="trend-names">
                  {rounds.map((s: any) => <span key={s.round.id} title={s.round.name}>{s.round.name}</span>)}
                </div>
                {rounds.length < 2 && <div className="muted trend-hint">仅一轮执行数据，完成第二轮后展示趋势对比</div>}
              </div>
            )}
          </WorkspaceSection>

          <div className="stats-panels">
            <div className="card-panel stat-panel">
              <h4>模块执行分布（最新轮次）</h4>
              {!!stats.by_endpoint?.length && (
                <div className="endpoint-chip-row">
                  {stats.by_endpoint.map((r: any) => {
                    const rate = r.executed ? Math.round((r.passed / r.executed) * 100) : 0;
                    return (
                      <div key={r.endpoint} className="endpoint-chip">
                        <span className="endpoint-chip-name">{r.endpoint}</span>
                        <span className="endpoint-chip-rate" style={{ color: r.executed ? rateColor(rate) : '#8a8f98' }}>
                          {r.executed ? `${rate}%` : '—'}
                        </span>
                        <span className="endpoint-chip-meta">通过 {r.passed} · 失败 {r.failed} · 已执行 {r.executed}</span>
                      </div>
                    );
                  })}
                </div>
              )}
              {!stats.by_module.length ? (
                <div className="muted" style={{ fontSize: 13 }}>暂无数据</div>
              ) : (
                <ResizableTable
                  size="small"
                  pagination={{ pageSize: 6, size: 'small', showSizeChanger: false }}
                  rowKey="module"
                  dataSource={stats.by_module}
                  scroll={{ y: 200 }}
                  columns={[
                    { title: '模块', dataIndex: 'module' },
                    {
                      title: '通过率', key: 'rate',
                      render: (_: any, r: any) => {
                        const rate = r.executed ? Math.round((r.passed / r.executed) * 100) : 0;
                        return <Progress percent={rate} size="small" strokeColor={rateColor(rate)} />;
                      },
                    },
                    { title: '通过', dataIndex: 'passed', width: 70 },
                    { title: '失败', dataIndex: 'failed', width: 70 },
                  ]}
                />
              )}
            </div>
            <div className="card-panel stat-panel">
              <h4>未执行用例（{stats.unexecuted.length}）</h4>
              <div className="stat-panel-body">
                {!stats.unexecuted.length ? (
                  <div className="muted" style={{ fontSize: 13 }}>全部用例已执行</div>
                ) : (
                  unexecutedPage
                    .slice(0)
                    .map((c: any) => (
                      <div key={c.id} style={{ display: 'flex', gap: 8, padding: '6px 0', fontSize: 13, borderBottom: '1px solid #f0f1f4' }}>
                        <span style={{ color: PRIORITY_COLOR[c.priority] }}>{c.priority}</span>
                        <span className="text-ellipsis" style={{ flex: 1 }}>{c.title}</span>
                        <span className="muted" style={{ fontSize: 12 }}>{c.module_name || '—'}</span>
                      </div>
                    ))
                )}
              </div>
              {stats.unexecuted.length > 0 && (
                <div className="stat-panel-foot">
                  <Pagination size="small" current={unePage} pageSize={10} total={stats.unexecuted.length}
                    showSizeChanger={false} onChange={(p) => setUnePage(p)} />
                </div>
              )}
            </div>
          </div>

          {coverage.total > 0 && (
            <WorkspaceSection
              title={`业务场景覆盖 · E2E ${coverage.e2e_covered}/${coverage.total}（${coverage.e2e_rate}%） · 点级 ${coverage.point_covered}/${coverage.total}（${coverage.point_rate}%，E2E 不计入）`}
            >
              <div className="scenario-coverage-note">
                E2E 覆盖 = 至少一条用例串起场景全链路；点级覆盖 = 场景关联的每个需求点都有点级专项用例（E2E 不计入），二者不可互相替代。
              </div>
              <ResizableTable
                size="small"
                rowKey="id"
                dataSource={coverage.scenarios}
                pagination={{ pageSize: 6, size: 'small', showSizeChanger: false }}
                onRow={(row: any) => ({
                  onClick: () => navigate(`/requirements?requirement_id=${row.requirement_id}`),
                  style: { cursor: 'pointer' },
                })}
                columns={[
                  { title: '场景', dataIndex: 'name', ellipsis: true },
                  { title: '类型', dataIndex: 'kind', width: 90, render: (v: string) => SCENARIO_KIND_LABEL[v] || v },
                  { title: '需求文档', dataIndex: 'requirement_name', width: 200, ellipsis: true },
                  {
                    title: 'E2E', key: 'e2e', width: 140,
                    render: (_: unknown, r: any) => (r.e2e_covered
                      ? <Tag color="green">已覆盖（{r.e2e_case_count} 条）</Tag>
                      : <Tag color="red">未覆盖</Tag>),
                  },
                  {
                    title: '点级', key: 'point', width: 160,
                    render: (_: unknown, r: any) => {
                      if (!r.linked_count) return <Tag>未挂需求点</Tag>;
                      return r.point_covered
                        ? <Tag color="green">已覆盖 {r.covered_point_count}/{r.linked_count}</Tag>
                        : <Tag color="red">未覆盖 {r.covered_point_count}/{r.linked_count}</Tag>;
                    },
                  },
                ]}
              />
            </WorkspaceSection>
          )}

          {stats.failed_cases.length > 0 && (
            <WorkspaceSection title={`失败用例明细 · ${stats.failed_cases.length}`}>
              <ResizableTable
                size="small"
                rowKey="id"
                dataSource={stats.failed_cases}
                pagination={{ pageSize: 10 }}
                columns={[
                  { title: '用例', dataIndex: 'title', ellipsis: true },
                  { title: '模块', dataIndex: 'module_name', width: 120 },
                  { title: '轮次', dataIndex: 'round_name', width: 100 },
                  { title: '备注', dataIndex: 'note', ellipsis: true },
                  { title: '执行时间', dataIndex: 'executed_at', width: 110, render: (v: string) => v?.slice(0, 16) },
                ]}
              />
            </WorkspaceSection>
          )}
        </>
      )}
      {project && <AiCaseParseDrawer open={aiDrawerOpen} projectId={project.id} onClose={() => setAiDrawerOpen(false)} getPageContext={() => ({ page: 'stats_reports' })} />}
    </>
  );
}

