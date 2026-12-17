/** 自动化场景详情页签：版本历史、关联用例、运行记录（纯展示，动作由页面注入）。 */
import { Button, Empty, Input, Select, Space, Table, Tag, Tooltip } from 'antd';
import { DiffOutlined, EyeOutlined, RollbackOutlined } from '@ant-design/icons';
import { DangerConfirm } from '../../../shared/ui';
import type { LinkedCase, RevisionRow } from '../lib/scenarioSource';

type RunsData = {
  rows: Array<{
    id: number;
    run_id: number;
    result: string | null;
    status: string;
    duration_ms: number;
    error_message: string | null;
    finished_at: string | null;
    revision_no: number | null;
    trigger_type: string;
    schedule_id?: number | null;
    creator_name: string | null;
  }>;
  summary: { total: number; passed: number };
} | null;

interface VersionsTabProps {
  revisions: RevisionRow[] | null;
  currentRevisionNo: number | null | undefined;
  revisionOptions: Array<{ value: number; label: string }>;
  diffPair: [number | undefined, number | undefined];
  onDiffPairChange: (_pair: [number | undefined, number | undefined]) => void;
  onRunDiff: () => void;
  onViewRevision: (revision: RevisionRow) => void;
  onRollbackRevision: (revision: RevisionRow) => void;
}

export function ScenarioVersionsTab({
  revisions,
  currentRevisionNo,
  revisionOptions,
  diffPair,
  onDiffPairChange,
  onRunDiff,
  onViewRevision,
  onRollbackRevision,
}: VersionsTabProps) {
if (!revisions) return <div className="automation-tab-loading">加载中…</div>;
    const currentId = currentRevisionNo;
    return (
      <>
        <div className="automation-versions-toolbar">
          <Space size={8}>
            <DiffOutlined />
            <span className="muted">版本对比</span>
            <Select size="small" style={{ width: 190 }} placeholder="基准版本" value={diffPair[0]} onChange={(value) => onDiffPairChange([value, diffPair[1]])} options={revisionOptions} />
            <span className="muted">→</span>
            <Select size="small" style={{ width: 190 }} placeholder="目标版本" value={diffPair[1]} onChange={(value) => onDiffPairChange([diffPair[0], value])} options={revisionOptions} />
            <Button size="small" disabled={!diffPair[0] || !diffPair[1]} onClick={onRunDiff}>对比</Button>
          </Space>
        </div>
        <div className="automation-revision-list">
          {revisions.map((revision) => (
            <div className="automation-revision-row" key={revision.id}>
              <span className="automation-revision-main">
                <strong>v{revision.version_no}</strong>
                {revision.version_no === currentId && <Tag color="blue" style={{ marginRight: 0 }}>当前</Tag>}
                <span className="muted">{revision.author_name || '未知'} · {(revision.created_at || '').slice(0, 16)} · {String(revision.checksum || '').slice(0, 8)}</span>
              </span>
              <Space size={0} /* 按钮自带 padding，零间距分组 */>
                <Tooltip title="查看此版本"><Button type="text" size="small" icon={<EyeOutlined />} aria-label={`查看 v${revision.version_no}`} onClick={() => onViewRevision(revision)} /></Tooltip>
                <DangerConfirm title={`回滚到 v${revision.version_no}？`} description="历史内容将载入编辑器（未保存的编辑会被覆盖），确认保存后才会成为新版本，当前版本不会被删除。" onConfirm={() => onRollbackRevision(revision)}>
                  <Button type="text" size="small" icon={<RollbackOutlined />} aria-label={`回滚到 v${revision.version_no}`} />
                </DangerConfirm>
              </Space>
            </div>
          ))}
        </div>
      </>
    );
}

interface CasesTabProps {
  cases: LinkedCase[] | null;
  keyword: string;
  onSearch: (value: string) => void;
  searchResults: Array<{ id: number; title: string; priority: string }> | null;
  onLink: (caseId: number) => void;
  onUnlink: (caseId: number) => void;
}

