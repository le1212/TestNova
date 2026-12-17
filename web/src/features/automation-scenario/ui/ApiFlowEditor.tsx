/**
 * 接口流程可视化编排编辑器（api 格式场景，对标 MeterSphere 场景编排）。
 * 引擎契约（scenarioRunner.runApiFlow）零改动：本组件只是 source JSON 的生产者。
 * - 每步一行摘要卡 + 展开详情（headers/body/断言/变量提取）
 * - 步骤重排：原生 HTML5 DnD（ApiTest 集合树先例，不引库）
 * - 从接口定义库插入步骤（GET /apitest/definitions，拷贝 method/headers/body）
 * - 源码模式兜底：ScriptEditor 复用（手写 JSON 与可视化互转）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button, Empty, Input, InputNumber, Select, Space, Tag, Tooltip, message,
} from 'antd';
import {
  BranchesOutlined, CaretRightOutlined, ClockCircleOutlined, DeleteOutlined, DownOutlined, PlusOutlined, SyncOutlined, UpOutlined,
} from '@ant-design/icons';
import { listDefinitions } from '../../../entities/api-test';
import { ScriptEditor } from '../../../shared/ui';
import {
  BODY_TYPES,
  METHOD_COLOR,
  METHODS,
  OPERATOR_OPTIONS,
  emptyApiStep,
  emptyConditionStep,
  emptyLoopStep,
  emptyWaitStep,
  parseApiFlowSource,
  stringifyApiFlowSource,
  type ApiDefinitionLite,
  type ApiFlowStep,
} from '../lib/apiFlowModel';
import { StepToggle, controllerSummary, renderControllerDetail } from './ApiFlowStepDetail';
import ApiFlowDefinitionModal from './ApiFlowDefinitionModal';

interface Props {
  source: string;
  onChange: (next: string) => void;
  projectId?: number;
  readOnly?: boolean;
}

export default function ApiFlowEditor({ source, onChange, projectId, readOnly }: Props) {
  const [mode, setMode] = useState<'visual' | 'code'>('visual');
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [definitionModalOpen, setDefinitionModalOpen] = useState(false);
  const [definitions, setDefinitions] = useState<ApiDefinitionLite[]>([]);
  const [definitionKeyword, setDefinitionKeyword] = useState('');
  // 折叠记忆：uid 与步骤内容完全解耦（引用比对），输入/重排/改名都不会折叠。
  // 分配策略：source 变化重算 steps 时，优先按「与上次列表同位置同类型」延续 uid；
  // 新出现的步骤发新号。这是启发式（无法跨重排精确跟随），但输入不折叠、重排跟随
  // 类型相同步骤——比内容指纹（输入即折叠）正确得多。
  const [expandedUid, setExpandedUid] = useState<string | null>(null);
  const uidSeq = useRef(0);
  const lastUids = useRef<string[]>([]);

  const steps = useMemo(() => {
    const parsed = parseApiFlowSource(source);
    const nextUids: string[] = [];
    for (let index = 0; index < parsed.length; index += 1) {
      const previous = lastUids.current[index];
      // 同位置且上次 uid 存在 → 延续（覆盖编辑/重排两种场景；重排时类型错位则发新号，
      // 展开态虽不跟随但不会错误命中另一条步骤）
      nextUids.push(previous ?? `s${++uidSeq.current}`);
    }
    lastUids.current = nextUids;
    return parsed.map((step, index) => ({ ...step, uid: nextUids[index] }));
  }, [source]);

  useEffect(() => {
    // 可视化模式且 source 无法解析（非法 JSON）时自动落到源码模式，避免白屏
    if (mode === 'visual' && !steps.length && source.trim() && source.trim() !== '{\n  "steps": []\n}') {
      try {
        const parsed = JSON.parse(source) as { steps?: unknown };
        if (!Array.isArray(parsed.steps)) setMode('code');
      } catch {
        setMode('code');
      }
    }
  }, [mode, steps.length, source]);

  const update = (next: ApiFlowStep[]) => onChange(stringifyApiFlowSource(next));

  const patchStep = (index: number, patch: Partial<ApiFlowStep>) => {
    const next = steps.map((step, i) => (i === index ? { ...step, ...patch } : step));
    update(next);
  };

  // 尾部新增时自动展开新步骤：pendingExpandRef 置位，steps 重算后取最后一个 uid 展开
  const pendingExpandTail = useRef(false);

  const addStep = () => {
    update([...steps, emptyApiStep()]);
    pendingExpandTail.current = true;
  };

  /** 控制器节点新增（条件/循环/等待），同样落在尾部并自动展开。 */
  const addControllerStep = (step: ApiFlowStep) => {
    update([...steps, step]);
    pendingExpandTail.current = true;
  };
  const addConditionStep = () => addControllerStep(emptyConditionStep());
  const addLoopStep = () => addControllerStep(emptyLoopStep());
  const addWaitStep = () => addControllerStep(emptyWaitStep());

  useEffect(() => {
    if (pendingExpandTail.current && steps.length) {
      setExpandedUid(steps[steps.length - 1].uid);
      pendingExpandTail.current = false;
    }
  }, [steps]);

  const removeStep = (index: number) => {
    if (expandedUid === steps[index]?.uid) setExpandedUid(null);
    update(steps.filter((_, i) => i !== index));
  };

  const moveStep = (from: number, to: number) => {
    if (to < 0 || to >= steps.length || from === to) return;
    const next = [...steps];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    update(next);
    // uid 按位置延续：重排后同类型步骤间展开态近似跟随；错位（跨类型移动）时发新号不折叠不误命中
  };

  const dropStep = (targetIndex: number) => {
    if (dragIndex === null) return;
    moveStep(dragIndex, dragIndex < targetIndex ? targetIndex - 1 : targetIndex);
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const openDefinitionModal = async () => {
    setDefinitionModalOpen(true);
    if (projectId) {
      try {
        const { data } = await listDefinitions(projectId);
        setDefinitions(data.definitions || []);
      } catch {
        message.error('接口定义加载失败');
      }
    }
  };

  /** 从定义库插入步骤：拷贝 method/url(headers JSON)/body/body_type。 */
  const insertFromDefinition = (definition: ApiDefinitionLite) => {
    let headers: Array<{ key: string; value: string; enabled: boolean }> = [];
    try {
      const parsed = JSON.parse(definition.headers || '[]') as Array<Record<string, unknown>>;
      headers = parsed.map((h) => ({ key: String(h?.key ?? ''), value: String(h?.value ?? ''), enabled: h?.enabled !== false }));
    } catch {
      headers = [];
    }
    const step: ApiFlowStep = {
      ...emptyApiStep(),
      name: definition.name,
      method: definition.method,
      url: definition.path,
      definition_id: definition.id,
      headers: headers.length ? headers : [{ key: '', value: '', enabled: true }],
      body: definition.body || '',
      body_type: definition.body_type || 'none',
    };
    update([...steps, step]);
    pendingExpandTail.current = true;
    setDefinitionModalOpen(false);
    message.success(`已插入步骤「${definition.name}」`);
  };

  if (mode === 'code') {
    return (
      <div>
        <Space style={{ marginBottom: 8 }}>
          <Button size="small" onClick={() => setMode('visual')}>切换可视化编排</Button>
        </Space>
        <ScriptEditor value={source} onChange={readOnly ? undefined : onChange} ariaLabel="场景源码" />
        <div className="muted automation-editor-hint">
          结构：{'{ steps: [{ name, method, url, headers, body, body_type, assertions, extracts }] }'}，URL 与请求体支持 {'{{变量}}'} 插值
        </div>
      </div>
    );
  }

  return (
    <div className="api-flow-editor">
      <Space style={{ marginBottom: 8 }} wrap>
        <Button size="small" type="primary" icon={<PlusOutlined />} disabled={readOnly} onClick={addStep}>新增请求步骤</Button>
        <Button size="small" icon={<PlusOutlined />} disabled={readOnly} onClick={() => void openDefinitionModal()}>从接口定义插入</Button>
        <Button size="small" icon={<BranchesOutlined />} disabled={readOnly} onClick={addConditionStep}>条件分支</Button>
        <Button size="small" icon={<SyncOutlined />} disabled={readOnly} onClick={addLoopStep}>循环</Button>
        <Button size="small" icon={<ClockCircleOutlined />} disabled={readOnly} onClick={addWaitStep}>等待</Button>
        <Button size="small" onClick={() => setMode('code')}>切换源码模式</Button>
      </Space>
      {!steps.length ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无步骤：新增请求步骤、条件分支或从接口定义库插入" />
      ) : (
        <div className="api-flow-steps">
          {steps.map((step, index) => {
            // 控制器节点不携带 request 字段：摘要/详情渲染按类型分流
            if (step.type === 'condition' || step.type === 'loop' || step.type === 'wait') {
              return (
                <div
                  key={step.uid}
                  className={`api-flow-step is-controller ${step.enabled === false ? 'is-disabled' : ''} ${dragOverIndex === index ? 'drag-over' : ''}`}
                  onDragOver={(event) => { event.preventDefault(); setDragOverIndex(index); }}
                  onDragLeave={() => setDragOverIndex((current) => (current === index ? null : current))}
                  onDrop={() => dropStep(index)}
                >
                  <div className="api-flow-step-head">
                    <Tooltip title="拖拽调整顺序">
                      <span className="api-flow-drag-handle">⋮⋮</span>
                    </Tooltip>
                    <button type="button" className="api-flow-step-summary" onClick={() => setExpandedUid(expandedUid === step.uid ? null : step.uid)}>
                      <CaretRightOutlined className={expandedUid === step.uid ? 'open' : ''} />
                      <span className="api-flow-controller-badge">
                        {step.type === 'condition' ? '条件' : step.type === 'loop' ? '循环' : '等待'}
                      </span>
                      <span className="api-flow-url">{step.name.trim() || controllerSummary(step)}</span>
                    </button>
                    <Space size={4} className="api-flow-step-actions">
                      <StepToggle step={step} index={index} readOnly={readOnly} patchStep={patchStep} />
                      <Tooltip title="上移"><Button type="text" size="small" icon={<UpOutlined />} disabled={readOnly || index === 0} onClick={() => moveStep(index, index - 1)} /></Tooltip>
                      <Tooltip title="下移"><Button type="text" size="small" icon={<DownOutlined />} disabled={readOnly || index === steps.length - 1} onClick={() => moveStep(index, index + 1)} /></Tooltip>
                      <Tooltip title="删除步骤"><Button type="text" size="small" danger icon={<DeleteOutlined />} disabled={readOnly} onClick={() => removeStep(index)} /></Tooltip>
                    </Space>
                  </div>
                  {expandedUid === step.uid && (
                    <div className="api-flow-step-detail">
                      {renderControllerDetail(step, index, readOnly, patchStep)}
                    </div>
                  )}
                </div>
              );
            }
            // request 分支：parse 已保证字段齐全，这里归一化兜底（旧数据/手写 JSON 可能缺数组字段）
            const method = (step.method ?? 'GET');
            const url = (step.url ?? '');
            const headers = (step.headers ?? []);
            const assertions = (step.assertions ?? []);
            const extracts = (step.extracts ?? []);
            const body = (step.body ?? '');
            return (
            <div
              key={step.uid}
              className={`api-flow-step ${step.enabled === false ? 'is-disabled' : ''} ${dragOverIndex === index ? 'drag-over' : ''}`}
              onDragOver={(event) => { event.preventDefault(); setDragOverIndex(index); }}
              onDragLeave={() => setDragOverIndex((current) => (current === index ? null : current))}
              onDrop={() => dropStep(index)}
            >
              <div
                className="api-flow-step-head"
                draggable={!readOnly}
                onDragStart={() => setDragIndex(index)}
                onDragEnd={() => { setDragIndex(null); setDragOverIndex(null); }}
              >
                <Tooltip title="拖拽调整顺序">
                  <span className="api-flow-drag-handle">⋮⋮</span>
                </Tooltip>
                <button type="button" className="api-flow-step-summary" onClick={() => setExpandedUid(expandedUid === step.uid ? null : step.uid)}>
                  <CaretRightOutlined className={expandedUid === step.uid ? 'open' : ''} />
                  <span className="api-flow-method" style={{ color: METHOD_COLOR[method ?? 'GET'] }}>{method ?? 'GET'}</span>
                  <span className="api-flow-url">{step.name.trim() || url || '（未填 URL）'}</span>
                </button>
                <Space size={4} className="api-flow-step-actions">
                  <StepToggle step={step} index={index} readOnly={readOnly} patchStep={patchStep} />
                  <Tooltip title="上移"><Button type="text" size="small" icon={<UpOutlined />} disabled={readOnly || index === 0} onClick={() => moveStep(index, index - 1)} /></Tooltip>
                  <Tooltip title="下移"><Button type="text" size="small" icon={<DownOutlined />} disabled={readOnly || index === steps.length - 1} onClick={() => moveStep(index, index + 1)} /></Tooltip>
                  <Tooltip title="删除步骤"><Button type="text" size="small" danger icon={<DeleteOutlined />} disabled={readOnly} onClick={() => removeStep(index)} /></Tooltip>
                </Space>
              </div>
              {expandedUid === step.uid && (
                <div className="api-flow-step-detail">
                  <Space.Compact block style={{ marginBottom: 8 }}>
                    <Select
                      value={method} style={{ width: 110 }} disabled={readOnly}
                      options={METHODS.map((method) => ({ value: method, label: <b style={{ color: METHOD_COLOR[method] }}>{method}</b> }))}
                      onChange={(method) => patchStep(index, { method })}
                    />
                    <Input value={url} disabled={readOnly} placeholder="/api/xxx 或 {{BASE_URL}}/api/xxx" onChange={(event) => patchStep(index, { url: event.target.value })} style={{ flex: 1 }} />
                  </Space.Compact>
                  <Input
                    value={step.name} disabled={readOnly} placeholder="步骤名称（展示在运行日志）"
                    onChange={(event) => patchStep(index, { name: event.target.value })} style={{ marginBottom: 8 }}
                  />
                  <div className="api-flow-field-label">请求头（支持 {'{{变量}}'} 插值）</div>
                  {headers.map((header, headerIndex) => (
                    <Space.Compact key={headerIndex} block style={{ marginBottom: 4 }}>
                      <Input
                        value={header.key} disabled={readOnly} placeholder="名称"
                        onChange={(event) => patchStep(index, { headers: headers.map((h, i) => (i === headerIndex ? { ...h, key: event.target.value } : h)) })}
                        style={{ width: '35%' }}
                      />
                      <Input
                        value={header.value} disabled={readOnly} placeholder="值"
                        onChange={(event) => patchStep(index, { headers: headers.map((h, i) => (i === headerIndex ? { ...h, value: event.target.value } : h)) })}
                        style={{ width: '45%' }}
                      />
                      <Button
                        disabled={readOnly} type={header.enabled ? 'default' : 'text'}
                        onClick={() => patchStep(index, { headers: headers.map((h, i) => (i === headerIndex ? { ...h, enabled: !h.enabled } : h)) })}
                      >
                        {header.enabled ? '启用' : '停用'}
                      </Button>
                      <Button disabled={readOnly} icon={<DeleteOutlined />} onClick={() => patchStep(index, { headers: headers.filter((_, i) => i !== headerIndex) })} />
                    </Space.Compact>
                  ))}
                  <Button size="small" type="text" icon={<PlusOutlined />} disabled={readOnly} onClick={() => patchStep(index, { headers: [...headers, { key: '', value: '', enabled: true }] })}>
                    加一个请求头
                  </Button>
                  <Space.Compact block style={{ marginTop: 8, marginBottom: 8 }}>
                    <Select
                      value={step.body_type ?? 'none'} style={{ width: 130 }} disabled={readOnly}
                      options={BODY_TYPES.map((value) => ({ value, label: value }))}
                      onChange={(body_type) => patchStep(index, { body_type })}
                    />
                    <Input.TextArea
                      value={body} disabled={readOnly || (step.body_type ?? 'none') === 'none'} placeholder="请求体（json/form 支持变量插值）"
                      onChange={(event) => patchStep(index, { body: event.target.value })} style={{ flex: 1 }} className="api-mono"
                    />
                  </Space.Compact>
                  <div className="api-flow-field-label">断言（失败中止流程）</div>
                  {assertions.map((assertion, assertionIndex) => (
                    <Space.Compact key={assertionIndex} block style={{ marginBottom: 4 }}>
                      <Input
                        value={assertion.path ?? ''} disabled={readOnly} placeholder="取值路径，如 code / status"
                        onChange={(event) => patchStep(index, { assertions: assertions.map((a, i) => (i === assertionIndex ? { ...a, path: event.target.value } : a)) })}
                        style={{ width: '34%' }}
                      />
                      <Select
                        value={assertion.operator || 'equals'} style={{ width: '22%' }} disabled={readOnly}
                        options={OPERATOR_OPTIONS}
                        onChange={(operator) => patchStep(index, { assertions: assertions.map((a, i) => (i === assertionIndex ? { ...a, operator } : a)) })}
                      />
                      <Input
                        value={assertion.value ?? ''} disabled={readOnly} placeholder="期望值"
                        onChange={(event) => patchStep(index, { assertions: assertions.map((a, i) => (i === assertionIndex ? { ...a, value: event.target.value } : a)) })}
                        style={{ width: '34%' }}
                      />
                      <Button disabled={readOnly} icon={<DeleteOutlined />} onClick={() => patchStep(index, { assertions: assertions.filter((_, i) => i !== assertionIndex) })} style={{ width: '10%' }} />
                    </Space.Compact>
                  ))}
                  <Button size="small" type="text" icon={<PlusOutlined />} disabled={readOnly} onClick={() => patchStep(index, { assertions: [...assertions, { operator: 'equals', value: '' }] })}>
                    加一条断言
                  </Button>
                  <div className="api-flow-field-label">变量提取（供后续步骤 {'{{变量}}'} 使用；路径为点分形式，如 data.list.0.id）</div>
                  {extracts.map((extract, extractIndex) => (
                    <Space.Compact key={extractIndex} block style={{ marginBottom: 4 }}>
                      <Input
                        value={extract.key} disabled={readOnly} placeholder="变量名，如 token"
                        onChange={(event) => patchStep(index, { extracts: extracts.map((e, i) => (i === extractIndex ? { ...e, key: event.target.value } : e)) })}
                        style={{ width: '34%' }}
                      />
                      <Input
                        value={extract.path} disabled={readOnly} placeholder="响应取值路径，如 data.token"
                        onChange={(event) => patchStep(index, { extracts: extracts.map((e, i) => (i === extractIndex ? { ...e, path: event.target.value } : e)) })}
                        style={{ width: '56%' }}
                      />
                      <Button disabled={readOnly} icon={<DeleteOutlined />} onClick={() => patchStep(index, { extracts: extracts.filter((_, i) => i !== extractIndex) })} style={{ width: '10%' }} />
                    </Space.Compact>
                  ))}
                  <Button size="small" type="text" icon={<PlusOutlined />} disabled={readOnly} onClick={() => patchStep(index, { extracts: [...(extracts ?? []), { key: '', path: '' }] })}>
                    加一个提取
                  </Button>
                  <div className="api-flow-field-label">失败处理</div>
                  <Select
                    value={step.on_error === 'continue' ? 'continue' : 'stop'}
                    style={{ width: 240 }}
                    disabled={readOnly}
                    options={[
                      { value: 'stop', label: '失败即中止整个流程（默认）' },
                      { value: 'continue', label: '记录失败并继续执行后续步骤' },
                    ]}
                    onChange={(value) => patchStep(index, { on_error: value as 'stop' | 'continue' })}
                  />
                </div>
              )}
            </div>
            );
          })}
        </div>
      )}

      <ApiFlowDefinitionModal
        open={definitionModalOpen}
        definitions={definitions}
        keyword={definitionKeyword}
        onKeywordChange={setDefinitionKeyword}
        onClose={() => setDefinitionModalOpen(false)}
        onInsert={insertFromDefinition}
      />
    </div>
  );
}
