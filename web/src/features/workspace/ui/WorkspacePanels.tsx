/** 我的工作台面板：待办缺陷与协作动态（纯展示，筛选/翻页/流转由页面注入）。 */
import { Button, Empty, Skeleton, Space, Tag, Tooltip } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import { WorkspaceSection } from '../../../shared/ui';
import { formatActivityTime, formatExactMessageTime } from '../../ai';
import {
  ACTIVITY_KIND_OPTIONS,
  DEFECT_SCOPE_OPTIONS,
  activityKindLabel,
  defectStatusText,
  dueLabel,
  resultColor,
  resultText,
  severityText,
  type ActivityItem,
  type ActivityKind,
  type DefectScope,
  type WorkspaceDefect,
} from '../types';

interface DefectPanelProps {
  defects: WorkspaceDefect[];
  total: number;
  counts: Record<string, number>;
  scope: DefectScope;
  page: number;
  maxPage: number;
  loading: boolean;
  onOpenAll: () => void;
  onScopeChange: (scope: DefectScope) => void;
  onPageChange: (page: number) => void;
  onOpen: (id: number) => void;
  onTransition: (item: WorkspaceDefect) => void;
}

export function WorkspaceDefectPanel({
  defects,
  total,
  counts,
  scope,
  page,
  maxPage,
  loading,
  onOpenAll,
  onScopeChange,
  onPageChange,
  onOpen,
  onTransition,
}: DefectPanelProps) {
  return (
        <WorkspaceSection
          className="ws-panel ws-todo-panel"
          title={<span>我的待办缺陷 <span className="ws-panel-count">{total}</span></span>}
          extra={<Button type="link" size="small" onClick={() => onOpenAll()}>全部待办</Button>}
        >
          <div className="ws-chips" role="group" aria-label="待办范围">
            {DEFECT_SCOPE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`ws-chip${scope === option.value ? ' is-active' : ''}`}
                aria-pressed={scope === option.value}
                onClick={() => onScopeChange(option.value as DefectScope)}
              >
                {option.label}<b>{counts[option.value]}</b>
              </button>
            ))}
          </div>
          <div className={`ws-panel-body${loading ? ' is-loading' : ''}`}>
            {loading && <div className="ws-inline-loading"><Skeleton active paragraph={{ rows: 3 }} /></div>}
            {!loading && defects.length === 0 && (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={scope === 'all' ? '暂无待办缺陷' : '当前范围内没有缺陷'} className="ws-empty" />
            )}
            {!loading && defects.map((item) => {
              const due = dueLabel(item.target_fix_date);
              return (
                <div key={item.id} className="ws-todo-row" role="button" tabIndex={0}
                  onClick={() => onOpen(item.id)}
                  onKeyDown={(event) => { if (event.key === 'Enter') onOpen(item.id); }}>
                  <div className="ws-todo-main">
                    <div className="ws-todo-title"><span className="mono">{item.defect_no}</span><span className="ws-todo-title-text" title={item.title}>{item.title}</span></div>
                    <div className="ws-todo-meta">
                      <Tag color={item.priority === 'P0' ? 'error' : item.priority === 'P1' ? 'warning' : 'default'}>{item.priority}</Tag>
                      <Tag color="default">{defectStatusText(item.status)}</Tag>
                      <span>{item.project_name}</span><span className="ws-dot">·</span><span>{severityText(item.severity)}</span>
                      {due.text && <span className={`ws-due is-${due.tone}`}>{due.text}</span>}
                    </div>
                  </div>
                  <Tooltip title="在工作台内流转该缺陷">
                    <Button size="small" icon={<CheckOutlined />} disabled={loading}
                      onClick={(event) => { event.stopPropagation(); onTransition(item); }}>快速流转</Button>
                  </Tooltip>
                </div>
              );
            })}
          </div>
          <div className="ws-panel-footer">
            <span>第 {page} / {maxPage} 页 · 共 {total} 条</span>
            <Space size={4}>
              <Button size="small" disabled={page <= 1 || loading}
                onClick={() => onPageChange(page - 1)}>上一页</Button>
              <Button size="small" disabled={page >= maxPage || loading}
                onClick={() => onPageChange(page + 1)}>下一页</Button>
            </Space>
          </div>
        </WorkspaceSection>
  );
}

interface ActivityPanelProps {
  activity: ActivityItem[];
  total: number;
  unread: number;
  kind: ActivityKind;
  page: number;
  maxPage: number;
  loading: boolean;
  markAllBusy: boolean;
  onKindChange: (kind: ActivityKind) => void;
  onPageChange: (page: number) => void;
  onOpen: (item: ActivityItem) => void;
  onMarkAllRead: () => void;
}

export function WorkspaceActivityPanel({
  activity,
  total,
  unread,
  kind,
  page,
  maxPage,
  loading,
  markAllBusy,
  onKindChange,
  onPageChange,
  onOpen,
  onMarkAllRead,
}: ActivityPanelProps) {
  return (
      <WorkspaceSection
        className="ws-panel ws-activity-panel"
        title={<span>协作动态 <span className="ws-panel-count">{total}</span></span>}
        extra={<Space size={8}>
          {unread > 0 && <Button size="small" type="link" loading={markAllBusy} onClick={() => void onMarkAllRead()}>全部已读 ({unread})</Button>}
        </Space>}
      >
        <div className="ws-chips" role="group" aria-label="动态类型">
          {ACTIVITY_KIND_OPTIONS.map((option) => (
            <button key={option.value} type="button"
              className={`ws-chip${kind === option.value ? ' is-active' : ''}`}
              aria-pressed={kind === option.value}
              onClick={() => onKindChange(option.value as ActivityKind)}>
              {option.label}
            </button>
          ))}
        </div>
        <div className={`ws-panel-body ws-activity-body${loading ? ' is-loading' : ''}`}>
          {loading && <div className="ws-inline-loading"><Skeleton active paragraph={{ rows: 3 }} /></div>}
          {!loading && activity.length === 0 && (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前范围内暂无动态" className="ws-empty" />
          )}
          {!loading && activity.map((item) => (
            <div key={item.id} className={`ws-activity-row${item.unread ? ' is-unread' : ''}`} role="button" tabIndex={0}
              onClick={() => void onOpen(item)}
              onKeyDown={(event) => { if (event.key === 'Enter') void onOpen(item); }}>
              <span className="ws-activity-dot" style={{ background: resultColor(item.result) }} />
              <div className="ws-activity-main">
                <div className="ws-activity-title" title={item.title}>{item.title}</div>
                <div className="ws-activity-meta">
                  <Tag color="default">{activityKindLabel(item)}</Tag>
                  {item.result && <Tag color={item.result === 'passed' ? 'success' : item.result === 'failed' ? 'error' : 'default'}>{resultText(item.result)}</Tag>}
                  {item.meta && <span className="ws-activity-meta-text" title={item.meta}>{item.meta}</span>}
                </div>
              </div>
              <time dateTime={item.ts} title={formatExactMessageTime(item.ts)}>{formatActivityTime(item.ts)}</time>
              {item.unread && <span className="ws-unread-dot" aria-label="未读" />}
            </div>
          ))}
        </div>
        <div className="ws-panel-footer">
          <span>第 {page} / {maxPage} 页 · 共 {total} 条</span>
          <Space size={4}>
            <Button size="small" disabled={page <= 1 || loading}
              onClick={() => onPageChange(page - 1)}>上一页</Button>
            <Button size="small" disabled={page >= maxPage || loading}
              onClick={() => onPageChange(page + 1)}>下一页</Button>
          </Space>
        </div>
      </WorkspaceSection>
  );
}
