/** 接口流程步骤的启停开关与控制器详情编辑（纯展示，patch 由编辑器注入）。 */
import type { ReactNode } from 'react';
import { Button, Input, InputNumber, Select, Space, Tooltip } from 'antd';
import { DeleteOutlined, EyeInvisibleOutlined, EyeOutlined, PlusOutlined } from '@ant-design/icons';
import { METHOD_COLOR, OPERATOR_OPTIONS, emptyApiStep, type ApiFlowStep } from '../lib/apiFlowModel';

/** 控制器节点折叠态摘要（与引擎日志同口径）。 */
export function controllerSummary(step: ApiFlowStep): string {
  if (step.type === 'condition') {
    const condition = step.condition;
    return condition ? `{{${condition.left}}} ${condition.operator} {{${condition.right}}}` : '无条件（恒成立）';
  }
  if (step.type === 'loop') {
    const loop = step.loop;
    if (!loop) return '循环';
    if (loop.mode === 'count') return `循环 ${Number(loop.count ?? 1)} 次`;
    if (loop.mode === 'while') return '条件循环（while）';
    return `遍历 {{${loop.list_var || 'list'}}}`;
  }
  return `等待 ${Number(step.ms ?? 500)}ms`;
}

/** 步骤行启停切换：停用态行置灰 + 摘要打删除线（引擎跳过该步并记日志）。 */
export function StepToggle({ step, index, readOnly, patchStep }: {
  step: ApiFlowStep; index: number; readOnly?: boolean; patchStep: (index: number, patch: Partial<ApiFlowStep>) => void;
}) {
  const enabled = step.enabled !== false;
  const disabled = Boolean(readOnly);
  return (
    <Tooltip title={enabled ? '停用该步骤（执行时跳过）' : '启用该步骤'}>
      <Button
        type="text"
        size="small"
        aria-label={enabled ? '停用步骤' : '启用步骤'}
        disabled={disabled}
        icon={enabled ? <EyeOutlined /> : <EyeInvisibleOutlined />}
        onClick={() => patchStep(index, { enabled: !enabled })}
      />
    </Tooltip>
  );
}

