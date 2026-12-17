import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  Drawer,
  Input,
  Select,
  Tag,
  Empty,
} from 'antd';
import { ThunderboltOutlined } from '@ant-design/icons';
import { RESULT_MAP } from '../../../entities/execution';
import { PRIORITY_MAP } from '../../../shared/config/priority';
import { VirtualList, type VirtualListHandle } from '../../../shared/ui';

/** 单行标题约 63px、折成两行约 83px；未测量行按均值占位，实测后行高自动校正。 */
const CASE_ROW_ESTIMATE = 66;
const getCaseKey = (item: any) => item.key;

type CaseRowProps = {
  item: any;
  itemIndex: number;
  active: boolean;
  selected: boolean;
  roundWritable: boolean;
  result: string;
  onSelect: (index: number) => void;
  onClose: () => void;
  onToggleSelect: (key: string, checked: boolean) => void;
};

/** 行组件记忆化：滚动只重渲染新进入视口的少数行，其余行跳过 diff。 */
const CaseRow = memo(function CaseRow({ item, itemIndex, active, selected, roundWritable, result, onSelect, onClose, onToggleSelect }: CaseRowProps) {
  const resultMeta = RESULT_MAP[result] || RESULT_MAP.unexecuted;
  const moduleName = [item.module1_name, item.module2_name, item.module3_name].filter(Boolean).join(' / ');
  return (
    <div
      role="button"
      tabIndex={0}
      data-instance-key={item.key}
      className={`exec-drawer-case${active ? ' active' : ''}${roundWritable ? '' : ' read-only'}`}
      onClick={() => { onSelect(itemIndex); onClose(); }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect(itemIndex);
          onClose();
        }
      }}
    >
      {roundWritable && (
        <Checkbox
          checked={selected}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => onToggleSelect(item.key, event.target.checked)}
        />
      )}
      <span className="exec-drawer-index">{itemIndex >= 0 ? itemIndex + 1 : ''}</span>
      <span className="exec-drawer-case-body">
        <span className="exec-drawer-case-title" title={item.title}>{item.title}</span>
        <span className="exec-drawer-case-meta">
          <span>{item.external_id || `PROJECT-GENERAL-${String(item.id).padStart(6, '0')}`}</span>
          {item.endpoint_name && <span className="exec-drawer-endpoint">{item.endpoint_name}</span>}
          {moduleName && <span>{moduleName}</span>}
        </span>
      </span>
      <span className="exec-drawer-case-state">
        <Tag color={PRIORITY_MAP[item.priority]}>{item.priority}</Tag>
        <span className="exec-result-state" style={{ color: resultMeta.color }}><Badge color={resultMeta.color} />{resultMeta.label}</span>
      </span>
    </div>
  );
});

type ModuleOption = { value: string; label: string };

export type CaseDrawerProps = {
  open: boolean;
  cases: any[];
  visibleCases: any[];
  recordMap: Record<string, any>;
  currentIndex: number;
  roundWritable: boolean;
  saving: boolean;
  selectedBatch: string[];
  executedCount: number;
  keyword: string;
  resultFilter?: string;
  /** 执行范围候选：本轮实际涉及的模块路径（含「未分类」）。 */
  moduleOptions: ModuleOption[];
  /** 执行范围当前选中模块；非空时列表与「进入下一条」都只在这些模块内进行。 */
  moduleFilter: string[];
  onModuleFilterChange: (_modules: string[]) => void;
  onClose: () => void;
  onSelectIndex: (index: number) => void;
  onBatchResult: (result: string) => void;
  onSelectedBatchChange: (_ids: string[]) => void;
  onKeywordChange: (value: string) => void;
  onResultFilterChange: (value: string | undefined) => void;
  onAiBatchMaintain: () => void;
};

