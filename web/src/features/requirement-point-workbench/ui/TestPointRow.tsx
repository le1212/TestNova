/** 测试点工作台：虚拟列表行。 */
import { memo, useMemo } from 'react';
import { Button, Checkbox, Input, Select, Tag, Tooltip } from 'antd';
import { DeleteOutlined, DownOutlined, PictureOutlined, RightOutlined } from '@ant-design/icons';
import type { TestPoint } from '../../../entities/requirement';
import { CATEGORY_OPTIONS, NONE_POINT, PRIORITY_SELECT_OPTIONS, TECHNIQUE_OPTIONS } from '../model/workbenchShared';

interface TestPointRowProps {
  row: TestPoint;
  index: number;
  expanded: boolean;
  selected: boolean;
  firstInGroup: boolean;
  pointOptions: Array<{ value: string | number; label: string }>;
  protoBoardNames: Map<number, string>;
  onToggleSelected: (index: number) => void;
  onSetRow: (index: number, patch: Partial<TestPoint>) => void;
  onSetDesign: (index: number, patch: Partial<TestPoint>) => void;
  onAssign: (index: number, _pointId: number | null) => void;
  onToggleExpanded: (index: number) => void;
  onDelete: (index: number) => void;
}

/** 单个测试点行：行对象与回调都保持稳定引用，编辑一条只重渲染这一条，不触发整表重算。 */
export const TestPointRow = memo(function TestPointRow({
  row,
  index,
  expanded,
  selected,
  firstInGroup,
  pointOptions,
  protoBoardNames,
  onToggleSelected,
  onSetRow,
  onSetDesign,
  onAssign,
  onToggleExpanded,
  onDelete,
}: TestPointRowProps) {
  const assignOptions = useMemo(
    () => [{ value: NONE_POINT, label: '未归类' }, ...pointOptions],
    [pointOptions]
  );
  return (
    <div className={`requirements-wb-row-wrap${firstInGroup ? ' is-group-first' : ''}`}>
      <div className="requirements-wb-row">
        <Checkbox checked={selected} onChange={() => onToggleSelected(index)} aria-label="选择生成用例" />
        <Input size="small" className="requirements-wb-title" value={row.title} placeholder="测试点描述" onChange={(e) => onSetRow(index, { title: e.target.value })} />
        <Select size="small" className="requirements-wb-category" value={row.category || undefined} placeholder="分类" onChange={(val) => onSetRow(index, { category: val })} options={CATEGORY_OPTIONS} />
        <Select
          size="small"
          className="requirements-wb-assign"
          value={row.requirement_point_id ?? NONE_POINT}
          showSearch
          optionFilterProp="label"
          onChange={(val) => onAssign(index, val === NONE_POINT ? null : Number(val))}
          options={assignOptions}
        />
        <Tag className={`requirements-source-tag ${row.source === 'user' ? 'is-user' : 'is-ai'}`}>{row.source === 'user' ? '用户' : 'AI'}</Tag>
        {row.quality_status === 'incomplete' && (
          <Tooltip title="缺少方法/数据/预期/原文依据，或含未确认占位；展开可补齐">
            <Tag color="orange">待补全</Tag>
          </Tooltip>
        )}
        {row.merged_from && (
          <Tooltip title={`来自已合并需求点「${row.merged_from}」：需求纠偏合并时随迁到当前需求点，非在本点直接提取`}>
            <Tag className="requirements-source-tag is-merged">并入</Tag>
          </Tooltip>
        )}
        {row.prototype_board_id && (
          <Tooltip title={`来源画板：${protoBoardNames.get(row.prototype_board_id) || '画板已随原型更替移除（溯源仅保留章节归属）'}`}>
            <Tag className="requirements-source-tag is-proto"><PictureOutlined /> 画板</Tag>
          </Tooltip>
        )}
        <Button
          size="small"
          type="text"
          icon={expanded ? <DownOutlined /> : <RightOutlined />}
          aria-label={expanded ? '收起测试点设计详情' : '展开测试点设计详情'}
          onClick={() => onToggleExpanded(index)}
        />
        <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除测试点" onClick={() => onDelete(index)} />
      </div>
      {expanded && (
        <div className="requirements-wb-design">
          <div className="requirements-wb-design-grid">
            <label>
              <span>优先级</span>
              <Select
                size="small"
                allowClear
                value={row.priority || undefined}
                placeholder="未设置"
                options={PRIORITY_SELECT_OPTIONS}
                onChange={(value) => onSetDesign(index, { priority: value })}
              />
            </label>
            <label>
              <span>设计方法</span>
              <Select
                size="small"
                allowClear
                value={row.technique || undefined}
                placeholder="未设置"
                options={TECHNIQUE_OPTIONS}
                onChange={(value) => onSetDesign(index, { technique: value })}
              />
            </label>
            <label className="is-wide">
              <span>前置条件</span>
              <Input.TextArea
                autoSize={{ minRows: 2, maxRows: 4 }}
                value={row.precondition || ''}
                placeholder="执行前已具备的账号、数据或状态；多条分行"
                onChange={(event) => onSetDesign(index, { precondition: event.target.value })}
              />
            </label>
            <label className="is-wide">
              <span>方法（操作路径）</span>
              <Input.TextArea
                autoSize={{ minRows: 2, maxRows: 4 }}
                value={row.method || ''}
                placeholder="从入口到触发的具体操作路径"
                onChange={(event) => onSetDesign(index, { method: event.target.value })}
              />
            </label>
            <label className="is-wide">
              <span>数据/条件</span>
              <Input.TextArea
                autoSize={{ minRows: 2, maxRows: 4 }}
                value={row.test_data || ''}
                placeholder="具体输入值、数据组合或边界取值"
                onChange={(event) => onSetDesign(index, { test_data: event.target.value })}
              />
            </label>
            <label className="is-wide">
              <span>预期结果</span>
              <Input.TextArea
                autoSize={{ minRows: 2, maxRows: 5 }}
                value={row.expected || ''}
                placeholder="可观察、可判定的结果；多条分行"
                onChange={(event) => onSetDesign(index, { expected: event.target.value })}
              />
            </label>
            <label className="is-wide">
              <span>需求依据（原文摘录）</span>
              <Input
                size="small"
                value={row.source_excerpt || ''}
                placeholder="需求原文中的逐字依据，用于约束生成用例不编造"
                onChange={(event) => onSetDesign(index, { source_excerpt: event.target.value })}
              />
            </label>
            <label>
              <span>依据定位</span>
              <Input
                size="small"
                value={row.source_ref || ''}
                placeholder="章节 / 需求点编号"
                onChange={(event) => onSetDesign(index, { source_ref: event.target.value })}
              />
            </label>
          </div>
          {row.detail && <div className="requirements-wb-design-detail">摘要：{row.detail}</div>}
        </div>
      )}
    </div>
  );
});

/**
 * 从最新列表里按行身份挑选目标：优先已落库 id，其次「归属点 + 标题」计数匹配。
 * 保存后列表会按服务端 id 重排，沿用旧下标可能把 A 的勾选/生成范围落到 B 上。
 */
