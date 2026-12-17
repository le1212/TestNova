/** 缺陷质量分析内容区：发布门禁、分布与趋势。作为「缺陷管理」页的「质量分析」页签内容使用。 */
import {
  useEffect,
  useMemo,
  useState } from 'react';
import { Button,
  DatePicker,
  Select,
  Space,
  Table,
  Tooltip,
  Statistic,
  Progress,
  Empty,
} from 'antd';
import { CheckCircleOutlined, ClockCircleOutlined, DownloadOutlined, ExclamationCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION, Metric, WorkspaceSection } from '../../../shared/ui';
import dayjs, { Dayjs } from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { fetchDefectAnalytics, fetchQualityGate, fetchProjectVersions } from '../api/analyticsClient';
import { useStore } from '../../../entities/session';
import { AiCaseParseDrawer } from '../../../features/ai';

import { SEVERITY_LABEL, STATUS_LABEL } from '../../../entities/defect';
import { PRIORITY_ORDER } from '../../../shared/config/priority';
// 状态按缺陷生命周期排序（漏斗视角）；严重度/优先级是有序维度，颜色表达严重程度
const STATUS_LIFECYCLE = ['new', 'pending_confirmation', 'acknowledged', 'in_progress', 'resolved', 'pending_verification', 'deferred', 'reopened', 'closed'];
const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'];
const SEVERITY_COLOR: Record<string, string> = { critical: '#dc2626', high: '#ea8a1f', medium: '#2f6bff', low: '#98a2b3' };
const PRIORITY_COLOR: Record<string, string> = { P0: '#dc2626', P1: '#ea8a1f', P2: '#2f6bff', P3: '#98a2b3' };

// 无样本时显示 — 而不是误导性的 0
function duration(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  if (value < 60) return `${Math.round(value)} 秒`;
  if (value < 3600) return `${Math.round(value / 60)} 分钟`;
  return `${(value / 3600).toFixed(1)} 小时`;
}

