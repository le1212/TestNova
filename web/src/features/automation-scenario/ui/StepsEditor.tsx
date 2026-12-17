/**
 * 步骤编排编辑器（steps 格式场景）：每步一行受控行（动作 + 按动作动态显隐字段 + 排序/增删），
 * 行尾实时人类可读标签。动作白名单与后端 scenarioRunner 的 STEP_ACTIONS 保持一致。
 */
import { Button, Input, Select, Tooltip } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';

export type ScenarioStep = { action: string; selector?: string; value?: string; note?: string };

export const STEP_ACTIONS = [
  'goto', 'click', 'fill', 'select', 'press', 'hover', 'wait',
  'assert_text', 'assert_exists', 'assert_not_exists', 'assert_url', 'assert_title', 'screenshot',
] as const;

export const ACTION_LABELS: Record<string, string> = {
  goto: '打开页面', click: '点击元素', fill: '填写输入框', select: '选择选项',
  press: '按键', hover: '悬停元素', wait: '等待',
  assert_text: '校验文本', assert_exists: '校验存在', assert_not_exists: '校验不存在',
  assert_url: '校验地址', assert_title: '校验标题', screenshot: '截图',
};

/** 各动作显示哪些输入列（value/selector/note），与后端 STEP_REQUIRED_FIELDS 对应。 */
const ACTION_FIELDS: Record<string, { value?: boolean; selector?: boolean }> = {
  goto: { value: true },
  click: { selector: true },
  fill: { selector: true, value: true },
  select: { selector: true, value: true },
  press: { selector: true, value: true },
  hover: { selector: true },
  wait: { value: true },
  assert_text: { selector: true, value: true },
  assert_exists: { selector: true },
  assert_not_exists: { selector: true },
  assert_url: { value: true },
  assert_title: { value: true },
  screenshot: {},
};

/** 行尾人类可读摘要（与后端 formatScenarioStep 同口径）。 */
export function stepSummary(step: ScenarioStep): string {
  const note = String(step.note || '').trim();
  if (note) return note;
  const label = ACTION_LABELS[step.action] || step.action || '步骤';
  const value = step.value === undefined || step.value === null ? '' : String(step.value);
  if (step.action === 'wait') return `等待 ${Number(value || 500)} 毫秒`;
  return value ? `${label}「${value}」` : label;
}

export default function StepsEditor(props: {
  steps: ScenarioStep[];
  onChange: (steps: ScenarioStep[]) => void;
}) {
  const { steps, onChange } = props;

  const update = (index: number, patch: Partial<ScenarioStep>) => {
    onChange(steps.map((step, i) => (i === index ? { ...step, ...patch } : step)));
  };
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };
  const remove = (index: number) => onChange(steps.filter((_, i) => i !== index));
  const insert = (index: number) => {
    const next = [...steps];
    next.splice(index + 1, 0, { action: 'click', selector: '', note: '' });
    onChange(next);
  };

  return (
    <div className="automation-steps-editor">
      {steps.map((step, index) => {
        const fields = ACTION_FIELDS[step.action] || {};
        return (
          <div className="automation-step-row" key={index}>
            <span className="automation-step-no">{index + 1}</span>
            <Select
              className="automation-step-action"
              size="small"
              value={step.action}
              onChange={(action) => update(index, { action })}
              options={STEP_ACTIONS.map((action) => ({ value: action, label: ACTION_LABELS[action] || action }))}
              aria-label={`第 ${index + 1} 步动作`}
            />
            {fields.selector && (
              <Input
                className="automation-step-input"
                size="small"
                value={step.selector || ''}
                onChange={(event) => update(index, { selector: event.target.value })}
                placeholder="元素选择器"
                aria-label={`第 ${index + 1} 步选择器`}
              />
            )}
            {fields.value && (
              <Input
                className="automation-step-input"
                size="small"
                value={step.value ?? ''}
                onChange={(event) => update(index, { value: event.target.value })}
                placeholder={step.action === 'wait' ? '等待毫秒数' : step.action === 'goto' ? '页面地址，支持 {{BASE_URL}}' : '取值'}
                aria-label={`第 ${index + 1} 步取值`}
              />
            )}
            <Input
              className="automation-step-note"
              size="small"
              value={step.note || ''}
              onChange={(event) => update(index, { note: event.target.value })}
              placeholder="备注"
              aria-label={`第 ${index + 1} 步备注`}
            />
            <Tooltip title={stepSummary(step)}>
              <span className="automation-step-summary muted">{stepSummary(step)}</span>
            </Tooltip>
            <span className="automation-step-ops">
              <Tooltip title="上移"><Button type="text" size="small" icon={<ArrowUpOutlined />} disabled={index === 0} aria-label={`第 ${index + 1} 步上移`} onClick={() => move(index, -1)} /></Tooltip>
              <Tooltip title="下移"><Button type="text" size="small" icon={<ArrowDownOutlined />} disabled={index === steps.length - 1} aria-label={`第 ${index + 1} 步下移`} onClick={() => move(index, 1)} /></Tooltip>
              <Tooltip title="在下方插入步骤"><Button type="text" size="small" icon={<PlusOutlined />} aria-label={`在第 ${index + 1} 步后插入`} onClick={() => insert(index)} /></Tooltip>
              <Tooltip title="删除此步"><Button type="text" size="small" danger icon={<DeleteOutlined />} aria-label={`删除第 ${index + 1} 步`} onClick={() => remove(index)} /></Tooltip>
            </span>
          </div>
        );
      })}
      <Button
        type="dashed"
        block
        icon={<PlusOutlined />}
        aria-label="添加步骤"
        onClick={() => onChange([...steps, { action: 'click', selector: '', note: '' }])}
      >
        添加步骤
      </Button>
    </div>
  );
}
