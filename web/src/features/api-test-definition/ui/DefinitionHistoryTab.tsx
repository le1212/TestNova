/** 接口定义详情：执行历史页签。 */
import { AreaError, AreaState, formatBytes, resultTag } from './workbenchShared';
import { GROK_EMOTION, ResizableTable } from '../../../shared/ui';
import type { HistoryRow } from './definitionTypes';

export function DefinitionHistoryTab({ rows, loading, error, onReload }: {
  rows: HistoryRow[];
  loading: boolean;
  error: string;
  onReload: () => void;
}) {
  return (
    <div className="api-def-scroll">
      {error ? (
        <AreaError text={error} onRetry={onReload} />
      ) : loading ? (
        <AreaState emotion={GROK_EMOTION.thinking} text="正在加载执行历史…" />
      ) : !rows.length ? (
        <AreaState emotion={GROK_EMOTION.happy} text="该定义的用例还没有执行记录" />
      ) : (
        <ResizableTable
          size="small"
          rowKey="id"
          dataSource={rows}
          pagination={{ pageSize: 20, showSizeChanger: false, size: 'small', showTotal: (total) => `共 ${total} 条` }}
          columns={[
            { title: '时间', dataIndex: 'created_at', width: 150, render: (v: string) => String(v || '').slice(0, 16).replace('T', ' ') },
            { title: '用例', dataIndex: 'case_name', ellipsis: true },
            { title: '状态码', dataIndex: 'status', width: 80, align: 'center' as const },
            { title: '结果', dataIndex: 'result', width: 88, render: (v: string) => resultTag(v) },
            { title: '耗时', dataIndex: 'duration_ms', width: 88, render: (v: number) => `${v} ms` },
            { title: '大小', dataIndex: 'response_size', width: 88, render: (v: number) => formatBytes(v) },
          ]}
        />
      )}
    </div>
  );
}
