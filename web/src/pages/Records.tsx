/** 历史执行记录，支持筛选和详情导航。 */
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button, Select, Input, Space, Tag, Badge, DatePicker, App as AntApp, Tooltip,
} from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { executionModeTag, exportExecutionRecords, listExecutionRecords, RESULT_MAP } from '../entities/execution';
import { useStore } from '../entities/session';
import { getVersionDetail, listVersions } from '../entities/version';
import { listProjectDimensions } from '../entities/project';
import { PageFrame, WorkspaceSection, ResizableTable } from '../shared/ui';

export default function Records() {
  const { project } = useStore();
  const navigate = useNavigate();
  const { message } = AntApp.useApp();
  const [versions, setVersions] = useState<any[]>([]);
  const [endpointOptions, setEndpointOptions] = useState<Array<{ id: number; name: string }>>([]);
  const [rounds, setRounds] = useState<any[]>([]);
  const [data, setData] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [searchParams] = useSearchParams();
  // 支持深链预置筛选（如版本页跳转 /records?version_id=1&result=failed）
  const [filters, setFilters] = useState<Record<string, any>>(() => ({
    version_id: searchParams.get('version_id') ? Number(searchParams.get('version_id')) : undefined,
    result: searchParams.get('result') || undefined,
  }));
  const [summary, setSummary] = useState<Record<string, number>>({});
  const tableCardRef = useRef<HTMLDivElement>(null);
  const [tableScrollY, setTableScrollY] = useState(360);

  // 表体高度跟随视口，短列表时分页仍贴底（与用例库同一模式）
  useLayoutEffect(() => {
    const card = tableCardRef.current;
    if (!card) return;
    const update = () => {
      const next = Math.max(200, Math.floor(card.clientHeight - 92));
      setTableScrollY((current) => (current === next ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(card);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!project) return;
    listVersions(project.id).then(({ data }) => setVersions(data));
    listProjectDimensions(project.id).then(({ data }) => setEndpointOptions(data?.endpoints || [])).catch(() => {});
  }, [project?.id]);

  useEffect(() => {
    if (!filters.version_id) {
      setRounds([]);
      return;
    }
    getVersionDetail(filters.version_id).then(({ data }) => setRounds(data.rounds));
  }, [filters.version_id]);

  const reload = async (p = page) => {
    if (!project) return;
    setLoading(true);
    try {
      const params: any = { project_id: project.id, page: p, page_size: 50 };
      if (filters.version_id) params.version_id = filters.version_id;
      if (filters.round_id) params.round_id = filters.round_id;
      if (filters.result) params.result = filters.result;
      if (filters.endpoint_id) params.endpoint_id = filters.endpoint_id;
      if (filters.executor) params.executor = filters.executor;
      if (filters.date_range?.[0]) params.start_date = filters.date_range[0].format('YYYY-MM-DD');
      if (filters.date_range?.[1]) params.end_date = filters.date_range[1].format('YYYY-MM-DD');
      const { data } = await listExecutionRecords(params);
      setData(data.rows);
      setTotal(data.total);
      setSummary(Object.fromEntries((data.summary || []).map((item: any) => [item.result, item.n])));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!project) return;
    reload(1);
    setPage(1);
  }, [filters, project?.id]);

  const [exporting, setExporting] = useState(false);

  const onExport = async () => {
    const params: any = { project_id: project?.id };
    if (filters.version_id) params.version_id = filters.version_id;
    if (filters.round_id) params.round_id = filters.round_id;
    if (filters.result && filters.result !== 'all') params.result = filters.result;
    if (filters.executor) params.executor = filters.executor;
    if (filters.date_range?.[0]) params.start_date = filters.date_range[0].format('YYYY-MM-DD');
    if (filters.date_range?.[1]) params.end_date = filters.date_range[1].format('YYYY-MM-DD');
    setExporting(true);
    try {
      // 专用全量导出端点：不再借用分页接口（旧实现 page_size=500 静默截断）
      const { data } = await exportExecutionRecords(params);
      const csv = [
        ['执行时间', '版本', '轮次', '编号', '用例标题', '一级模块', '二级模块', '三级模块', '结果', '执行端', '执行类型', '执行人', '耗时(s)', '缺陷链接', '备注'].join(','),
        ...data.rows.map((r: any) => [
          r.executed_at, r.version_name || '', r.round_name || '', r.external_id || `PROJECT-GENERAL-${String(r.case_id).padStart(6, '0')}`,
          `"${(r.case_title || '').replace(/"/g, '""')}"`,
          r.module1_name || '', r.module2_name || '', r.module3_name || '',
          r.result, r.endpoint_name || '不分端', executionModeTag(r.execution_mode).label, r.executor, (r.duration_ms / 1000).toFixed(1), r.defect_url || '',
          `"${(r.note || '').replace(/"/g, '""')}"`,
        ].join(',')),
      ].join('\n');
      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `执行记录_${dayjs().format('YYYYMMDD_HHmm')}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      if (data.truncated) message.warning(`记录超过导出上限，已导出前 ${data.returned} 条（共 ${data.total} 条），请缩小筛选范围`);
      else message.success(`已导出 ${data.rows.length} 条`);
    } finally {
      setExporting(false);
    }
  };

  const hasFilters = Object.values(filters).some((v) => (Array.isArray(v) ? v?.length : v));
  const resultEntries = Object.entries(RESULT_MAP).filter(([key]) => key !== 'unexecuted');

  const columns = [
    {
      title: '执行时间', dataIndex: 'executed_at', width: 130,
      render: (v: string) => <span className="muted" style={{ fontSize: 13 }}>{v?.slice(0, 16)}</span>,
    },
    { title: '版本', dataIndex: 'version_name', width: 130, ellipsis: true, render: (v: string) => v || '—' },
    { title: '轮次', dataIndex: 'round_name', width: 88, ellipsis: true, render: (v: string) => v || '—' },
    {
      title: '编号', dataIndex: 'external_id', width: 118, ellipsis: true,
      render: (v: string, r: any) => <span className="mono muted">{v || `PROJECT-GENERAL-${String(r.case_id).padStart(6, '0')}`}</span>,
    },
    {
      title: '用例标题', dataIndex: 'case_title', ellipsis: true,
      render: (v: string, r: any) => (
        <a onClick={() => navigate(`/cases/${r.case_id}`)}>{v}</a>
      ),
    },
    {
      title: '模块', width: 120, ellipsis: true,
      render: (_: any, r: any) => {
        const path = [r.module1_name, r.module2_name, r.module3_name].filter(Boolean).join(' / ');
        if (!path) return <span className="muted">—</span>;
        return (
          <Tooltip title={path}>
            <span style={{ color: '#2f4a7d', fontSize: 13 }}>{r.module1_name}</span>
          </Tooltip>
        );
      },
    },
    {
      title: '结果', dataIndex: 'result', width: 76,
      render: (v: string) => {
        const m = RESULT_MAP[v];
        return <Badge color={m?.color} text={<span style={{ color: m?.color }}>{m?.label}</span>} />;
      },
    },
    { title: '端', dataIndex: 'endpoint_name', width: 76, ellipsis: true, render: (v: string) => v || '不分端' },
    {
      // 手工执行是常态不标注，只高亮非人工来源，避免整列重复 Tag
      title: '执行', width: 128, ellipsis: true,
      render: (_: any, r: any) => {
        const mode = r.execution_mode;
        const tag = mode && mode !== 'manual' ? executionModeTag(mode) : null;
        return (
          <span>
            {r.executor || '—'}
            {tag && (
              <Tag color={tag.color} style={{ marginInlineStart: 6 }}>
                {mode === 'automation' ? '自动' : tag.label}
              </Tag>
            )}
          </span>
        );
      },
    },
    { title: '耗时', dataIndex: 'duration_ms', width: 84, render: (v: number) => <span className="mono muted">{(v / 1000).toFixed(1)}s</span> },
    {
      title: '备注', dataIndex: 'note', ellipsis: true, width: 140,
      render: (v: string) => <span className="muted" style={{ fontSize: 13 }}>{v || '—'}</span>,
    },
  ];

  return (
    <PageFrame className="records-page" title="执行记录" actions={<Space wrap>
          <Button icon={<DownloadOutlined />} onClick={onExport} loading={exporting}>导出 CSV</Button>
        </Space>}>

      <div className="card-panel" style={{ padding: '14px 16px', marginBottom: 16, flex: 'none' }}>
        <div className="filter-bar">
          <Select
            placeholder="版本"
            allowClear
            style={{ minWidth: 150 }}
            value={filters.version_id}
            onChange={(v) => setFilters((f) => ({ ...f, version_id: v, round_id: undefined }))}
            options={versions.map((v) => ({ value: v.id, label: v.name }))}
          />
          <Select
            placeholder="轮次"
            allowClear
            style={{ minWidth: 160 }}
            disabled={!filters.version_id}
            value={filters.round_id}
            onChange={(v) => setFilters((f) => ({ ...f, round_id: v }))}
            options={rounds.map((r) => ({ value: r.id, label: r.name }))}
          />
          <Select
            placeholder="结果"
            allowClear
            style={{ minWidth: 110 }}
            value={filters.result}
            onChange={(v) => setFilters((f) => ({ ...f, result: v }))}
            options={Object.entries(RESULT_MAP).filter(([k]) => k !== 'unexecuted').map(([k, v]) => ({ value: k, label: v.label }))}
          />
          <Select
            placeholder="端"
            allowClear
            style={{ minWidth: 130 }}
            value={filters.endpoint_id}
            onChange={(v) => setFilters((f) => ({ ...f, endpoint_id: v || undefined }))}
            options={endpointOptions.map((e) => ({ value: e.id, label: e.name }))}
          />
          <Input.Search
            placeholder="搜索用例、编号或备注"
            allowClear
            style={{ width: 220 }}
            onSearch={(v) => setFilters((f) => ({ ...f, keyword: v || undefined }))}
          />
          <Input.Search placeholder="执行人" allowClear style={{ width: 140 }} onSearch={(v) => setFilters((f) => ({ ...f, executor: v || undefined }))} />
          <DatePicker.RangePicker
            onChange={(v) => setFilters((f) => ({ ...f, date_range: v }))}
          />
        </div>
      </div>

      <WorkspaceSection
        title="执行流水"
        extra={(
          <div className="result-chips" aria-label="筛选结果统计">
            <span
              className={`result-chip${!filters.result ? ' active' : ''}`}
              onClick={() => setFilters((f) => ({ ...f, result: undefined }))}
            >
              全部 <b>{total}</b>
            </span>
            {resultEntries.map(([key, item]) => (
              <span
                key={key}
                className={`result-chip${filters.result === key ? ' active' : ''}`}
                style={filters.result === key ? { borderColor: item.color, color: item.color, background: `${item.color}14` } : undefined}
                onClick={() => setFilters((f) => ({ ...f, result: filters.result === key ? undefined : key }))}
              >
                <i style={{ background: item.color }} /> {item.label} <b>{summary[key] || 0}</b>
              </span>
            ))}
            {hasFilters && <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setFilters({})}>清除筛选</Button>}
          </div>
        )}
      >
      <div className="table-card" ref={tableCardRef} style={{ minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <ResizableTable
          rowKey="id"
          size="middle"
          loading={loading}
          dataSource={data}
          columns={columns as any}
          scroll={{ x: 1100, y: tableScrollY }}
          pagination={{
            current: page,
            pageSize: 50,
            total,
            showSizeChanger: false,
            showTotal: (t) => `共 ${t} 条`,
            onChange: (p) => { setPage(p); reload(p); },
          }}
        />
      </div>
      </WorkspaceSection>
    </PageFrame>
  );
}
