/** 项目概览面板：当前项目上下文、质量/缺陷指标、风险待办与快速切换。 */
import type { RefObject } from 'react';
import { Badge, Button, Empty, List, Progress, Space, Tag } from 'antd';
import { AlertOutlined, AppstoreOutlined, CheckCircleOutlined, CheckOutlined, DownloadOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { Metric, MetricStrip, TrendAreaChart, TrendLegend, WorkspaceSection } from '../../../shared/ui';
import type { Project } from '../../../entities/session';
import { executionModeTag } from '../../../entities/execution';

const RESULT_COLOR: Record<string, string> = { passed: '#217a4b', failed: '#b93832', blocked: '#a96b13', skipped: '#7b8794' };
const RESULT_LABEL: Record<string, string> = { passed: '通过', failed: '失败', blocked: '阻塞', skipped: '跳过' };

interface Props {
  project: Project;
  overview: Record<string, any>;
  defectOverview: Record<string, any> | null;
  health: string;
  healthColor: string;
  projectScope: any;
  versionScope: any;
  round: any;
  progress: number;
  riskCount: number;
  attentionCount: number;
  workItems: any[];
  defectTotal: number;
  defectResolvedRate: number;
  projects: Project[];
  canWrite: boolean;
  projectSwitching: boolean;
  projectsTableRef: RefObject<HTMLDivElement | null>;
  selectProject: (_project: Project) => void;
  setProjectSwitching: (_value: boolean) => void;
  setStatusFilter: (_value: 'all' | 'active' | 'archived') => void;
  handleExportReport: () => Promise<void>;
}

export default function ProjectOverviewPanel({
  project,
  overview,
  defectOverview,
  health,
  healthColor,
  projectScope,
  versionScope,
  round,
  progress,
  riskCount,
  attentionCount,
  workItems,
  defectTotal,
  defectResolvedRate,
  projects,
  canWrite,
  projectSwitching,
  projectsTableRef,
  selectProject,
  setProjectSwitching,
  setStatusFilter,
  handleExportReport,
}: Props) {
  const navigate = useNavigate();
  const jump = (path: string) => navigate(path);
  return (
        <div className="project-overview-content">
          <section className="dashboard-context" aria-label="当前项目上下文">
            <div>
              <div className="dashboard-eyebrow">当前工作区</div>
              <h1>{project.name}</h1>
              <span>{project.code || '未设置项目标识'} · {project.description || '尚未填写项目说明'}</span>
            </div>
            <div className="dashboard-health"><span style={{ background: healthColor }} /><b style={{ color: healthColor }}>{health}</b><small>{overview.project?.updated_at ? `更新于 ${overview.project.updated_at.slice(0, 16)}` : '暂无更新时间'}</small></div>
          </section>

          <MetricStrip className="metric-strip-six">
            <Metric label="项目用例" value={projectScope.case_count ?? overview.case_count ?? 0} tone="accent" hint="项目范围 · 有效用例" />
            <Metric label="当前版本用例" value={versionScope?.case_count ?? 0} tone="default" hint={versionScope?.name || '尚未创建版本'} />
            <Metric label="当前轮次进度" value={`${round.executed ?? 0}/${round.total ?? 0}`} tone={progress >= 80 ? 'success' : 'warning'} hint={`轮次范围 · ${progress}% 已执行`} />
            <Metric label="当前轮次通过率" value={`${round.pass_rate ?? 0}%`} tone={Number(round.pass_rate) >= 80 ? 'success' : 'warning'} hint={`已执行 ${round.executed ?? 0} 条`} />
            <Metric label="高优风险" value={riskCount} tone={riskCount ? 'danger' : 'success'} hint="P0 / P1 失败或阻塞" />
            <Metric label="待处理事项" value={attentionCount} tone={attentionCount ? 'warning' : 'success'} hint="澄清、覆盖与待执行" />
          </MetricStrip>

          <WorkspaceSection title="当前版本质量" extra={versionScope ? <Tag color="blue">{versionScope.name}</Tag> : null} className="quality-overview-section">
            {versionScope ? <div className="version-quality-grid">
              <div className="quality-current quality-panel">
                <div className="quality-panel-top"><div><strong>{round.name || '尚未创建执行轮次'}</strong><span>{round.status === 'running' ? '执行中' : round.status === 'closed' ? '已关闭' : '尚未开始'} · {round.total ?? versionScope.case_count ?? 0} 条冻结用例</span></div><b style={{ color: healthColor }}>{round.pass_rate ?? 0}%</b></div>
                <Progress percent={progress} strokeColor={healthColor} showInfo={false} />
                <div className="quality-breakdown"><span><i style={{ background: '#217a4b' }} />通过 {round.passed || 0}</span><span><i style={{ background: '#b93832' }} />失败 {round.failed || 0}</span><span><i style={{ background: '#a96b13' }} />阻塞 {round.blocked || 0}</span><span><i style={{ background: '#d0d5dd' }} />未执行 {round.unexecuted || 0}</span></div>
                <Space size={8}>
                  <Button type="primary" size="small" icon={<PlayCircleOutlined />} onClick={() => round.id ? window.open(`/execute/${round.id}`, '_blank') : navigate(`/versions/${versionScope.id}`, { state: { openRound: true } })}>{round.status === 'running' ? '继续当前轮次' : round.id ? '查看执行记录' : '创建执行轮次'}</Button>
                  <Button size="small" icon={<DownloadOutlined />} onClick={handleExportReport}>生成报告</Button>
                </Space>
              </div>

              <div className="quality-tile">
                <div className="quality-tile-head">
                  <h4>用例执行燃尽</h4>
                </div>
                {overview.burndown?.length > 0 ? (
                  <div className="burndown-list">
                    {overview.burndown.map((item: any) => {
                      const done = item.total > 0 ? item.total - item.unexecuted : 0;
                      const rate = item.total > 0 ? Math.round((done / item.total) * 100) : 0;
                      const complete = rate >= 100;
                      return (
                        <button
                          key={item.round_name}
                          type="button"
                          className="burndown-row"
                          title={`${item.round_name} · 已执行 ${done}/${item.total}（${rate}%）`}
                          onClick={() => navigate('/records')}
                        >
                          <span className="burndown-row-name" title={item.round_name}>{item.round_name}</span>
                          <span className="rate-track">
                            <span
                              className={`rate-fill${complete ? ' is-complete' : ''}`}
                              style={{ width: `${Math.max(rate, 2)}%` }}
                            />
                          </span>
                          <span className={`burndown-value${complete ? ' is-complete' : ''}`}>
                            {complete ? <CheckOutlined /> : `${rate}%`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : <Empty description="暂无轮次数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
              </div>

              <div className="quality-tile">
                <div className="quality-tile-head">
                  <h4>缺陷趋势 · 最近 14 天</h4>
                  <TrendLegend
                    points={overview.defect_trend || []}
                    series={[
                      { key: 'created', label: '新增', color: 'var(--primary)' },
                      { key: 'resolved', label: '解决', color: '#22a861' },
                    ]}
                  />
                </div>
                {overview.defect_trend?.length > 0 ? (
                  <TrendAreaChart
                    points={overview.defect_trend}
                    series={[
                      { key: 'created', label: '新增', color: 'var(--primary)' },
                      { key: 'resolved', label: '解决', color: '#22a861' },
                    ]}
                    label="最近 14 天"
                  />
                ) : <Empty description="暂无缺陷数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
              </div>
            </div> : <Empty description="尚未创建版本" image={Empty.PRESENTED_IMAGE_SIMPLE}>{canWrite && <Button type="primary" onClick={() => navigate('/versions?open_create=1')}>创建第一个版本</Button>}</Empty>}
          </WorkspaceSection>

          <div className="dashboard-primary-grid">
            <WorkspaceSection title="风险与待办" extra={<AlertOutlined style={{ color: healthColor }} />} className="dashboard-panel">
              <List className="dashboard-list" dataSource={workItems.slice(0, 7)} locale={{ emptyText: <Empty description="当前没有待处理风险" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }} renderItem={(item: any) => <List.Item onClick={() => jump(item.target.path)}>
                <List.Item.Meta avatar={['P0', 'P1', 'P2', 'P3', 'P4'].includes(String(item.meta || '').split(' · ')[0]) ? <span className={`dashboard-risk-priority dashboard-risk-${String(item.meta).split(' · ')[0]}`}>{String(item.meta).split(' · ')[0]}</span> : <Badge color={item.severity === 'critical' ? '#b93832' : item.severity === 'warning' ? '#a96b13' : '#365d97'} />} title={<span className="dashboard-list-title">{item.title}</span>} description={item.meta} />
                <Button type="link" size="small" onClick={(event) => { event.stopPropagation(); jump(item.target.path); }}>{item.action_label}</Button>
              </List.Item>} />
            </WorkspaceSection>

            <WorkspaceSection title="最近活动" extra={<Button type="link" size="small" onClick={() => navigate('/records')}>全部记录</Button>} className="dashboard-panel">
              <List className="dashboard-list" dataSource={overview.recent_activity || []} locale={{ emptyText: <Empty description="暂无执行活动" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }} renderItem={(item: any) => <List.Item onClick={() => window.open(`/execute/${item.round_id}?case_id=${item.case_id}`, '_blank')}>
                <List.Item.Meta avatar={<span className="activity-dot" style={{ background: RESULT_COLOR[item.result] || '#7b8794' }} />} title={<span className="dashboard-list-title">{item.title}</span>} description={<span className="dashboard-activity-meta"><span>{item.execution_mode === 'automation' ? 'automation' : (item.execution_mode === 'mcp' ? executionModeTag('mcp').label : (item.executor || '手工执行'))}</span><Tag color={item.result === 'passed' ? 'success' : item.result === 'failed' ? 'error' : 'default'}>{RESULT_LABEL[item.result] || item.result}</Tag><small>{item.executed_at?.slice(5, 16)}</small></span>} />
              </List.Item>} />
            </WorkspaceSection>
          </div>

          <div className="dashboard-secondary-grid">
            <WorkspaceSection title="模块执行分布" extra={<span className="muted">当前轮次</span>}>
              <div className="module-health-list">{(overview.module_stats || []).length ? overview.module_stats.map((item: any) => { const rate = item.executed ? Math.round((item.passed / item.executed) * 100) : 0; return <button type="button" className="module-health-row" key={`${item.module_id}-${item.module_name}`} title={`${item.module_name} · 通过 ${item.passed}/${item.executed}（${rate}%）`} onClick={() => navigate(`/cases?module_id=${item.module_id || ''}`)}><span className="module-health-name">{item.module_name}</span><span className="rate-track"><span className="rate-fill" style={{ width: `${Math.max(rate, 2)}%`, background: rate >= 80 ? '#217a4b' : rate >= 50 ? '#a96b13' : '#b93832' }} /></span><span className={`module-health-rate${rate >= 100 ? ' is-complete' : ''}`}>{rate >= 100 ? <CheckCircleOutlined /> : `${rate}%`}</span><em>{item.executed}/{item.total}</em></button>; }) : <Empty description="当前轮次暂无模块数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />}</div>
            </WorkspaceSection>
            <WorkspaceSection title="优先处理未执行用例" extra={round.id ? <Button type="link" size="small" onClick={() => window.open(`/execute/${round.id}`, '_blank')}>进入执行</Button> : null}>
              <List className="dashboard-list" dataSource={overview.unexecuted_cases || []} locale={{ emptyText: <Empty description="当前轮次已全部执行" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }} renderItem={(item: any) => <List.Item onClick={() => round.id && window.open(`/execute/${round.id}?case_id=${item.id}`, '_blank')}><span className={`priority-mark priority-${item.priority}`}>{item.priority}</span><span className="dashboard-list-title">{item.title}</span><span className="muted">{item.module_name || '未分类'}</span></List.Item>} />
            </WorkspaceSection>
          </div>

          <WorkspaceSection
            title="缺陷数据概览"
            extra={<Button type="link" size="small" onClick={() => navigate('/defects')}>查看全部缺陷</Button>}
            className="defect-overview-section"
          >
            <div className="defect-overview-grid">
              {[
                { label: '缺陷总数', value: defectTotal, hint: '全部项目累计', tone: 'danger', path: '/defects' },
                { label: '待处理', value: defectOverview?.unassigned ?? 0, hint: '尚未指派处理', tone: 'warning', path: '/defects?view=unassigned' },
                { label: '我的待办', value: defectOverview?.mine ?? 0, hint: '指派给我处理', tone: 'accent', path: '/defects?view=mine' },
                { label: '已逾期', value: defectOverview?.overdue ?? 0, hint: '超过计划修复时间', tone: 'muted', path: '/defects?due=overdue' },
                { label: '3天内到期', value: defectOverview?.due_soon ?? 0, hint: '临近计划修复时间', tone: 'warning', path: '/defects?due=due_soon' },
                { label: '已解决率', value: `${defectResolvedRate}%`, hint: '已解决 / 已确认缺陷', tone: 'success', path: '/defects?status=closed' },
              ].map((item) => (
                <button key={item.label} type="button" className={`defect-overview-card is-${item.tone}`} onClick={() => navigate(item.path)}>
                  <span className="defect-overview-label"><i />{item.label}</span>
                  <strong>{item.value}</strong>
                  <small>{item.hint}</small>
                </button>
              ))}
            </div>
          </WorkspaceSection>

          <WorkspaceSection
            title="缺陷质量分析"
            extra={<Button type="link" size="small" onClick={() => navigate('/defects?tab=analytics')}>详细分析</Button>}
            className="defect-analysis-section"
          >
            <div className="defect-analysis-grid">
              {/* 左：严重程度分布 */}
              <div className="analysis-severity">
                <h4>严重程度分布</h4>
                {overview.defect_quality?.by_severity?.length > 0 ? (
                  <div className="severity-chart">
                    {(() => {
                      const maxCount = Math.max(...overview.defect_quality.by_severity.map((item: any) => item.count), 1);
                      return overview.defect_quality.by_severity.map((item: any) => (
                        <div key={item.severity} className="severity-item">
                          <span className="severity-label">{item.label}</span>
                          <div className="severity-bar-container">
                            <div
                              className={`severity-bar severity-bar-${item.severity}`}
                              style={{ width: `${(item.count / maxCount) * 100}%`, minWidth: item.count > 0 ? '28px' : '0' }}
                              title={`${item.label} ${item.count} 个`}
                            />
                            <span className="severity-count">{item.count}</span>
                          </div>
                        </div>
                      ));
                    })()}
                  </div>
                ) : <Empty description="暂无缺陷数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
              </div>

              {/* 中：Top 缺陷模块 */}
              <div className="analysis-modules">
                <h4>缺陷高发模块 Top 5</h4>
                {overview.defect_quality?.top_modules && overview.defect_quality.top_modules.length > 0 ? (
                  <div className="module-chart">
                    {overview.defect_quality.top_modules.map((item: any, index: number) => (
                      <div
                        key={item.module_id || 'uncategorized'}
                        className="module-item"
                        onClick={() => navigate(`/defects?module_id=${item.module_id || ''}`)}
                      >
                        <span className="module-rank">{index + 1}</span>
                        <span className="module-name">{item.module_name}</span>
                        <span className="module-count">{item.defect_count}</span>
                      </div>
                    ))}
                  </div>
                ) : <Empty description="暂无缺陷数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
              </div>

              {/* 右：平均解决时长 */}
              <div className="analysis-timing">
                <h4>平均解决时长</h4>
                {overview.defect_quality?.avg_resolution_hours !== undefined ? (
                  <>
                    <div className="timing-metric">
                      <span className="timing-value">{overview.defect_quality.avg_resolution_hours}</span>
                      <span className="timing-unit">小时</span>
                    </div>
                    <div className="timing-hint">
                      从创建到解决的平均耗时，不含无效和重复缺陷
                    </div>
                  </>
                ) : <Empty description="暂无数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
              </div>
            </div>
          </WorkspaceSection>

          {/* 我的项目快速切换 */}
          {projects.filter((p: Project) => p.status === 'active' && p.id !== project?.id).length > 0 && (
            <WorkspaceSection
              title="我的项目"
              extra={<Button type="link" size="small" onClick={() => { setStatusFilter('all'); setTimeout(() => { projectsTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 100); }}>管理全部项目 →</Button>}
              className="my-projects-section"
            >
              <div className="project-cards">
                {projects
                  .filter((p: Project) => p.status === 'active' && p.id !== project?.id)
                  .slice(0, 6)
                  .map((p: Project) => (
                    <div
                      key={p.id}
                      className="project-card"
                      onClick={async () => {
                        // 切换即真实等待数据加载完成（selectProject 内含 loadOverview），
                        // 不再用 100ms 假延时伪装过渡；overview 由 effect 随 project 变化重拉
                        setProjectSwitching(true);
                        try {
                          await selectProject(p);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        } finally {
                          setProjectSwitching(false);
                        }
                      }}
                    >
                      <div className="project-card-icon"><AppstoreOutlined /></div>
                      <div className="project-card-name">{p.name}</div>
                      <div className="project-card-meta">
                        {(p as any).case_count || 0} 用例 · {(p as any).version_count || 0} 版本
                      </div>
                    </div>
                  ))}
              </div>
            </WorkspaceSection>
          )}
        </div>
  );
}
