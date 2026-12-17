/** 需求点表格：列定义/行控件在组件内部固定并 memo，父页面任意状态变更不再重建 20 行单元格。
 *  支持就地展开「需求点 → 测试点 → 用例」追溯链，行内操作收敛到「更多」菜单。 */
import {
  memo,
  useMemo } from 'react';
import { App as AntApp,
  Button,
  Dropdown,
  Space,
  Tag,
  Tooltip,
  Empty,
} from 'antd';
import type { MenuProps } from 'antd';
import { CommentOutlined, DeleteOutlined, DownOutlined, EditOutlined, FileTextOutlined, RightOutlined } from '@ant-design/icons';
import type { Key, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { openDangerConfirm, ResizableTable } from '../../../shared/ui';

import { STATUS_MAP } from '../../../entities/requirement';
import type { RequirementPoint } from '../../../entities/requirement';

export interface RequirementPointsTableProps {
  points: RequirementPoint[];
  loading: boolean;
  scrollY: number;
  page: number;
  selectedIds: Key[];
  emptyText: string;
  expandedKeys: Key[];
  onSelectIds: (keys: Key[]) => void;
  onExpand: (point: RequirementPoint, expanded: boolean) => void;
  renderExpanded: (point: RequirementPoint) => ReactNode;
  onOpenPoint: (point: RequirementPoint) => void;
  onOpenRaw: (point: RequirementPoint) => void;
  onStatusChange: (id: number, status: string) => void;
  onEditPoint: (point: RequirementPoint) => void;
  onDeletePoint: (id: number) => void;
  onPageChange: (page: number) => void;
}

function RequirementPointsTable({
  points,
  loading,
  scrollY,
  page,
  selectedIds,
  emptyText,
  expandedKeys,
  onSelectIds,
  onExpand,
  renderExpanded,
  onOpenPoint,
  onOpenRaw,
  onStatusChange,
  onEditPoint,
  onDeletePoint,
  onPageChange,
}: RequirementPointsTableProps) {
  const { modal } = AntApp.useApp();

  const columns = useMemo(() => [
    { title: '需求点', dataIndex: 'title', width: 200, ellipsis: true, render: (v: string) => <b className="requirements-point-title">{v}</b> },
    {
      title: '描述', dataIndex: 'description', width: 160, ellipsis: true,
      render: (v: string) => <span className="requirements-point-description">{v || '—'}</span>,
    },
    { title: '优先级', dataIndex: 'priority', width: 72, render: (v: string) => <Tag className={`requirements-priority-tag requirements-priority-${v.toLowerCase()}`}>{v}</Tag> },
    {
      title: '状态', dataIndex: 'status', width: 92,
      render: (v: string, r: RequirementPoint) => (
        <Dropdown
          trigger={['click']}
          menu={{
            items: Object.entries(STATUS_MAP).map(([value, item]) => ({ key: value, label: item.label })),
            selectable: true,
            selectedKeys: [v],
            onClick: ({ key, domEvent }) => {
              domEvent.stopPropagation();
              onStatusChange(r.id, key);
            },
          }}
        >
          <Tag
            className={`requirements-status-tag requirements-status-${v}`}
            onClick={(event) => event.stopPropagation()}
          >
            {STATUS_MAP[v]?.label || v}
          </Tag>
        </Dropdown>
      ),
    },
    {
      title: '覆盖', dataIndex: 'point_case_count', width: 118,
      render: (v: number, row: any) => (
        <span className="requirements-coverage-cell">
          {v
            ? <Tag className="requirements-coverage-tag is-covered">点级 {v}</Tag>
            : <Tag className="requirements-coverage-tag is-uncovered">点级未覆盖</Tag>}
          {Number(row.link_covered) > 0 && (
            <Tooltip title="该点被已有 E2E 用例的场景经过（链路覆盖）；链路覆盖不等于点级覆盖，仍建议补点级专项用例">
              <Tag className="requirements-coverage-tag is-linked">链路</Tag>
            </Tooltip>
          )}
        </span>
      ),
    },
    {
      title: '测试点', dataIndex: 'test_point_count', width: 68, align: 'center',
      render: (v: number) => <span className={`requirements-count-value${v ? '' : ' is-blank'}`}>{v || 0}</span>,
    },
    {
      title: '分类', dataIndex: 'category', width: 76, ellipsis: true,
      render: (v: string) => <Tag className="requirements-category-tag" title={v}>{v || '未分类'}</Tag>,
    },
    {
      title: '留言', dataIndex: 'comment_count', width: 60,
      render: (v: number, r: RequirementPoint) => (
        <Button size="small" type="link" className="requirements-comment-action" icon={<CommentOutlined />} onClick={(event) => { event.stopPropagation(); onOpenPoint(r); }}>
          {v || 0}
        </Button>
      ),
    },
    {
      title: '操作', width: 52, align: 'center',
      render: (_value: unknown, r: RequirementPoint) => {
        const items: MenuProps['items'] = [
          { key: 'open', icon: <RightOutlined />, label: '打开详情' },
          { key: 'edit', icon: <EditOutlined />, label: '编辑需求点' },
          { key: 'raw', icon: <FileTextOutlined />, label: '原文定位' },
          { type: 'divider' },
          { key: 'delete', icon: <DeleteOutlined />, label: '删除需求点', danger: true },
        ];
        return (
          <Dropdown
            trigger={['click']}
            menu={{
              items,
              onClick: ({ key, domEvent }) => {
                domEvent.stopPropagation();
                if (key === 'open') onOpenPoint(r);
                if (key === 'edit') onEditPoint(r);
                if (key === 'raw') onOpenRaw(r);
                if (key === 'delete') {
                  openDangerConfirm(modal, {
                    title: '删除该需求点？',
                    description: '该需求点上的测试点归属与留言会一并丢失。',
                    onConfirm: () => onDeletePoint(r.id),
                  });
                }
              },
            }}
          >
            <Button size="small" type="text" icon={<DownOutlined />} aria-label="更多操作" onClick={(event) => event.stopPropagation()} />
          </Dropdown>
        );
      },
    },
  ] as any, [onOpenPoint, onOpenRaw, onStatusChange, onEditPoint, onDeletePoint, modal]);

  const rowSelection = useMemo(() => ({
    selectedRowKeys: selectedIds,
    onChange: onSelectIds,
    preserveSelectedRowKeys: true,
    columnWidth: 44,
  }), [selectedIds, onSelectIds]);

  const pagination = useMemo(() => ({
    current: page,
    pageSize: 20,
    showSizeChanger: false,
    showTotal: (total: number) => `共 ${total} 条`,
    onChange: onPageChange,
  }), [page, onPageChange]);

  const scroll = useMemo(() => ({ x: 964, y: scrollY }), [scrollY]);

  const onRow = useMemo(() => (row: RequirementPoint) => ({
    onClick: (event: ReactMouseEvent<HTMLElement>) => {
      // 勾选列点击不打开详情抽屉
      if ((event.target as HTMLElement).closest('.ant-table-selection-column')) return;
      onOpenPoint(row);
    },
    style: { cursor: 'pointer' },
  }), [onOpenPoint]);

  const locale = useMemo(() => ({
    emptyText: <Empty description={emptyText} className="requirements-points-empty" />,
  }), [emptyText]);

  const expandable = useMemo(() => ({
    expandedRowKeys: expandedKeys,
    onExpand: (expanded: boolean, record: RequirementPoint) => onExpand(record, expanded),
    expandedRowRender: renderExpanded,
    columnWidth: 40,
    expandIcon: ({ expanded, onExpand: toggle, record }: any) => (
      <button
        type="button"
        className={`requirements-expand-toggle${expanded ? ' is-open' : ''}`}
        aria-label={expanded ? '收起追溯链' : '展开追溯链'}
        onClick={(event) => { event.stopPropagation(); toggle(record, event); }}
      >
        <RightOutlined />
      </button>
    ),
  }), [expandedKeys, onExpand, renderExpanded]);

  return (
    <ResizableTable
      size="small"
      rowKey="id"
      loading={loading}
      dataSource={points}
      rowSelection={rowSelection}
      onRow={onRow}
      expandable={expandable}
      scroll={scroll}
      pagination={pagination}
      locale={locale}
      columns={columns}
    />
  );
}

export default memo(RequirementPointsTable);
