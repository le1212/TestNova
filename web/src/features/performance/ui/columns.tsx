/** 运行记录表格列：状态、场景、耗时、阈值、开始时间与操作。 */
import { Button, Popconfirm, Space, Tag } from 'antd';
import { formatDuration, RUN_STATUS_META, THRESHOLD_OK_LABEL } from '../lib/metrics';
import type { RunRow } from '../model/types';

interface RunColumnHandlers {
  onOpenDetail: (run: RunRow) => void;
  onCancelRun: (run: RunRow) => void;
}

export function buildRunColumns({ onOpenDetail, onCancelRun }: RunColumnHandlers) {
  return [
    {
      title: '状态', dataIndex: 'status', width: 104,
      render: (status: RunRow['status']) => (
        <span className={`perf-run-state perf-run-state-${status}`}>
          <i />{RUN_STATUS_META[status].label}
        </span>
      ),
    },
    {
      title: '场景', dataIndex: 'scenario_name', ellipsis: true,
      render: (value: string | null) => value || '已删除场景',
    },
    {
      title: '耗时', dataIndex: 'duration_ms', width: 92, align: 'right' as const,
      render: (value: number | null) => <span className="perf-num">{formatDuration(value)}</span>,
    },
    {
      title: '阈值', dataIndex: 'thresholds_ok', width: 96,
      render: (ok: number | null, record: RunRow) => {
        if (record.status === 'running') return <span className="perf-muted">—</span>;
        if (ok === null) return <Tag>无阈值</Tag>;
        return <Tag color={ok ? 'success' : 'error'}>{THRESHOLD_OK_LABEL[ok ? 'true' : 'false']}</Tag>;
      },
    },
    {
      title: '开始时间', dataIndex: 'created_at', width: 152, ellipsis: true,
      render: (value: string) => <span className="perf-muted perf-num">{String(value).slice(0, 16)}</span>,
    },
    {
      title: '', key: 'run-actions', width: 104,
      render: (_: unknown, record: RunRow) => (
        <Space size={2}>
          <Button type="link" size="small" onClick={() => onOpenDetail(record)}>详情</Button>
          {record.status === 'running' && (
            <Popconfirm title="终止本次压测？" onConfirm={() => onCancelRun(record)}>
              <Button type="link" size="small" danger>取消</Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];
}
