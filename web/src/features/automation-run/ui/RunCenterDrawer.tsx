/**
 * 运行中心抽屉：历次场景运行列表 + 单次运行详情（实时轮询至终态）。
 * 支持取消运行、重跑失败项；运行终态后回调 onRunSettled 让列表刷新（保持页面选中上下文）。
 */
import { useEffect, useRef, useState } from 'react';
import { App as AntApp, Button, Drawer, Empty, Progress, Space, Table, Tabs, Tag, Tooltip } from 'antd';
import { ArrowLeftOutlined, RedoOutlined, StopOutlined } from '@ant-design/icons';
import { cancelAutomationRun, getAutomationRun, listAutomationRunItems, listAutomationRuns, retryFailedAutomationRun } from '../../../entities/automation';
import { errorText } from '../../../shared/lib/errorText';

type RunRow = {
  id: number; trigger_type: string; status: string; environment_name: string; schedule_id?: number | null;
  total_count: number; passed_count: number; failed_count: number; error_count: number;
  started_at: string | null; finished_at: string | null; created_at: string; creator_name: string | null;
};

/** 触发来源文案：schedule_id 非空即定时任务发起（trigger_type 仍是 batch），优先于手动批量。 */
const triggerLabel = (run: RunRow) => (run.schedule_id ? '定时' : run.trigger_type === 'batch' ? '批量' : '单独');
type RunItemRow = {
  id: number; scenario_id: number | null; scenario_name: string | null; revision_no: number | null;
  format: string; status: string; result: string | null; duration_ms: number; error_message: string | null;
  log_text: string; artifacts: Array<{ kind?: string; stored_name?: string; filename?: string; mime?: string }>;
  attempts: Array<{ id: number; attempt_no: number; status: string; result: string | null; duration_ms: number; error_message: string | null; log_text: string; artifacts: Array<{ kind?: string; stored_name?: string; filename?: string; mime?: string }> }>;
};

const RUN_STATUS_LABEL: Record<string, { text: string; color: string }> = {
  queued: { text: '排队中', color: 'default' },
  running: { text: '运行中', color: 'processing' },
  completed: { text: '已完成', color: 'success' },
  failed: { text: '未全部通过', color: 'error' },
  cancelled: { text: '已取消', color: 'default' },
};
const FORMAT_LABEL: Record<string, string> = { steps: '步骤编排', script: 'Playwright 脚本', api: '接口流程' };
const PENDING_STATES = ['queued', 'running'];

/** 附件直显地址（服务端 ?token= 认证先例，支持 <img>/下载）。 */
const attachmentUrl = (storedName: string) => `/api/execution/attachments/${storedName}?token=${localStorage.getItem('tcm_token') || ''}`;

function ResultTag({ result, status }: { result: string | null; status: string }) {
  if (result === 'passed') return <Tag color="green" style={{ marginRight: 0 }}>通过</Tag>;
  if (result === 'failed') return <Tag color="red" style={{ marginRight: 0 }}>失败</Tag>;
  if (status === 'error') return <Tag color="volcano" style={{ marginRight: 0 }}>错误</Tag>;
  if (status === 'skipped') return <Tag style={{ marginRight: 0 }}>已跳过</Tag>;
  return <Tag style={{ marginRight: 0 }}>等待中</Tag>;
}

