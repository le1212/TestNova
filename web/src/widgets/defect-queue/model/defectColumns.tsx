/** 缺陷表格列定义：按权限与回收站状态生成，渲染回调由调用方注入。 */
import { UserSwitchOutlined, DeleteOutlined, UndoOutlined, EyeOutlined, FileTextOutlined, PlayCircleOutlined, FileDoneOutlined } from '@ant-design/icons';
import { Button, Space, Tag, Tooltip } from 'antd';
import { OPEN_DEFECT_STATUSES, RESOLUTION_LABEL, normalizeSeverity, severityLabel, STATUS_COLOR, STATUS_LABEL } from '../../../entities/defect';
import type { DefectRow } from './defectQueueModel';

interface ColumnActions {
  isAdmin: boolean;
  showDeleted: boolean;
  userId?: number;
  navigate: (_destination: string) => void;
  assignToMe: (row: DefectRow) => void;
  deleteDefect: (row: DefectRow) => void;
  restoreDefect: (row: DefectRow) => void;
}

export function buildDefectColumns(actions: ColumnActions) {
  const { isAdmin, showDeleted, userId, navigate, assignToMe, deleteDefect, restoreDefect } = actions;
  return [
    { title: '编号', dataIndex: 'defect_no', width: 150, render: (value: string, row: DefectRow) => <a className="mono defect-no" onClick={() => navigate(`/defects/${row.id}`)}>{value}</a> },
    { title: '标题', dataIndex: 'title', ellipsis: true, render: (value: string, row: DefectRow) => <a onClick={() => navigate(`/defects/${row.id}`)}>{value}</a> },
    { title: '严重度', dataIndex: 'severity', width: 84, render: (value: string) => <span className="defect-sev"><i className={`defect-sev-dot is-${normalizeSeverity(value)}`} />{severityLabel(value)}</span> },
    { title: '优先级', dataIndex: 'priority', width: 68 },
    { title: '状态', dataIndex: 'status', width: 92, render: (value: string) => <Tag color={STATUS_COLOR[value]}>{STATUS_LABEL[value] || value}</Tag> },
    { title: '解决方案', dataIndex: 'resolution_type', width: 108, render: (value: string) => value ? <Tag>{RESOLUTION_LABEL[value] || value}</Tag> : <span className="muted">-</span> },
    { title: '创建时间', dataIndex: 'created_at', width: 140, render: (value: string) => (value || '').slice(0, 16) },
    { title: '由谁创建', dataIndex: 'reporter_name', width: 96, render: (value: string) => value || <span className="muted">未知</span> },
    { title: '验证人', dataIndex: 'verifier_name', width: 96, render: (value: string) => value || <span className="muted">未指定</span> },
    { title: '等待谁处理', dataIndex: 'current_node_assignee_name', width: 106, render: (value: string, row: DefectRow) => value || (['closed', 'invalid', 'duplicate'].includes(row.status) ? '—' : <span className="muted">未分配</span>) },
    { title: '计划修复', dataIndex: 'target_fix_date', width: 100, render: (value: string, row: DefectRow) => <span className={row.due_state === 'overdue' ? 'defect-overdue' : row.due_state === 'due_soon' ? 'defect-due-soon' : ''}>{value || '-'}</span> },
    { title: '来源', dataIndex: 'source', width: 68, render: (value: string) => value === 'execution' ? '执行' : value === 'ai' ? 'AI' : '手工' },
    { title: '存续时长', dataIndex: 'age_days', width: 80, render: (value: number) => `${value || 0} 天` },
    {
      title: '关联', key: 'links', width: 124,
      render: (_: unknown, row: DefectRow) => (
        <Tooltip title={`关联 ${row.case_count || 0} 用例 · ${row.execution_count || 0} 执行 · ${row.requirement_count || 0} 需求`}>
          <span className="defect-link-counts">
            <span><FileTextOutlined /> {row.case_count || 0}</span>
            <span><PlayCircleOutlined /> {row.execution_count || 0}</span>
            <span><FileDoneOutlined /> {row.requirement_count || 0}</span>
          </span>
        </Tooltip>
      ),
    },
    {
      title: '操作', key: 'operation', width: isAdmin ? 108 : 84, fixed: 'right' as const,
      render: (_: unknown, row: DefectRow) => (
        <Space size={0} /* 按钮自带 padding，零间距分组 */>
          {showDeleted ? (
            <Tooltip title="恢复缺陷"><Button type="text" size="small" icon={<UndoOutlined />} onClick={() => restoreDefect(row)} /></Tooltip>
          ) : (
            <>
              {OPEN_DEFECT_STATUSES.includes(row.status) && row.current_node_assignee_id !== userId && (
                <Tooltip title="转给我处理"><Button type="text" size="small" icon={<UserSwitchOutlined />} onClick={() => assignToMe(row)} /></Tooltip>
              )}
              {isAdmin && (
                <Tooltip title="删除缺陷（软删除，可恢复）"><Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => deleteDefect(row)} /></Tooltip>
              )}
            </>
          )}
          <Tooltip title="查看详情"><Button type="text" size="small" icon={<EyeOutlined />} onClick={() => navigate(`/defects/${row.id}`)} /></Tooltip>
        </Space>
      ),
    },
  ];
}
