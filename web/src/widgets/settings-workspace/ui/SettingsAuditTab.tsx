/** 系统设置：审计日志标签页。 */
import { Input } from 'antd';
import { ResizableTable } from '../../../shared/ui';
import { AUDIT_ACTION_LABEL } from '../model/useSystemSettings';

export function SettingsAuditTab(props: {
  auditLogs: any[];
  auditTotal: number;
  auditPage: number;
  auditScrollY: number;
  setAuditPage: (_page: number) => void;
  setAuditFilter: (_value: string) => void;
  loadAuditLogs: (_page?: number, _action?: string) => Promise<void> | void;
  setAuditPanel: (_node: HTMLDivElement | null) => void;
}) {
  const { auditLogs, auditTotal, auditPage, auditScrollY, setAuditPage, setAuditFilter, loadAuditLogs, setAuditPanel } = props;
  return (
    <div className="card-panel settings-panel settings-table-panel settings-audit-panel" ref={setAuditPanel}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
        <Input.Search
          placeholder="按操作/用户筛选"
          allowClear
          style={{ width: 220 }}
          onSearch={(v) => { setAuditPage(1); setAuditFilter(v || ''); loadAuditLogs(1, v || ''); }}
        />
      </div>
      <ResizableTable
        shellClassName="settings-audit-table"
        rowKey="id"
        size="small"
        scroll={{ y: auditScrollY }}
        dataSource={auditLogs}
        pagination={{
          current: auditPage,
          pageSize: 50,
          total: auditTotal,
          showSizeChanger: false,
          showTotal: (t) => `共 ${t} 条`,
          onChange: (p) => { setAuditPage(p); loadAuditLogs(p); },
        }}
        columns={[
          { title: '时间', dataIndex: 'created_at', width: 140, render: (v: string) => <span className="muted" style={{ fontSize: 13 }}>{v}</span> },
          { title: '用户', dataIndex: 'user', width: 100 },
          { title: '操作', dataIndex: 'action', width: 150, render: (v: string) => <span style={{ fontSize: 12 }}>{AUDIT_ACTION_LABEL[v] || '其他操作'}</span> },
          { title: '对象', dataIndex: 'target', width: 160, ellipsis: true, render: (v: string) => <span className="mono muted" style={{ fontSize: 12 }}>{v || '—'}</span> },
          { title: '详情', dataIndex: 'detail', ellipsis: true },
        ]}
      />
    </div>
  );
}
