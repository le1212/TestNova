/** 变更回归：筛选类型、常量与小工具。 */
import { Tag, Tooltip } from 'antd';
import { formatDate } from '../../../shared/lib/date';
import { REASON_META } from '../../../entities/gitlab';

/** 行内展开的截断展示上限：超出部分提示去评审抽屉看全量，避免单行渲染数百文件。 */
export const EXPAND_COMMIT_LIMIT = 10;
export const EXPAND_FILE_LIMIT = 20;

export interface PushFilters {
  repository_id?: number;
  author: string;
  branch: string;
  keyword: string;
  range: any;
  has_pending: boolean;
}

export const EMPTY_FILTERS: PushFilters = { repository_id: undefined, author: '', branch: '', keyword: '', range: null, has_pending: false };

export function formatDateTime(value?: string | null): string {
  return formatDate(value, 'YYYY-MM-DD HH:mm');
}

export function reasonTags(reasons: any[]): JSX.Element {
  const list = Array.isArray(reasons) ? reasons : [];
  if (!list.length) return <span className="muted">—</span>;
  return (
    <div className="regression-reason-tags">
      {list.slice(0, 2).map((reason: any, index: number) => {
        const meta = REASON_META[reason.type] || { label: reason.type, color: 'default' };
        const text = String(reason.reason || meta.label);
        return (
          <Tooltip key={`${reason.type}-${index}`} title={text}>
            <Tag color={meta.color}>{text.length <= 14 ? text : meta.label}</Tag>
          </Tooltip>
        );
      })}
      {list.length > 2 && (
        <Tooltip title={list.slice(2).map((reason: any) => String(reason.reason || REASON_META[reason.type]?.label || reason.type)).join('；')}>
          <Tag>+{list.length - 2}</Tag>
        </Tooltip>
      )}
    </div>
  );
}