/** 控制器节点详情编辑（condition 三元比较 / loop 模式与参数 / wait 毫秒）。patch 由组件注入（服务端引擎契约见 scenarioRunner.runNode）。 */
export function renderControllerDetail(step: ApiFlowStep, index: number, readOnlyFlag: boolean | undefined, patchStep: (index: number, patch: Partial<ApiFlowStep>) => void): ReactNode {
  const readOnly = Boolean(readOnlyFlag);
  const patch = (partial: Partial<ApiFlowStep>) => patchStep(index, partial);
  if (step.type === 'condition') {
    const condition = step.condition ?? { left: '', operator: 'equals', right: '' };
    return (
      <div>
        <Input
          value={step.name} disabled={readOnly} placeholder="名称" style={{ marginBottom: 8 }}
          onChange={(event) => patch({ name: event.target.value })}
        />
        <div className="api-flow-field-label">执行条件（全部支持 {'{{变量}}'} 插值；留空恒成立）</div>
        <Space.Compact block style={{ marginBottom: 8 }}>
          <Input value={condition.left} disabled={readOnly} placeholder="左值，如 {{token}}" style={{ width: '34%' }} onChange={(event) => patch({ condition: { ...condition, left: event.target.value } })} />
          <Select value={condition.operator} style={{ width: '26%' }} disabled={readOnly} options={OPERATOR_OPTIONS} onChange={(operator) => patch({ condition: { ...condition, operator } })} />
          <Input value={condition.right} disabled={readOnly} placeholder="右值，如 200" style={{ width: '30%' }} onChange={(event) => patch({ condition: { ...condition, right: event.target.value } })} />
          <Button disabled={readOnly} icon={<DeleteOutlined />} style={{ width: '10%' }} onClick={() => patch({ condition: { left: '', operator: 'equals', right: '' } })} />
        </Space.Compact>
        <div className="api-flow-field-label">子步骤（条件成立时按序执行）</div>
        {(step.children ?? []).map((child, childIndex) => (
          <div key={childIndex} className="api-flow-child-row">
            <span className="api-flow-method" style={{ color: METHOD_COLOR[child.method ?? 'GET'] }}>{child.method ?? 'GET'}</span>
            <Input value={child.url ?? ''} disabled={readOnly} placeholder="子请求 URL" style={{ flex: 1 }} onChange={(event) => patch({ children: (step.children ?? []).map((c, i) => (i === childIndex ? { ...c, url: event.target.value } : c)) })} />
            <Button disabled={readOnly} icon={<DeleteOutlined />} onClick={() => patch({ children: (step.children ?? []).filter((_, i) => i !== childIndex) })} />
          </div>
        ))}
        <Button size="small" type="text" icon={<PlusOutlined />} disabled={readOnly} onClick={() => patch({ children: [...(step.children ?? []), emptyApiStep()] })}>
          加一个子请求
        </Button>
        <div className="muted" style={{ fontSize: 12 }}>更深层嵌套请切换源码模式手写 JSON（引擎支持任意层级递归）。</div>
      </div>
    );
  }
  if (step.type === 'loop') {
    const loop = step.loop ?? { mode: 'count' as const };
    return (
      <div>
        <Input value={step.name} disabled={readOnly} placeholder="名称" style={{ marginBottom: 8 }} onChange={(event) => patch({ name: event.target.value })} />
        <Space.Compact block style={{ marginBottom: 8 }}>
          <Select
            value={loop.mode} style={{ width: '40%' }} disabled={readOnly}
            options={[{ value: 'count', label: '固定次数' }, { value: 'while', label: '条件循环' }, { value: 'forEach', label: '遍历列表变量' }]}
            onChange={(mode) => patch({ loop: { ...loop, mode } as ApiFlowStep['loop'] })}
          />
          {loop.mode === 'count' && (
            <InputNumber min={1} max={1000} value={Number(loop.count ?? 1)} disabled={readOnly} placeholder="次数" style={{ width: '60%' }} onChange={(value) => patch({ loop: { ...loop, count: Number(value ?? 1) } })} />
          )}
          {loop.mode === 'forEach' && (
            <>
              <Input value={loop.list_var ?? ''} disabled={readOnly} placeholder="列表变量名，如 list" style={{ width: '35%' }} onChange={(event) => patch({ loop: { ...loop, list_var: event.target.value } })} />
              <Input value={loop.item_var ?? 'item'} disabled={readOnly} placeholder="元素变量名" style={{ width: '25%' }} onChange={(event) => patch({ loop: { ...loop, item_var: event.target.value } })} />
            </>
          )}
        </Space.Compact>
        {loop.mode === 'while' && (
          <Space.Compact block style={{ marginBottom: 8 }}>
            <Input value={loop.condition?.left ?? ''} disabled={readOnly} placeholder="左值，如 {{page}} < 5" style={{ width: '40%' }} onChange={(event) => patch({ loop: { ...loop, condition: { left: event.target.value, operator: loop.condition?.operator ?? 'equals', right: loop.condition?.right ?? '' } } })} />
            <Input value={loop.condition?.right ?? ''} disabled={readOnly} placeholder="右值" style={{ width: '40%' }} onChange={(event) => patch({ loop: { ...loop, condition: { left: loop.condition?.left ?? '', operator: loop.condition?.operator ?? 'equals', right: event.target.value } } })} />
          </Space.Compact>
        )}
        <div className="api-flow-field-label">循环体子步骤（每轮按序执行；子请求可用 {'{{item}}'}/{'{{__index}}'}）</div>
        {(step.children ?? []).map((child, childIndex) => (
          <div key={childIndex} className="api-flow-child-row">
            <span className="api-flow-method" style={{ color: METHOD_COLOR[child.method ?? 'GET'] }}>{child.method ?? 'GET'}</span>
            <Input value={child.url ?? ''} disabled={readOnly} placeholder="子请求 URL" style={{ flex: 1 }} onChange={(event) => patch({ children: (step.children ?? []).map((c, i) => (i === childIndex ? { ...c, url: event.target.value } : c)) })} />
            <Button disabled={readOnly} icon={<DeleteOutlined />} onClick={() => patch({ children: (step.children ?? []).filter((_, i) => i !== childIndex) })} />
          </div>
        ))}
        <Button size="small" type="text" icon={<PlusOutlined />} disabled={readOnly} onClick={() => patch({ children: [...(step.children ?? []), emptyApiStep()] })}>
          加一个子请求
        </Button>
      </div>
    );
  }
  return (
    <div>
      <Input value={step.name} disabled={readOnly} placeholder="名称" style={{ marginBottom: 8 }} onChange={(event) => patch({ name: event.target.value })} />
      <Space.Compact block>
        <span className="api-flow-field-label" style={{ width: 100, lineHeight: '32px', marginBottom: 0 }}>等待毫秒</span>
        <InputNumber min={0} max={60000} value={Number(step.ms ?? 500)} disabled={readOnly} style={{ width: 200 }} onChange={(value) => patch({ ms: Number(value ?? 0) })} />
      </Space.Compact>
    </div>
  );
}