export default function RunCenterDrawer(props: {
  open: boolean;
  onClose: () => void;
  projectId: number;
  focusRunId: number | null;
  onRunSettled: () => void;
}) {
  const { open, onClose, projectId, focusRunId, onRunSettled } = props;
  const { message, modal } = AntApp.useApp();
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [detail, setDetail] = useState<{ run: RunRow; items: RunItemRow[] } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settledRef = useRef(false);

  /** 并行拉取运行详情（run 行 + 明细 items），轮询与首次打开共用同一条取数路径。 */
  const fetchRunDetail = (runId: number) =>
    Promise.all([
      getAutomationRun(runId),
      listAutomationRunItems(runId),
    ]).then(([{ data: run }, { data: items }]) => ({ run: run as RunRow, items: (items || []) as RunItemRow[] }));

  const loadRuns = () => {
    if (!projectId) return;
    listAutomationRuns(projectId)
      .then(({ data }) => setRuns(data || []))
      .catch(() => setRuns([]));
  };

  useEffect(() => {
    if (open) { loadRuns(); if (focusRunId) openDetail(focusRunId); else setDetail(null); }
    return () => { if (pollTimer.current) clearTimeout(pollTimer.current); };
  }, [open, focusRunId, projectId]);

  /** 详情轮询：queued/running 时 1s 递归拉取；运行状态与计数随 items 一并刷新（终态才亮出取消/重跑的正确形态）。 */
  const pollDetail = (runId: number) => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = setTimeout(() => {
      if (settledRef.current) return;
      fetchRunDetail(runId).then(({ run, items }) => {
        setDetail((prev) => (prev && prev.run.id === runId ? { run, items } : prev));
        const pending = PENDING_STATES.includes(run.status) || items.some((item) => PENDING_STATES.includes(item.status));
        if (pending) pollDetail(runId);
        else if (!settledRef.current) { settledRef.current = true; onRunSettled(); loadRuns(); }
      }).catch(() => {});
    }, 1000);
  };

  const openDetail = (runId: number) => {
    setLoadingDetail(true);
    settledRef.current = false;
    fetchRunDetail(runId).then(({ run, items }) => {
      setDetail({ run, items });
      if (PENDING_STATES.includes(run.status)) pollDetail(runId);
      else settledRef.current = true;
    }).catch(() => message.error('运行详情加载失败'))
      .finally(() => setLoadingDetail(false));
  };

  const backToList = () => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    setDetail(null);
    loadRuns();
  };

  const cancelRun = (run: RunRow) => {
    modal.confirm({
      title: `取消运行 #${run.id}？`,
      content: '排队中的场景将被跳过，正在运行的场景会被中止。',
      okText: '取消运行',
      okButtonProps: { danger: true },
      cancelText: '继续运行',
      onOk: async () => {
        try {
          await cancelAutomationRun(run.id);
          message.success('已请求取消');
          if (detail?.run.id === run.id) openDetail(run.id); else loadRuns();
        } catch (error: any) { message.error(errorText(error, '取消失败')); }
      },
    });
  };

  const retryFailed = (run: RunRow) => {
    retryFailedAutomationRun(run.id)
      .then(({ data }) => {
        message.success(`已提交重跑运行 #${data.id}（${data.total_count} 个失败场景）`);
        openDetail(data.id);
      })
      .catch((error: any) => message.error(errorText(error, '重跑失败')));
  };

  const runProgress = (run: RunRow) => {
    const done = run.total_count - Math.max(0, run.total_count - run.passed_count - run.failed_count - run.error_count);
    return { percent: run.total_count ? Math.round((Math.min(done, run.total_count) / run.total_count) * 100) : 0 };
  };

  const renderDetail = () => {
    if (!detail) return null;
    const { run, items } = detail;
    const statusMeta = RUN_STATUS_LABEL[run.status] || RUN_STATUS_LABEL.queued;
    const pending = PENDING_STATES.includes(run.status);
    return (
      <>
        <div className="automation-run-detail-head">
          <Button type="text" size="small" icon={<ArrowLeftOutlined />} aria-label="返回运行列表" onClick={backToList} />
          <Space size={8} wrap>
            <strong>运行 #{run.id}</strong>
            <Tag color={statusMeta.color} style={{ marginRight: 0 }}>{statusMeta.text}</Tag>
            <Tag style={{ marginRight: 0 }}>{triggerLabel(run)} · {run.total_count} 个场景</Tag>
            <span className="muted">{run.environment_name ? `环境 ${run.environment_name}` : '未指定环境'} · {run.creator_name || '未知'} · {(run.created_at || '').slice(0, 19)}</span>
          </Space>
          <Space size={8} style={{ marginInlineStart: 'auto' }}>
            {pending && <Button size="small" danger icon={<StopOutlined />} onClick={() => cancelRun(run)}>取消运行</Button>}
            {!pending && (run.failed_count > 0 || run.error_count > 0) && (
              <Button size="small" icon={<RedoOutlined />} onClick={() => retryFailed(run)}>重跑失败项</Button>
            )}
          </Space>
        </div>
        {pending && <Progress className="automation-run-progress" percent={runProgress(run).percent} size="small" strokeColor="#2e6be6" />}
        <Table
          className="automation-run-items"
          size="small"
          rowKey="id"
          dataSource={items}
          pagination={false}
          expandable={{
            defaultExpandAllRows: false,
            expandedRowRender: (item: RunItemRow) => (
              <div className="automation-run-item-detail">
                {item.attempts.length > 1 && <div className="muted">共 {item.attempts.length} 次尝试（含重试）</div>}
                <pre className="automation-run-log">{item.log_text || item.error_message || '（无日志输出）'}</pre>
                {item.artifacts.map((artifact) => artifact.stored_name && /\.(png|jpe?g)$/i.test(artifact.stored_name) ? (
                  <img key={artifact.stored_name} src={attachmentUrl(artifact.stored_name)} alt={artifact.filename || '运行截图'} className="automation-run-shot" />
                ) : null)}
                {item.artifacts.some((artifact) => artifact.kind === 'trace') && (
                  <div>
                    {item.artifacts.filter((artifact) => artifact.kind === 'trace' && artifact.stored_name).map((artifact) => (
                      <a key={artifact.stored_name} href={attachmentUrl(artifact.stored_name!)} target="_blank" rel="noreferrer">下载 Trace（{artifact.filename}）</a>
                    ))}
                  </div>
                )}
              </div>
            ),
          }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该运行没有场景明细" /> }}
          columns={[
            { title: '场景', dataIndex: 'scenario_name', ellipsis: true, render: (v: string | null) => v || '（已删除）' },
            { title: '格式', dataIndex: 'format', width: 100, render: (v: string) => FORMAT_LABEL[v] || v || '—' },
            { title: '版本', dataIndex: 'revision_no', width: 70, render: (v: number | null) => (v ? `v${v}` : '快照') },
            { title: '结果', key: 'result', width: 90, render: (_: unknown, row: RunItemRow) => <ResultTag result={row.result} status={row.status} /> },
            { title: '尝试', key: 'attempts', width: 70, render: (_: unknown, row: RunItemRow) => row.attempts.length > 1 ? `${row.attempts.length} 次` : '1 次' },
            { title: '耗时', dataIndex: 'duration_ms', width: 84, render: (v: number) => <span className="mono muted">{(v / 1000).toFixed(1)}s</span> },
            { title: '错误', dataIndex: 'error_message', ellipsis: true, render: (v: string | null) => v ? <Tooltip title={v}><span className="mono muted">{v}</span></Tooltip> : <span className="muted">—</span> },
          ]}
        />
      </>
    );
  };

  const renderList = () => (
    <Table
      size="small"
      rowKey="id"
      dataSource={runs || []}
      loading={runs === null}
      pagination={false}
      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有运行记录；在场景编辑页或批量栏发起执行" /> }}
      columns={[
        { title: '运行', dataIndex: 'id', width: 80, render: (v: number) => <a onClick={() => openDetail(v)}>#{v}</a> },
        { title: '状态', dataIndex: 'status', width: 100, render: (v: string) => { const meta = RUN_STATUS_LABEL[v] || RUN_STATUS_LABEL.queued; return <Tag color={meta.color} style={{ marginRight: 0 }}>{meta.text}</Tag>; } },
        { title: '进度', key: 'progress', width: 150, render: (_: unknown, run: RunRow) => <span className="mono muted">{run.passed_count}/{run.total_count} 通过{run.failed_count ? ` · ${run.failed_count} 失败` : ''}</span> },
        { title: '触发', dataIndex: 'trigger_type', width: 70, render: (v: string, run: RunRow) => triggerLabel(run) },
        { title: '环境', dataIndex: 'environment_name', width: 120, ellipsis: true, render: (v: string) => v || '—' },
        { title: '发起', dataIndex: 'creator_name', width: 90, ellipsis: true, render: (v: string | null) => v || '—' },
        { title: '时间', dataIndex: 'created_at', width: 150, render: (v: string) => (v || '').slice(0, 19) },
        {
          title: '操作', width: 120,
          render: (_: unknown, run: RunRow) => (
            <Space size={0} /* 按钮自带 padding，零间距分组 */>
              <Button type="link" size="small" onClick={() => openDetail(run.id)}>详情</Button>
              {PENDING_STATES.includes(run.status) && <Button type="link" size="small" danger onClick={() => cancelRun(run)}>取消</Button>}
            </Space>
          ),
        },
      ]}
    />
  );

  return (
    <Drawer
      title="运行中心"
      placement="right"
      width={960}
      open={open}
      onClose={onClose}
      className="automation-run-center"
      destroyOnClose
    >
      {detail ? (
        <Tabs activeKey="detail" items={[{ key: 'detail', label: '运行详情', children: renderDetail() }]} />
      ) : (
        renderList()
      )}
      {loadingDetail && <div className="muted" style={{ padding: 12 }}>加载中…</div>}
    </Drawer>
  );
}
