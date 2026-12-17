/** 用例挑选工具栏：筛选下拉的单行收纳、「显示已加入」与重置。 */
import type { RefObject } from 'react';
import { Button, Popover, Select, Switch, Tooltip } from 'antd';
import { ClearOutlined } from '@ant-design/icons';
import { CASE_STATUS_MAP } from '../../../entities/case';
import { PRIORITY_OPTIONS } from '../model/pickerData';

export type PickerOption = { value: string; label: string };

const TYPE_OPTIONS: PickerOption[] = ['功能', '接口', '性能', '兼容', '安全'].map((v) => ({ value: v, label: v }));

type PickerToolbarProps = {
  statuses: string[];
  priorities: string[];
  types: string[];
  tags: string[];
  endpointIds: number[];
  sort: string;
  setStatuses: (value: string[]) => void;
  setPriorities: (value: string[]) => void;
  setTypes: (value: string[]) => void;
  setTags: (value: string[]) => void;
  setEndpointIds: (value: number[]) => void;
  setSort: (value: string) => void;
  tagOptions: PickerOption[];
  endpointList: Array<{ id: number; name: string }>;
  visibleFilterCount: number;
  hiddenFilterActive: boolean;
  moreOpen: boolean;
  setMoreOpen: (open: boolean) => void;
  showTarget: boolean;
  setShowTarget: (checked: boolean) => void;
  showTargetLabel: string;
  allowRelink: boolean;
  relink: boolean;
  onRelinkChange?: (value: boolean) => void;
  resetFilters: () => void;
  toolbarRef: RefObject<HTMLDivElement>;
};

export default function PickerToolbar({
  statuses,
  priorities,
  types,
  tags,
  endpointIds,
  sort,
  setStatuses,
  setPriorities,
  setTypes,
  setTags,
  setEndpointIds,
  setSort,
  tagOptions,
  endpointList,
  visibleFilterCount,
  hiddenFilterActive,
  moreOpen,
  setMoreOpen,
  showTarget,
  setShowTarget,
  showTargetLabel,
  allowRelink,
  relink,
  onRelinkChange,
  resetFilters,
  toolbarRef,
}: PickerToolbarProps) {
  const filterItems = [
    <Select
      key="status" className="vcp-f-status" mode="multiple" allowClear placeholder="状态" maxTagCount={1}
      popupMatchSelectWidth={false} value={statuses} onChange={setStatuses}
      options={Object.entries(CASE_STATUS_MAP).map(([value, label]) => ({ value, label }))}
    />,
    <Select
      key="priority" className="vcp-f-priority" mode="multiple" allowClear placeholder="优先级" maxTagCount={1}
      popupMatchSelectWidth={false} value={priorities} onChange={setPriorities} options={PRIORITY_OPTIONS}
    />,
    <Select
      key="type" className="vcp-f-type" mode="multiple" allowClear placeholder="类型" maxTagCount={1}
      popupMatchSelectWidth={false} value={types} onChange={setTypes} options={TYPE_OPTIONS}
    />,
    <Select
      key="tag" className="vcp-f-tag" mode="multiple" allowClear placeholder="标签" maxTagCount={1}
      popupMatchSelectWidth={false} value={tags} onChange={setTags} options={tagOptions}
      notFoundContent="暂无标签"
    />,
    <Select
      key="endpoint" className="vcp-f-endpoint" mode="multiple" allowClear placeholder="适用端" maxTagCount={1}
      popupMatchSelectWidth={false} value={endpointIds} onChange={setEndpointIds}
      options={endpointList.map((e) => ({ value: e.id, label: e.name }))}
      notFoundContent="暂无适用端"
    />,
    <Select
      key="sort" className="vcp-f-sort" popupMatchSelectWidth={false} value={sort} onChange={setSort}
      options={[{ value: 'newest', label: '最新优先' }, { value: 'priority', label: '按优先级' }, { value: 'title', label: '按标题' }]}
    />,
  ];

  return (
    <div className="vcp-toolbar" ref={toolbarRef}>
      {filterItems.slice(0, visibleFilterCount)}
      {visibleFilterCount < filterItems.length && (
        <Popover
          open={moreOpen}
          onOpenChange={setMoreOpen}
          trigger="click"
          placement="bottomRight"
          content={<div className="vcp-more-panel">{filterItems.slice(visibleFilterCount)}</div>}
        >
          <Button className={`vcp-more-btn${hiddenFilterActive ? ' is-active' : ''}`}>+{filterItems.length - visibleFilterCount}</Button>
        </Popover>
      )}
      <span className="vcp-switch-group">
        <span className="vcp-switch">
          <Switch
            size="small"
            checked={showTarget}
            onChange={(checked) => {
              setShowTarget(checked);
              // 关掉已关联列表时同步关闭改挂：避免不可见的行仍被「全选匹配」选中
              if (!checked) onRelinkChange?.(false);
            }}
          />
          {showTargetLabel}
        </span>
        {allowRelink && showTarget && (
          <Tooltip title="把已关联其他需求点的用例改挂到当前需求点；提交前会二次确认，原关联会被解除">
            <span className="vcp-switch">
              <Switch size="small" checked={relink} onChange={(checked) => onRelinkChange?.(checked)} />
              允许改挂
            </span>
          </Tooltip>
        )}
      </span>
      <Tooltip title="重置筛选">
        <Button type="text" icon={<ClearOutlined />} onClick={resetFilters} />
      </Tooltip>
    </div>
  );
}