function CaseDrawerView(props: CaseDrawerProps) {
  const {
    open, cases, visibleCases, recordMap, currentIndex, roundWritable, saving, selectedBatch, executedCount,
    keyword, resultFilter, moduleOptions, moduleFilter, onModuleFilterChange,
    onClose, onSelectIndex, onBatchResult, onSelectedBatchChange, onKeywordChange, onResultFilterChange, onAiBatchMaintain,
  } = props;
  const listRef = useRef<VirtualListHandle>(null);
  const caseIndexMap = useMemo(() => new Map(cases.map((item, index) => [item.key, index])), [cases]);
  const selectedSet = useMemo(() => new Set(selectedBatch), [selectedBatch]);

  const selectedBatchRef = useRef(selectedBatch);
  selectedBatchRef.current = selectedBatch;
  const toggleSelect = useCallback((key: string, checked: boolean) => {
    const current = selectedBatchRef.current;
    onSelectedBatchChange(checked ? [...current, key] : current.filter((k) => k !== key));
  }, [onSelectedBatchChange]);

  // 打开瞬间定位到当前用例；执行记录刷新会重建过滤结果，这里用 ref 取最新值，避免重复定位打断滚动。
  const locateStateRef = useRef({ cases, currentIndex, visibleCases });
  locateStateRef.current = { cases, currentIndex, visibleCases };

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      const state = locateStateRef.current;
      const activeKey = state.cases[state.currentIndex]?.key;
      const visibleIndex = state.visibleCases.findIndex((item) => item.key === activeKey);
      // 当前用例被筛选条件排除时不强行定位，停在新结果顶部更符合预期。
      if (visibleIndex >= 0) listRef.current?.scrollToIndex(visibleIndex, 'center');
      else listRef.current?.scrollToTop();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    listRef.current?.scrollToTop();
  }, [keyword, resultFilter, moduleFilter]);

  const renderCase = useCallback((item: any) => {
    const itemIndex = caseIndexMap.get(item.key) ?? -1;
    return (
      <CaseRow
        item={item}
        itemIndex={itemIndex}
        active={itemIndex === currentIndex}
        selected={selectedSet.has(item.key)}
        roundWritable={roundWritable}
        result={recordMap[item.key]?.result || 'unexecuted'}
        onSelect={onSelectIndex}
        onClose={onClose}
        onToggleSelect={toggleSelect}
      />
    );
  }, [caseIndexMap, currentIndex, recordMap, roundWritable, selectedSet, onSelectIndex, onClose, toggleSelect]);

  return (
    <Drawer
      className="exec-case-drawer"
      title={<div className="exec-drawer-title"><span>用例列表</span><b>{visibleCases.length}</b><span className="muted">/ {cases.length}</span></div>}
      open={open}
      onClose={() => onClose()}
      width={600}
      footer={
        roundWritable ? (
          <div className="exec-drawer-batch">
            <span className="muted">{selectedBatch.length ? `已选 ${selectedBatch.length} 条` : '未选择用例'}</span>
            <div className="exec-drawer-batch-actions">
              <Select
                disabled={!selectedBatch.length || saving}
                placeholder="批量标记为"
                style={{ width: 150 }}
                onChange={(value) => void onBatchResult(value)}
                options={[
                  { value: 'passed', label: '标记为通过' },
                  { value: 'skipped', label: '标记为跳过' },
                ]}
              />
              <Button
                size="small"
                icon={<ThunderboltOutlined />}
                disabled={!selectedBatch.length || saving}
                onClick={onAiBatchMaintain}
              >
                AI 批量维护
              </Button>
            </div>
          </div>
        ) : null
      }
      extra={
        <span className="exec-drawer-progress">已执行 {executedCount} / {cases.length}</span>
      }
    >
      <div className="exec-drawer-controls">
        <Input.Search
          allowClear
          value={keyword}
          onChange={(event) => onKeywordChange(event.target.value)}
          onKeyDown={(event) => {
            // 搜索框是原生 type="search"：聚焦时按 ESC 会被浏览器清空内容，导致关抽屉的同时丢掉搜索词。
            // 取消原生清空后 antd 的 ESC 关抽屉也会被拦（它检查默认行为），这里显式调用关闭，行为与关闭按钮对齐。
            if (event.key === 'Escape') {
              event.preventDefault();
              onClose();
            }
          }}
          placeholder="搜索标题、编号、模块或端"
        />
        <Select allowClear value={resultFilter} onChange={onResultFilterChange} placeholder="全部执行状态" options={Object.entries(RESULT_MAP).map(([value, item]) => ({ value, label: item.label }))} />
        <Select
          className="exec-drawer-module-select"
          mode="multiple"
          allowClear
          value={moduleFilter}
          onChange={onModuleFilterChange}
          maxTagCount="responsive"
          placeholder="按模块限定执行范围（可多选，不选 = 全部）"
          options={moduleOptions}
        />
      </div>
      <VirtualList
        ref={listRef}
        className="exec-drawer-list"
        items={visibleCases}
        itemKey={getCaseKey}
        estimateHeight={CASE_ROW_ESTIMATE}
        renderItem={renderCase}
        empty={<Empty description="没有符合条件的用例" style={{ padding: '56px 0' }} />}
      />
    </Drawer>
  );
}

/** 抽屉常驻挂载：props 未变时（如备注输入）跳过整棵子树，避免影响当前用例的输入响应。 */
export const CaseDrawer = memo(CaseDrawerView);
