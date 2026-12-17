/** 我的工作台：焦点式个人工作台，所有操作保留加载/反馈/刷新闭环与上下文。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Empty, List, Segmented, Skeleton, Space, Tag, Tooltip, message } from 'antd';
import { ReloadOutlined, ArrowRightOutlined, CheckOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { formatDate } from '../shared/lib/date';
import { errorText } from '../shared/lib/errorText';
import { isSystemAdmin } from '../shared/lib/permissions';
import { useStore } from '../entities/session';
import { Metric, MetricStrip, PageFrame, WorkspaceSection } from '../shared/ui';
import { TrendAreaChart, TrendLegend } from '../shared/ui';
import { formatActivityTime, formatExactMessageTime } from '../features/ai';
import {
  ACTIVITY_PAGE_SIZE, DEFECT_PAGE_SIZE,
  DEFAULT_FILTERS, QuickTransitionModal, RANGE_OPTIONS,
  deltaText, markAllWorkspaceNotificationsRead,
  markWorkspaceNotificationRead, readMyWorkspace,
  workspaceQuery,
  WorkspaceActivityPanel, WorkspaceDefectPanel,
  type ActivityItem, type ActivityKind, type DefectScope, type FocusItem,
  type WorkspaceData, type WorkspaceDefect, type WorkspaceFilters, type WorkspaceRange,
} from '../features/workspace';
import './MyWorkspace.css';

type LoadMode = 'full' | 'refresh' | 'defects' | 'activity';

export default function MyWorkspace() {
  const navigate = useNavigate();
  const user = useStore((s) => s.user);
  const project = useStore((s) => s.project);
  const setProject = useStore((s) => s.setProject);
  const projects = useStore((s) => s.projects);
  const [filters, setFilters] = useState<WorkspaceFilters>(DEFAULT_FILTERS);
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [defectsLoading, setDefectsLoading] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [error, setError] = useState('');
  const [transitionDefect, setTransitionDefect] = useState<WorkspaceDefect | null>(null);
  const [readAllBusy, setReadAllBusy] = useState(false);
  const requestSeq = useRef(0);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  // 工作台是跨项目个人汇总：不随侧栏项目过滤，与旧版口径一致，避免数字随项目切换骤变造成失真。
  const load = useCallback(async (mode: LoadMode, nextFilters?: WorkspaceFilters) => {
    const active = nextFilters || filtersRef.current;
    const seq = ++requestSeq.current;
    if (mode === 'full') setLoading(true);
    if (mode === 'refresh') setRefreshing(true);
    if (mode === 'defects') setDefectsLoading(true);
    if (mode === 'activity') setActivityLoading(true);
    setError('');
    try {
      const { data: result } = await readMyWorkspace(workspaceQuery(active));
      if (seq !== requestSeq.current) return;
      setData(result);
    } catch (err: any) {
      if (seq !== requestSeq.current) return;
      setError(errorText(err, '工作台数据加载失败'));
    } finally {
      if (seq !== requestSeq.current) return;
      setLoading(false);
      setRefreshing(false);
      setDefectsLoading(false);
      setActivityLoading(false);
    }
  }, []);

  useEffect(() => { void load('full', filtersRef.current); }, [load]);

  /** 改筛选：只切对应区块的加载态，保留其他区块当前数据与滚动位置。 */
  const updateFilters = (patch: Partial<WorkspaceFilters>, mode: LoadMode) => {
    const next = { ...filtersRef.current, ...patch };
    filtersRef.current = next;
    setFilters(next);
    void load(mode, next);
  };

  const refresh = () => {
    void load(data ? 'refresh' : 'full', filtersRef.current);
  };

  const openDefects = (query: string) => navigate(`/defects${query}`);
  const openCases = (query: string) => navigate(`/cases${query}`);

  /** 通知深链沿用通知中心口径：先切项目再跳转，保证目标页筛选参数生效。 */
  const openActivity = async (item: ActivityItem) => {
    if (!item.link) {
      message.info('这条通知没有关联的业务对象');
      return;
    }
    if (item.unread && item.notification_id) {
      try {
        await markWorkspaceNotificationRead(item.notification_id);
        setData((current) => current && ({
          ...current,
          activity_unread: Math.max(0, current.activity_unread - 1),
          activity: current.activity.map((entry) => entry.id === item.id ? { ...entry, unread: false, read_at: new Date().toISOString() } : entry),
        }));
      } catch {
        message.warning('标记已读失败，已为你打开详情');
      }
    }
    const targetProject = item.project_id ? projects.find((p) => p.id === item.project_id) : null;
    if (targetProject && targetProject.id !== project?.id) setProject(targetProject);
    if (item.link.startsWith('/execute/')) window.open(item.link, '_blank');
    else navigate(item.link);
  };

  const markAllRead = async () => {
    if (!data?.activity_unread) return;
    setReadAllBusy(true);
    try {
      await markAllWorkspaceNotificationsRead();
      setData((current) => current && ({
        ...current,
        activity_unread: 0,
        activity: current.activity.map((entry) => entry.kind === 'notification' ? { ...entry, unread: false } : entry),
      }));
      message.success('已将通知全部标为已读');
    } catch {
      message.error('操作失败，请稍后重试');
    } finally {
      setReadAllBusy(false);
    }
  };

  const onTransitionDone = () => load('defects', filtersRef.current);

  const deltaBadge = (key: string) => {
    const text = deltaText(data?.deltas?.[key]);
    return text ? <span className="ws-delta">{text}</span> : null;
  };

  const header = (
    <Space size={8} wrap>
      <Segmented
        size="small"
        value={filters.range}
        options={RANGE_OPTIONS}
        onChange={(value) => updateFilters({ range: value as WorkspaceRange, defectPage: 1, activityPage: 1 }, 'refresh')}
      />
            <Tooltip title={data ? `最近更新 ${formatDate(data.scope.generated_at, 'HH:mm:ss')}` : '刷新数据'}>
        <Button size="small" icon={<ReloadOutlined spin={refreshing} />} loading={refreshing} onClick={refresh}>刷新</Button>
      </Tooltip>
    </Space>
  );

  const subtitle = (
    <span className="ws-header-subtitle">
          {isSystemAdmin(user) && (
        <>
          <Tag color="blue" className="ws-role-tag">管理员</Tag>
          <span className="ws-header-divider">·</span>
        </>
      )}
      跨项目汇总
      <span className="ws-header-divider">·</span>
      {data?.scope.range_label || '本周'}口径
    </span>
  );

  if (loading && !data) {
    return (
      <PageFrame className="my-workspace-page" title="我的工作台" subtitle={subtitle} actions={header}>
        <WorkspaceSection><Skeleton active paragraph={{ rows: 10 }} /></WorkspaceSection>
      </PageFrame>
    );
  }

  if (error && !data) {
    return (
      <PageFrame className="my-workspace-page" title="我的工作台" subtitle={subtitle} actions={header}>
        <Alert type="error" showIcon message="工作台加载失败" description={error}
          action={<Button size="small" onClick={() => void load('full', filtersRef.current)}>重试</Button>} />
      </PageFrame>
    );
  }

  const d = data as WorkspaceData;
  const defectMaxPage = Math.max(1, Math.ceil(d.defect_total / DEFECT_PAGE_SIZE));
  const activityMaxPage = Math.max(1, Math.ceil(d.activity_total / ACTIVITY_PAGE_SIZE));

  return (
    <PageFrame className="my-workspace-page" title="我的工作台" subtitle={subtitle} actions={header}>
      {error && <Alert type="warning" showIcon message="刷新失败，当前显示上一次成功加载的数据" description={error}
        action={<Button size="small" onClick={refresh}>重试</Button>} className="ws-stale-alert" />}

      {/* 焦点区：一句话结论 + 三个可直接推进的下一步 */}
      <section className="ws-focus" aria-label="今天先做什么">
        <div className="ws-focus-intro">
          <div className="ws-focus-eyebrow">今天先做什么</div>
          <h3>{d.defect_counts.assigned + d.defect_counts.verify > 0
            ? `有 ${d.defect_counts.assigned} 个缺陷待处理、${d.defect_counts.verify} 个待验证`
            : '当前没有待办缺陷，保持节奏'}</h3>
          {d.defect_counts.overdue > 0 && <p>其中 {d.defect_counts.overdue} 个已逾期，建议优先处理。</p>}
        </div>
        <div className="ws-focus-items">
          {d.focus_items.map((item: FocusItem) => (
            <button key={item.key} type="button" className={`ws-focus-card is-${item.tone}`} onClick={() => navigate(item.link)}>
              <span className="ws-focus-card-label">{item.label}</span>
              <span className="ws-focus-card-value">{item.value}</span>
              <span className="ws-focus-card-hint">{item.hint}<ArrowRightOutlined /></span>
            </button>
          ))}
        </div>
      </section>

      {/* 6 张指标卡：保留既有跳转，时间型指标带上期环比 */}
      <MetricStrip className="metric-strip-six ws-metrics">
        <Metric label="我的用例" value={d.my_cases_count} tone="accent" hint="我负责的有效用例" onClick={() => openCases(`?author_user_ids=${user?.id ?? ''}`)} />
        <Metric label="我的缺陷" value={d.my_defects_count} tone={d.my_defects_count ? 'danger' : 'success'} hint="指派给我或待我验证" onClick={() => openDefects('?view=mine')} />
        <Metric label="待我验证" value={d.pending_verify_count} tone={d.pending_verify_count ? 'warning' : 'success'} hint="已解决等待验证关闭" onClick={() => openDefects('?status=pending_verification')} />
        <Metric label="范围内执行" value={d.executed_this_week} tone="default" hint={<>我提交的执行记录{deltaBadge('executed_this_week')}</>} onClick={() => navigate('/records')} />
        <Metric label="范围内创建" value={d.created_this_week} tone="default" hint={<>我新建的用例与缺陷{deltaBadge('created_this_week')}</>} onClick={() => openCases(`?author_user_ids=${user?.id ?? ''}`)} />
        <Metric label="范围内验证" value={d.verified_this_week} tone="success" hint={<>我验证关闭的缺陷{deltaBadge('verified_this_week')}</>} onClick={() => openDefects(`?verifier_user_id=${user?.id ?? ''}`)} />
      </MetricStrip>

      <div className="ws-primary-grid">
        <WorkspaceDefectPanel
          defects={d.my_defects}
          total={d.defect_total}
          counts={d.defect_counts}
          scope={filters.defectScope}
          page={filters.defectPage}
          maxPage={defectMaxPage}
          loading={defectsLoading}
          onOpenAll={() => openDefects('?view=mine')}
          onScopeChange={(scope) => updateFilters({ defectScope: scope, defectPage: 1 }, 'defects')}
          onPageChange={(page) => updateFilters({ defectPage: page }, 'defects')}
          onOpen={(id) => navigate(`/defects/${id}`)}
          onTransition={(item) => setTransitionDefect(item)}
        />

        <div className="ws-side-column">
          {/* 我的节奏：图例随实际有数据的系列显示，避免"有图例无图线" */}
          <WorkspaceSection className="ws-panel ws-trend-panel" title="我的节奏" extra={<TrendLegend points={d.trend} series={TREND_SERIES_META} />}>
            <TrendAreaChart points={d.trend} series={TREND_SERIES_META} label={d.scope.range_label} />
          </WorkspaceSection>

          {/* 我的用例：保留既有列表，键盘可达 */}
          <WorkspaceSection className="ws-panel ws-cases-panel" title="我的用例" extra={<Button type="link" size="small" onClick={() => openCases(`?author_user_ids=${user?.id ?? ''}`)}>进入用例库</Button>}>
            <div className="ws-panel-body">
              {d.my_cases.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无负责的用例" className="ws-empty" />
              ) : (
                <List className="ws-case-list" dataSource={d.my_cases} renderItem={(item) => (
                  <List.Item role="button" tabIndex={0} onClick={() => navigate(`/cases/${item.id}`)}
                    onKeyDown={(event) => { if (event.key === 'Enter') navigate(`/cases/${item.id}`); }}>
                    <List.Item.Meta
                      title={<span className="ws-case-title">{item.external_id && <b className="mono">{item.external_id}</b>}<span title={item.title}>{item.title}</span></span>}
                      description={<span className="ws-case-meta">{item.priority} · {item.module_name} · 更新于 {formatActivityTime(item.updated_at)}</span>}
                    />
                  </List.Item>
                )} />
              )}
            </div>
          </WorkspaceSection>
        </div>
      </div>

      <WorkspaceActivityPanel
        activity={d.activity}
        total={d.activity_total}
        unread={d.activity_unread}
        kind={filters.activityKind}
        page={filters.activityPage}
        maxPage={activityMaxPage}
        loading={activityLoading}
        markAllBusy={readAllBusy}
        onKindChange={(kind) => updateFilters({ activityKind: kind, activityPage: 1 }, 'activity')}
        onPageChange={(page) => updateFilters({ activityPage: page }, 'activity')}
        onOpen={(item) => void openActivity(item)}
        onMarkAllRead={() => void markAllRead()}
      />

      <QuickTransitionModal defect={transitionDefect} projectId={project?.id || null}
        onClose={() => setTransitionDefect(null)} onDone={onTransitionDone} />
    </PageFrame>
  );
}

const TREND_SERIES_META: Array<{ key: 'executed' | 'created'; label: string; color: string }> = [
  { key: 'executed', label: '执行', color: 'var(--primary)' },
  { key: 'created', label: '新建', color: 'var(--success)' },
];
