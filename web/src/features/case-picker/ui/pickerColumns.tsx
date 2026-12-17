/** 用例挑选表格列定义：目标标记、改挂提示与模块/适用端展示。 */
import type { ReactNode } from 'react';
import { Tag, Tooltip } from 'antd';

export type PickerColumn = {
  title: string;
  dataIndex?: string;
  width?: number;
  ellipsis?: boolean;
  render?: (value: any, row: any) => ReactNode;
};

type BuildPickerColumnsArgs = {
  targetSet: Set<number>;
  targetTag: string;
  linkedElsewhere: (row: any) => boolean;
  relink: boolean;
  openCase: (row: any) => void;
};

export function buildPickerColumns({
  targetSet,
  targetTag,
  linkedElsewhere,
  relink,
  openCase,
}: BuildPickerColumnsArgs): PickerColumn[] {
  return [
    {
      title: '编号', dataIndex: 'external_id', width: 116, ellipsis: true,
      render: (v: string, row: any) => <a className="version-case-id mono" onClick={() => openCase(row)}>{v || `#${row.id}`}</a>,
    },
    {
      title: '标题', dataIndex: 'title',
      render: (v: string, row: any) => (
        <span className="vcp-title-cell">
          <a className="vcp-title-main" title={v} onClick={() => openCase(row)}>{v}</a>
          {targetSet.has(row.id) && <Tag className="vcp-joined-tag">{targetTag}</Tag>}
          {linkedElsewhere(row) && (
            <Tooltip title={`已关联「${row.requirement_point_title || '其他需求点'}」${relink ? '，提交后改挂到当前需求点' : '，开启「允许改挂」后可选'}`}>
              <Tag className="vcp-joined-tag vcp-linked-tag">已关联：{row.requirement_point_title || '其他需求点'}</Tag>
            </Tooltip>
          )}
        </span>
      ),
    },
    {
      title: '优先级', dataIndex: 'priority', width: 60,
      render: (v: string) => v ? <Tag className={`version-priority-tag version-priority-${v.toLowerCase()}`}>{v}</Tag> : '—',
    },
    { title: '类型', dataIndex: 'type', width: 60, render: (v: string) => v || '—' },
    {
      title: '模块', width: 148, ellipsis: true,
      render: (_: any, row: any) => {
        const path = [row.module2_name, row.module1_name].filter(Boolean).join(' / ');
        return path ? <Tooltip title={path}><span className="version-case-module">{path}</span></Tooltip> : <span className="muted">未分类</span>;
      },
    },
    { title: '负责人', dataIndex: 'author', width: 78, ellipsis: true, render: (v: string) => v || <span className="muted">—</span> },
    {
      title: '适用端', width: 104, ellipsis: true,
      render: (_: any, row: any) => {
        const names = (row.endpoints || []).map((e: any) => e.name);
        if (!names.length) return <span className="muted">不分端</span>;
        return <Tooltip title={names.join('、')}><span>{names.slice(0, 2).join('、')}{names.length > 2 ? ` +${names.length - 2}` : ''}</span></Tooltip>;
      },
    },
  ];
}