export default function DefectAnalytics() {
  const { project } = useStore();
  const navigate = useNavigate();
  const [versions, setVersions] = useState<any[]>([]);
  const [versionId, setVersionId] = useState<number | undefined>();
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null]>([null, null]);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [gate, setGate] = useState<any>(null);

  const load = async () => {
    if (!project) return;
    setLoading(true);
    try {
      const params: any = { project_id: project.id };
      if (versionId) params.version_id = versionId;
      if (range[0]) params.start_date = range[0]!.format('YYYY-MM-DD');
      if (range[1]) params.end_date = range[1]!.format('YYYY-MM-DD');
      const [analytics, gateData] = await Promise.all([fetchDefectAnalytics(params), fetchQualityGate(project.id)]);
      setData(analytics); setGate(gateData);
    } finally { setLoading(false); }
  };

  useEffect(() => { if (!project) return; fetchProjectVersions(project.id).then((rows) => setVersions(rows || [])); }, [project?.id]);
  useEffect(() => { void load(); }, [project?.id, versionId, range[0]?.valueOf(), range[1]?.valueOf()]);

  // 下钻：携带当前版本筛选跳转到缺陷队列
  const drill = (query: string) => navigate(`/defects?${query}${versionId ? `&version_id=${versionId}` : ''}`);

  const maxTrend = useMemo(() => Math.max(1, ...(data?.trend || []).flatMap((item: any) => [Number(item.created || 0), Number(item.resolved || 0)])), [data]);
  const exportCsv = () => {
    if (!data) return;
    const lines = [['日期', '新增', '解决', '关闭'], ...(data.trend || []).map((item: any) => [item.date, item.created, item.resolved, item.closed])];
    const blob = new Blob(['\uFEFF' + lines.map((line) => line.join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `缺陷质量分析_${dayjs().format('YYYYMMDD_HHmm')}.csv`; anchor.click(); URL.revokeObjectURL(url);
  };

  const kpis = [
    { label: '缺陷总数', value: data?.counters?.total || 0, tone: 'accent' as const, href: '/defects', hint: '当前筛选范围内的全部缺陷' },
    { label: '未分配', value: data?.counters?.unassigned || 0, tone: 'warning' as const, href: '/defects?view=unassigned', hint: '处理中且尚未指定负责人的缺陷' },
    { label: '已逾期', value: data?.counters?.overdue || 0, tone: 'danger' as const, href: '/defects?due=overdue', hint: '已开放且计划修复日期已过' },
    { label: '临期', value: data?.counters?.due_soon || 0, tone: 'warning' as const, href: '/defects?due=due_soon', hint: '3 天内到达计划修复日期' },
    { label: '重开', value: data?.counters?.reopened || 0, href: '/defects?status=reopened', hint: '修复后再次打开的缺陷' },
    { label: '长期未处理', value: data?.counters?.long_open || 0, tone: 'danger' as const, href: '/defects?view=long_open', hint: '开放状态超过 14 天' },
  ];

  // 分布行：固定语义顺序（状态=生命周期漏斗，严重度/优先级=从重到轻），补全零值行，行可下钻
  const orderedRows = (rows: any[], order: readonly string[]) => order.map((value) => {
    const hit = (rows || []).find((row) => row.value === value);
    return { value, count: Number(hit?.count || 0) };
  });
  const severityRows = orderedRows(data?.by_severity || [], SEVERITY_ORDER);
  const priorityRows = orderedRows(data?.by_priority || [], PRIORITY_ORDER);
  const statusRows = orderedRows(data?.by_status || [], STATUS_LIFECYCLE);
  const severityTotal = severityRows.reduce((sum, row) => sum + row.count, 0) || 1;
  const priorityTotal = priorityRows.reduce((sum, row) => sum + row.count, 0) || 1;
  const statusTotal = statusRows.reduce((sum, row) => sum + row.count, 0) || 1;

  const trend = (data?.trend || []).slice(-30);
  const netOf = (item: any) => Number(item.created || 0) - Number(item.resolved || 0);

  return <div className="defect-analytics-page">
    <div className="defect-analytics-toolbar">
      <Space wrap>
        <Tooltip title="AI 助手：基于当前页面问答与检索"><Button type="primary" ghost icon={<GrokBall emotion={GROK_EMOTION.curious} size={18} lite />} aria-label="AI 助手" onClick={() => setAiOpen(true)} /></Tooltip>
        <Select allowClear placeholder="选择版本" style={{ width: 180 }} value={versionId} options={versions.map((item) => ({ value: item.id, label: item.name }))} onChange={setVersionId} />
        <DatePicker.RangePicker value={range} onChange={(value) => setRange(value as [Dayjs | null, Dayjs | null])} />
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>刷新数据</Button>
        <Button icon={<DownloadOutlined />} onClick={exportCsv} disabled={!data}>导出 CSV</Button>
      </Space>
    </div>
    {!data && !loading ? <Empty description="暂无缺陷分析数据" /> : <>
      <div className={`defect-verdict-banner ${gate?.pass ? 'is-pass' : 'is-blocked'}`}>
        <span className="defect-verdict-icon">{gate?.pass ? <CheckCircleOutlined /> : <ExclamationCircleOutlined />}</span>
        <strong>{gate?.pass ? '可以发布' : '暂缓发布'}</strong>
        <span className="defect-verdict-reason">{gate?.pass ? '当前范围内没有触发发布门禁的缺陷。' : '存在需要处理或确认的风险项，建议先完成闭环。'}</span>
        <div className="defect-verdict-links">
          <Button size="small" type="link" onClick={() => navigate('/defects?priority=P0,P1')}>高优先级未关闭 <b>{gate?.blockers?.p0p1 || 0}</b></Button>
          <Button size="small" type="link" onClick={() => navigate('/defects?due=overdue')}>已逾期 <b>{gate?.blockers?.overdue || 0}</b></Button>
          <Button size="small" type="link" onClick={() => navigate('/defects?status=pending_verification')}>待验证 <b>{gate?.blockers?.pending_verification || 0}</b></Button>
        </div>
      </div>

      <div className="defect-analytics-metric-rail">
        {kpis.map((kpi) => (
          <Tooltip key={kpi.label} title={kpi.hint}>
            <div className="defect-kpi" role="button" tabIndex={0} onClick={() => navigate(kpi.href)} onKeyDown={(e) => { if (e.key === 'Enter') navigate(kpi.href); }}>
              <Metric label={kpi.label} value={kpi.value} tone={kpi.tone} />
            </div>
          </Tooltip>
        ))}
      </div>

      <div className="defect-analytics-grid defect-analytics-grid-primary">
        <WorkspaceSection title={<span><ClockCircleOutlined /> 处理效率</span>}>
          <div className="defect-analytics-stats">
            <Statistic title="平均首次响应" value={duration(data?.timing?.avg_first_response_seconds)} />
            <Statistic title="平均解决时间" value={duration(data?.timing?.avg_resolution_seconds)} />
            <Tooltip title={data?.timing?.avg_verification_seconds ? '' : '暂无已完成验证的缺陷，无法计算'}>
              <div><Statistic title="平均验证耗时" value={duration(data?.timing?.avg_verification_seconds)} /></div>
            </Tooltip>
          </div>
        </WorkspaceSection>
        <WorkspaceSection title="版本分布">
          <Table size="small" rowKey="id" pagination={false} dataSource={data?.by_version || []} columns={[{ title: '版本', dataIndex: 'name' }, { title: '缺陷数', dataIndex: 'count', width: 90, align: 'right', render: (value: number, row: any) => <a onClick={() => navigate(`/defects?version_id=${row.id}`)}>{value}</a> }]} />
        </WorkspaceSection>
      </div>

      <div className="defect-analytics-grid defect-analytics-grid-breakdown">
        <WorkspaceSection title="状态分布">
          <div className="defect-distribution">
            {statusRows.map((row) => (
              <Tooltip key={row.value} title={`查看${STATUS_LABEL[row.value] || row.value}的缺陷`}>
                <div className={`defect-distribution-row is-clickable${row.count ? '' : ' is-empty'}`} onClick={() => row.count && drill(`status=${row.value}`)}>
                  <span>{STATUS_LABEL[row.value] || row.value}</span>
                  <div className="defect-order-bar"><span style={{ width: `${Math.max(2, Math.round((row.count / statusTotal) * 100))}%`, background: row.count ? 'var(--primary)' : '#eef1f5' }} /></div>
                  <b style={row.count ? undefined : { color: '#c0c7d1' }}>{row.count}</b>
                </div>
              </Tooltip>
            ))}
          </div>
        </WorkspaceSection>
        <WorkspaceSection title="严重度分布">
          <div className="defect-distribution">
            {severityRows.map((row) => (
              <Tooltip key={row.value} title={`查看${SEVERITY_LABEL[row.value]}严重度的缺陷`}>
                <div className={`defect-distribution-row is-clickable${row.count ? '' : ' is-empty'}`} onClick={() => row.count && drill(`severity=${row.value}`)}>
                  <span>{SEVERITY_LABEL[row.value] || row.value}</span>
                  <div className="defect-order-bar"><span style={{ width: `${Math.max(2, Math.round((row.count / severityTotal) * 100))}%`, background: SEVERITY_COLOR[row.value] }} /></div>
                  <b>{row.count}</b>
                </div>
              </Tooltip>
            ))}
          </div>
        </WorkspaceSection>
        <WorkspaceSection title="优先级分布">
          <div className="defect-distribution">
            {priorityRows.map((row) => (
              <Tooltip key={row.value} title={`查看${row.value}优先级的缺陷`}>
                <div className={`defect-distribution-row is-clickable${row.count ? '' : ' is-empty'}`} onClick={() => row.count && drill(`priority=${row.value}`)}>
                  <span>{row.value}</span>
                  <div className="defect-order-bar"><span style={{ width: `${Math.max(2, Math.round((row.count / priorityTotal) * 100))}%`, background: PRIORITY_COLOR[row.value] }} /></div>
                  <b>{row.count}</b>
                </div>
              </Tooltip>
            ))}
          </div>
        </WorkspaceSection>
      </div>

      <WorkspaceSection title="新增与解决趋势" extra={<span className="section-note">最近 30 天</span>}>
        <div className="defect-trend-list">
          {trend.map((item: any) => (
            <div className="defect-trend-row" key={item.date}>
              <span className="mono">{item.date}</span>
              <div className="defect-trend-dual">
                <div className="defect-trend-line" title={`新增 ${item.created || 0}`}>
                  <span className="defect-trend-bar is-created"><span style={{ width: `${Math.max(3, (Number(item.created || 0) / maxTrend) * 100)}%` }} /></span>
                  <b>{item.created || 0}</b>
                </div>
                <div className="defect-trend-line" title={`解决 ${item.resolved || 0}`}>
                  <span className="defect-trend-bar is-resolved"><span style={{ width: `${Math.max(3, (Number(item.resolved || 0) / maxTrend) * 100)}%` }} /></span>
                  <b>{item.resolved || 0}</b>
                </div>
              </div>
              <span className={`defect-trend-net${netOf(item) > 0 ? ' is-up' : ''}`}>{netOf(item) > 0 ? `+${netOf(item)}` : netOf(item)}</span>
            </div>
          ))}
          {!trend.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" />}
        </div>
      </WorkspaceSection>

      <WorkspaceSection title="报告人 × 解决人" extra={<span className="section-note">已解决算给解决者，未解决算给当前负责人</span>}>
        <Table
          size="small"
          rowKey={(row: any) => `${row.reporter_id ?? 'none'}-${row.resolver_name ?? 'none'}`}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          dataSource={data?.reporter_resolver || []}
          columns={[
            { title: '报告人', dataIndex: 'reporter_name', render: (value: string | null) => value || '未记录' },
            { title: '解决人', dataIndex: 'resolver_name', render: (value: string | null) => value || '未指派' },
            { title: '缺陷数', dataIndex: 'count', width: 90, align: 'right' },
          ]}
        />
      </WorkspaceSection>
    </>}
    {project && <AiCaseParseDrawer open={aiOpen} projectId={project.id} onClose={() => setAiOpen(false)} getPageContext={() => ({ page: 'quality_analytics', version_id: versionId, date_range: range[0] || range[1] ? [range[0]?.format('YYYY-MM-DD'), range[1]?.format('YYYY-MM-DD')] : undefined })} />}
  </div>;
}
