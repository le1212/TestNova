/** 报告列表：版本筛选、搜索与行操作（阅读/导出/编辑/删除）。 */
import type { ReactNode, Ref } from 'react';
import { Button, Dropdown, Input, Select, Space, Tag, Tooltip } from 'antd';
import { DeleteOutlined, DownloadOutlined, EditOutlined, SearchOutlined } from '@ant-design/icons';
import { ResizableTable, WorkspaceSection } from '../../../shared/ui';

export interface ReportRow {
  id: number;
  name: string;
  summary: string | null;
  version_id: number | null;
  round_id: number | null;
  version_name: string | null;
  round_name: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  content?: string;
}

export interface ReportOption { value: number; label: string }

interface Props {
  rows: ReportRow[];
  loading: boolean;
  emptyText: ReactNode;
  scrollY: number;
  versionOptions: ReportOption[];
  filterVersion: number | null;
  onFilterVersionChange: (_value: number | null) => void;
  keyword: string;
  onKeywordChange: (_value: string) => void;
  tableRef: Ref<HTMLDivElement>;
  exportingKey: string | null;
  onOpen: (_id: number) => void;
  onEdit: (_row: ReportRow) => void;
  onRemove: (_row: ReportRow) => void;
  onExportWord: (_versionId: number, _key: string) => void;
  onExportMarkdown: (_row: ReportRow) => void;
}

export default function ReportListTable({
  rows,
  loading,
  emptyText,
  scrollY,
  versionOptions,
  filterVersion,
  onFilterVersionChange,
  keyword,
  onKeywordChange,
  tableRef,
  exportingKey,
  onOpen,
  onEdit,
  onRemove,
  onExportWord,
  onExportMarkdown,
}: Props) {
  return (
    <WorkspaceSection
      title={`报告列表 · ${rows.length}`}
      extra={<Space>
        <Select
          allowClear
          placeholder="全部版本"
          style={{ width: 170 }}
          value={filterVersion}
          onChange={(value) => onFilterVersionChange(value ?? null)}
          options={versionOptions}
        />
        <Input
          allowClear
          prefix={<SearchOutlined style={{ color: '#98a2b3' }} />}
          placeholder="搜索报告名称 / 摘要"
          style={{ width: 210 }}
          value={keyword}
          onChange={(event) => onKeywordChange(event.target.value)}
        />
      </Space>}
    >
      <div className="table-card" ref={tableRef} style={{ minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <ResizableTable
          rowKey="id"
          loading={loading}
          dataSource={rows}
          locale={{ emptyText }}
          scroll={{ y: scrollY }}
          pagination={{ pageSize: 20, showSizeChanger: false, showTotal: (total) => `共 ${total} 份` }}
          columns={[
            {
              title: '报告名称',
              dataIndex: 'name',
              render: (name: string, row: ReportRow) => (
                <div className="report-name-cell">
                  <a onClick={() => onOpen(row.id)}>{name}</a>
                  {row.summary && <div className="report-name-sub">{row.summary}</div>}
                </div>
              ),
            },
            {
              title: '关联版本', dataIndex: 'version_name', width: 210,
              render: (value: string) => (value
                ? <Tag color="blue" className="text-ellipsis" style={{ maxWidth: '100%' }} title={value}>{value}</Tag>
                : <span className="muted">—</span>),
            },
            {
              title: '关联轮次', dataIndex: 'round_name', width: 150,
              render: (value: string) => value || <span className="muted">—</span>,
            },
            {
              title: '创建人', dataIndex: 'created_by', width: 110,
              render: (value: string) => (
                <Tag className="text-ellipsis" style={{ maxWidth: '100%' }} title={value || 'AI Agent'}>{value || 'AI Agent'}</Tag>
              ),
            },
            {
              title: '更新时间', dataIndex: 'updated_at', width: 150,
              render: (value: string) => (value || '').slice(0, 16),
            },
            {
              title: '操作', key: 'actions', width: 120,
              render: (_: unknown, row: ReportRow) => (
                <Space size={2}>
                  <Dropdown menu={{
                    items: [
                      { key: 'docx', label: 'Word 验收报告', disabled: !row.version_id },
                      { key: 'md', label: '导出 Markdown' },
                    ],
                    onClick: ({ key }) => {
                      if (key === 'docx' && row.version_id) onExportWord(row.version_id, `row-${row.id}`);
                      else if (key === 'md') onExportMarkdown(row);
                    },
                  }}>
                    <Button type="text" size="small" icon={<DownloadOutlined />} aria-label="导出" loading={exportingKey === `row-${row.id}`} />
                  </Dropdown>
                  <Tooltip title="编辑">
                    <Button type="text" size="small" icon={<EditOutlined />} aria-label="编辑" onClick={() => onEdit(row)} />
                  </Tooltip>
                  <Tooltip title="删除">
                    <Button type="text" size="small" danger icon={<DeleteOutlined />} aria-label="删除" onClick={() => onRemove(row)} />
                  </Tooltip>
                </Space>
              ),
            },
          ]}
        />
      </div>
    </WorkspaceSection>
  );
}