export function ScenarioCasesTab({ cases, keyword, onSearch, searchResults, onLink, onUnlink }: CasesTabProps) {
if (!cases) return <div className="automation-tab-loading">加载中…</div>;
    return (
      <>
        <div className="automation-cases-linker">
          <Input.Search
            allowClear
            enterButton
            size="small"
            style={{ maxWidth: 420 }}
            placeholder="搜索用例标题并添加关联"
            value={keyword}
            onChange={(event) => onSearch(event.target.value)}
            onSearch={onSearch}
          />
          {searchResults && (
            <div className="automation-cases-search">
              {searchResults.length
                ? searchResults.map((item) => (
                  <div className="automation-cases-search-row" key={item.id}>
                    <span className="automation-cases-search-title">{item.title}</span>
                    <Tag style={{ marginRight: 0 }}>{item.priority}</Tag>
                    <Button size="small" type="link" onClick={() => onLink(item.id)}>关联</Button>
                  </div>
                ))
                : <span className="muted">没有匹配的用例</span>}
            </div>
          )}
        </div>
        <Table
          size="small"
          rowKey="case_id"
          dataSource={cases}
          pagination={false}
          locale={{ emptyText: '尚未关联用例；用例关联是可逆的软链接，不影响场景执行' }}
          columns={[
            { title: '用例', dataIndex: 'title', ellipsis: true, render: (v: string, row: LinkedCase) => <a onClick={() => window.open(`/cases/${row.case_id}`, '_blank')}>{v}</a> },
            { title: '优先级', dataIndex: 'priority', width: 80 },
            { title: '关联时间', dataIndex: 'created_at', width: 150, render: (v: string) => (v || '').slice(0, 16) },
            {
              title: '操作', width: 80,
              render: (_: unknown, row: LinkedCase) => (
                <DangerConfirm title="移除关联？" description="只解除场景与用例的关联，双方数据都不删除。" onConfirm={() => onUnlink(row.case_id)}>
                  <Button type="text" size="small" danger>移除</Button>
                </DangerConfirm>
              ),
            },
          ]}
        />
      </>
    );
}

interface RunsTabProps {
  data: RunsData;
  onOpenRunCenter: (_runId: number | null) => void;
}

export function ScenarioRunsTab({ data, onOpenRunCenter }: RunsTabProps) {
if (!data) return <div className="automation-tab-loading">加载中…</div>;
    const { rows, summary } = data;
    return (
      <>
        <div className="automation-runs-summary">
          {summary.total
            ? <span>近 {summary.total} 次运行通过 <strong>{summary.passed}</strong> 次 · 通过率 <strong>{Math.round((summary.passed / summary.total) * 100)}%</strong></span>
            : <span className="muted">该场景还没有运行记录</span>}
          <Button size="small" type="link" onClick={() => onOpenRunCenter(null)}>打开运行中心</Button>
        </div>
        <Table
          size="small"
          rowKey="id"
          dataSource={rows}
          pagination={false}
          locale={{ emptyText: '暂无运行记录' }}
          columns={[
            { title: '时间', dataIndex: 'finished_at', width: 150, render: (v: string) => (v || '').slice(0, 19) },
            { title: '触发', dataIndex: 'trigger_type', width: 80, render: (_: string, row) => (row.schedule_id ? '定时' : row.trigger_type === 'batch' ? '批量' : '单独') },
            { title: '脚本版本', dataIndex: 'revision_no', width: 90, render: (v: number | null) => (v ? `v${v}` : '快照') },
            { title: '结果', dataIndex: 'result', width: 80, render: (v: string | null) => v ? <Tag color={v === 'passed' ? 'green' : 'red'} style={{ marginRight: 0 }}>{v === 'passed' ? '通过' : '失败'}</Tag> : <Tag style={{ marginRight: 0 }}>{v === null && '等待中'}</Tag> },
            { title: '耗时', dataIndex: 'duration_ms', width: 84, render: (v: number) => <span className="mono muted">{(v / 1000).toFixed(1)}s</span> },
            { title: '错误', dataIndex: 'error_message', ellipsis: true, render: (v: string | null) => v ? <Tooltip title={v}><span className="mono muted">{v}</span></Tooltip> : <span className="muted">—</span> },
            { title: '操作', width: 90, render: (_: unknown, row) => <Button type="link" size="small" onClick={() => onOpenRunCenter(row.run_id)}>运行详情</Button> },
          ]}
        />
      </>
    );
}
