/** 用例列表列定义与列显隐菜单。 */
import { Button, Dropdown, Tag, Tooltip } from 'antd';
import { DeleteOutlined, EyeOutlined, FolderAddOutlined, MoreOutlined } from '@ant-design/icons';
import type { NavigateFunction } from 'react-router-dom';
import { ExecuteCaseButton } from '../../../features/case-execute';
import {
  COLUMN_LABELS,
  COLUMN_ORDER,
  COLUMN_WIDTHS,
  PriorityTag,
  StatusTag,
  TOGGLEABLE_COLUMNS,
  modulePathOf,
  moduleSegmentsOf,
  overflowLabel,
  parseTags,
} from '../config/caseLibrary';

export interface CaseColumnsContext {
  canWrite: boolean;
  projectId: number;
  titleWidth: number;
  visibleColumns: string[];
  navigate: NavigateFunction;
  patchFilters: (patch: Record<string, any>) => void;
  onTransferRow: (row: any) => void;
  onDeleteRow: (row: any) => void;
  onViewRow: (row: any) => void;
}

/* 显式宽度 + 弹性标题列，滚动条只在用户展开可选列时出现 */
export function buildCaseColumns({ canWrite, projectId, titleWidth, visibleColumns, navigate, patchFilters, onTransferRow, onDeleteRow, onViewRow }: CaseColumnsContext) {
  const defs: Record<string, any> = {
    external_id: {
      title: '编号', dataIndex: 'external_id', width: COLUMN_WIDTHS.external_id, ellipsis: true,
      render: (value: string, row: any) => <span className="case-no" title={value || undefined}>{value || `CASE-${String(row.id).padStart(6, '0')}`}</span>,
    },
    title: {
      title: '标题', dataIndex: 'title', width: titleWidth,
      render: (value: string, row: any) => {
        const path = modulePathOf(row) || '未分类';
        const meta = [path, row.author && `负责人 ${row.author}`].filter(Boolean).join(' · ');
        return (
          <div className="case-title-cell">
            <a className="case-title-link" title={value} onClick={() => navigate(`/cases/${row.id}?from=cases`)}>{value}</a>
            <div className="case-title-meta" title={meta}>{meta}</div>
          </div>
        );
      },
    },
    module: {
      title: '模块', dataIndex: 'module_name', width: COLUMN_WIDTHS.module, ellipsis: true,
      render: (_: string, row: any) => {
        const segments = moduleSegmentsOf(row);
        if (!segments.length) return <span className="muted">未分类</span>;
        return <span className="case-module" title={segments.join(' / ')}>{overflowLabel(segments)}</span>;
      },
    },
    priority: { title: '优先级', dataIndex: 'priority', width: COLUMN_WIDTHS.priority, render: (value: string) => <PriorityTag value={value} /> },
    type: {
      title: '类型', dataIndex: 'type', width: COLUMN_WIDTHS.type,
      render: (value: string) => (value ? <span className="case-type">{value}</span> : <span className="muted">—</span>),
    },
    endpoints: {
      title: '涉及端', dataIndex: 'endpoints', width: COLUMN_WIDTHS.endpoints, ellipsis: true,
      render: (_: any, row: any) => {
        const names: string[] = (row.endpoints || []).map((item: any) => item.name);
        if (!names.length) return <span className="muted">不分端</span>;
        return <span className="case-endpoints" title={names.join('、')}>{overflowLabel(names)}</span>;
      },
    },
    status: { title: '状态', dataIndex: 'status', width: COLUMN_WIDTHS.status, render: (value: string) => <StatusTag value={value} /> },
    author: {
      title: '负责人', dataIndex: 'author', width: COLUMN_WIDTHS.author, ellipsis: true,
      render: (value: string) => value || <span className="muted">未指定</span>,
    },
    requirement: {
      title: '来源需求', dataIndex: 'requirement_point_title', width: COLUMN_WIDTHS.requirement, ellipsis: true,
      render: (value: string, row: any) => (value
        ? <Tooltip title={row.requirement_name ? `${row.requirement_name} · ${value}` : value}><span className="case-req">{value}</span></Tooltip>
        : <span className="muted">—</span>),
    },
    scenario: {
      title: '场景', dataIndex: 'scenario_name', width: COLUMN_WIDTHS.scenario, ellipsis: true,
      render: (value: string, row: any) => {
        const scenarioId = Number(row.scenario_id);
        if (!value || !Number.isInteger(scenarioId) || scenarioId <= 0) return <span className="muted">—</span>;
        return (
          <Tooltip title="点击只看该场景的 E2E 用例">
            <Tag
              className="case-scenario-tag"
              onClick={() => patchFilters({ has_scenario: 'yes', scenario_ids: [scenarioId] })}
            >
              {value}
            </Tag>
          </Tooltip>
        );
      },
    },
    tags: {
      title: '标签', dataIndex: 'tags', width: COLUMN_WIDTHS.tags, ellipsis: true,
      render: (value: unknown) => {
        const list = parseTags(value);
        if (!list.length) return <span className="muted">—</span>;
        // 多值列统一「首个 +N」口径（与涉及端列的 overflowLabel 一致），全量见 Tooltip
        return (
          <Tooltip title={list.join('、')}>
            <span className="case-tags">
              <span className="case-tag">{list[0]}</span>
              {list.length > 1 && <span className="case-tags-more">+{list.length - 1}</span>}
            </span>
          </Tooltip>
        );
      },
    },
    updated_at: {
      title: '更新时间', dataIndex: 'updated_at', width: COLUMN_WIDTHS.updated_at,
      render: (value: string) => <span className="case-time">{value ? value.slice(0, 16) : '—'}</span>,
    },
  };
  if (canWrite) {
    defs.operation = {
      title: '操作', key: 'operation', width: COLUMN_WIDTHS.operation, fixed: 'right' as const,
      render: (_: any, row: any) => (
        <span className="case-row-actions">
          <ExecuteCaseButton caseId={row.id} projectId={projectId} caseTitle={row.title} />
          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                { key: 'view', icon: <EyeOutlined />, label: '查看详情' },
                { key: 'transfer', icon: <FolderAddOutlined />, label: '复制 / 移动到其他项目' },
                { type: 'divider' as const },
                { key: 'delete', icon: <DeleteOutlined />, label: '删除', danger: true },
              ],
              onClick: ({ key }) => {
                if (key === 'view') onViewRow(row);
                else if (key === 'transfer') onTransferRow(row);
                else if (key === 'delete') onDeleteRow(row);
              },
            }}
          >
            <Button type="text" size="small" icon={<MoreOutlined />} aria-label="更多操作" title="更多操作" />
          </Dropdown>
        </span>
      ),
    };
  }
  const order = [...COLUMN_ORDER.filter((key) => key === 'title' || visibleColumns.includes(key)), ...(canWrite ? ['operation'] : [])];
  return order.map((key) => defs[key]).filter(Boolean);
}

export function buildColumnMenu(visibleColumns: string[], onToggle: (key: string) => void) {
  return {
    items: TOGGLEABLE_COLUMNS.map((key) => ({ key, label: `${visibleColumns.includes(key) ? '☑ ' : '☐ '}${COLUMN_LABELS[key]}` })),
    onClick: ({ key }: { key: string }) => onToggle(key),
  };
}
