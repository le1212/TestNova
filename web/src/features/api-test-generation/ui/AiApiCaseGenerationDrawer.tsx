/**
 * 接口定义 AI 生成用例抽屉（对标 MeterSphere 接口定义「AI 生成用例」）。
 * 走能力 job 端点：create（预检二段式）→ 2.5s 轮询 → 勾选 → consume 导入（落 definition_hash 进待同步链）。
 * 轮询/幂等/取消骨架复刻 BatchCaseGenerationDrawer。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, App as AntApp, Button, Drawer, Empty, Input, InputNumber, Select, Space, Spin, Tag } from 'antd';
import { ThunderboltOutlined } from '@ant-design/icons';
import { cancelApiCaseGenerationJob, consumeApiCaseGenerationJob, createApiCaseGenerationJob, readApiCaseGenerationJob, readCaseGenerationTemplates } from '../../../entities/api-test';
import { clientRequestId } from '../../../entities/requirement';
import { errorText } from '../../../shared/lib/errorText';

interface ApiCasePreview {
  index: number;
  title: string;
  priority: string;
  steps: number;
  expected: string;
}

interface JobData {
  task_id?: number;
  status?: string;
  error?: string | null;
  consumed?: boolean;
  precheck?: { existing_count: number; existing_titles: string[]; message: string };
  progress?: { done?: number; total?: number; cases?: number };
  cases?: ApiCasePreview[];
  definition_id?: number | null;
  imported?: number;
  message?: string;
}


export default function AiApiCaseGenerationDrawer({ open, projectId, definitionId, definitionName, onClose, onImported }: {
  open: boolean;
  projectId: number | null;
  definitionId: number | null;
  definitionName: string;
  onClose: () => void;
  /** 导入成功后回调：父组件重拉 cases 刷新 sync_state */
  onImported: () => void;
}) {
  const { message } = AntApp.useApp();
  const [count, setCount] = useState<number | null>(5);
  const [context, setContext] = useState('');
  // 模板选择（与其他生成入口口径一致）：null = 走系统激活默认
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string }>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [taskId, setTaskId] = useState<number | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [precheck, setPrecheck] = useState<JobData['precheck'] | null>(null);
  const [cases, setCases] = useState<ApiCasePreview[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [importing, setImporting] = useState(false);
  const pollRef = useRef<number | null>(null);
  const pollTokenRef = useRef(0);
  const [forceRef, setForceRef] = useState(false);

  const stopPolling = useCallback(() => {
    pollTokenRef.current += 1;
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  // 任务轮询：2.5s（对齐批量生成抽屉节奏），终态停表
  useEffect(() => {
    if (taskId === null || status !== 'running') {
      stopPolling();
      return;
    }
    const token = ++pollTokenRef.current;
    pollRef.current = window.setInterval(() => {
      readApiCaseGenerationJob(taskId)
        .then((response) => {
          if (token !== pollTokenRef.current) return;
          const data = response.data as JobData;
          setStatus(data.status || null);
          setError(data.error || null);
          if (data.status !== 'running') {
            stopPolling();
            if (data.status === 'succeeded') {
              setCases(data.cases || []);
              setSelected(new Set((data.cases || []).map((item) => item.index)));
            }
          }
        })
        .catch(() => undefined);
    }, 2500);
    return stopPolling;
  }, [taskId, status, stopPolling]);

  // 抽屉关闭时停轮询
  useEffect(() => {
    if (!open) stopPolling();
  }, [open, stopPolling]);

  // 模板清单：打开时加载一次，失败静默（生成走系统默认）
  useEffect(() => {
    if (!open) return;
    readCaseGenerationTemplates().then((r) => setTemplates((r.data.templates || []).map((t: any) => ({ id: t.id, name: t.name })))).catch(() => undefined);
  }, [open]);

  const reset = () => {
    setTaskId(null);
    setStatus(null);
    setError(null);
    setPrecheck(null);
    setCases([]);
    setSelected(new Set());
    setForceRef(false);
  };

  const submit = async (force: boolean) => {
    if (!projectId || !definitionId) return;
    setSubmitting(true);
    setPrecheck(null);
    try {
      const { data } = await createApiCaseGenerationJob({
        project_id: projectId,
        definition_id: definitionId,
        count: count || undefined,
        context: context.trim() || undefined,
        template_id: templateId ?? undefined,
        force,
        client_request_id: clientRequestId(),
      });
      const payload = data as JobData;
      if (payload.precheck) {
        setPrecheck(payload.precheck);
        setForceRef(true);
        return;
      }
      setTaskId(payload.task_id ?? null);
      setStatus(payload.status || 'running');
      message.success('接口用例生成任务已启动');
    } catch (error: any) {
      message.error(errorText(error, '任务启动失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const consume = async () => {
    if (taskId === null) return;
    setImporting(true);
    try {
      const { data } = await consumeApiCaseGenerationJob(taskId, {
        case_ids: [...selected],
      });
      message.success((data as JobData).message || '导入完成');
      onImported();
      reset();
    } catch (error: any) {
      message.error(errorText(error, '导入失败'));
    } finally {
      setImporting(false);
    }
  };

  const cancelTask = async () => {
    if (taskId === null) return;
    try {
      await cancelApiCaseGenerationJob(taskId);
      message.success('已发送取消信号');
    } catch (error: any) {
      message.error(errorText(error, '取消失败'));
    }
  };

  const running = status === 'running';

  return (
    <Drawer
      title={`AI 生成接口用例${definitionName ? `：${definitionName}` : ''}`}
      width={640}
      open={open}
      onClose={() => { stopPolling(); onClose(); }}
      destroyOnClose
    >
      {!taskId && !precheck && (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Space.Compact block>
            <span className="muted" style={{ width: 100, lineHeight: '32px' }}>目标条数</span>
            <InputNumber min={1} max={20} value={count} onChange={(value) => setCount(typeof value === 'number' ? value : null)} placeholder="5" style={{ flex: 1 }} />
          </Space.Compact>
          <Input.TextArea
            rows={3}
            placeholder="业务场景上下文：如调用方、依赖数据、鉴权要求"
            value={context}
            onChange={(event) => setContext(event.target.value)}
          />
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="muted" style={{ width: 100, fontSize: 13 }}>生成模板</span>
            <Select
              allowClear
              style={{ flex: 1 }}
              value={templateId}
              placeholder="系统默认"
              options={templates.map((t) => ({ value: t.id, label: t.name }))}
              onChange={(value) => setTemplateId(value ?? null)}
            />
          </label>
          <Button type="primary" icon={<ThunderboltOutlined />} loading={submitting} onClick={() => void submit(false)}>
            开始生成
          </Button>
          <div className="muted" style={{ fontSize: 12 }}>
            基于接口契约与响应契约生成参数化用例（正常/异常/边界），导入后自动挂到本定义并进入待同步链。
          </div>
        </Space>
      )}

      {precheck && (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type="warning"
            showIcon
            message={precheck.message}
            description={<div>{precheck.existing_titles.slice(0, 5).map((title) => <Tag key={title}>{title}</Tag>)}{precheck.existing_count > 5 && <Tag>+{precheck.existing_count - 5}</Tag>}</div>}
          />
          <Space>
            <Button onClick={() => setPrecheck(null)}>返回调整</Button>
            <Button type="primary" loading={submitting} onClick={() => void submit(forceRef)}>继续生成（追加）</Button>
          </Space>
        </Space>
      )}

      {running && (
        <div style={{ display: 'grid', placeItems: 'center', padding: '48px 0' }}>
          <Space direction="vertical" size={12} align="center">
            <Spin />
            <span>正在基于接口契约生成用例…</span>
            <Button size="small" onClick={() => void cancelTask()}>取消任务</Button>
          </Space>
        </div>
      )}

      {status && status !== 'running' && status !== 'succeeded' && (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Alert type="error" showIcon message="生成失败" description={error || '请重试或补充接口契约信息。'} />
          <Space>
            <Button onClick={reset}>返回调整参数</Button>
            <Button type="primary" loading={submitting} onClick={() => void submit(forceRef)}>重试生成</Button>
          </Space>
        </Space>
      )}

      {status === 'succeeded' && (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Alert type="success" showIcon message={`已生成 ${cases.length} 条，勾选后导入（同名自动加序号，导入后进入待同步链）。`} />
          {!cases.length ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="生成结果为空" />
          ) : (
            <div style={{ maxHeight: 420, overflow: 'auto' }}>
              {cases.map((item) => (
                <label key={item.index} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '6px 0' }}>
                  <input
                    type="checkbox"
                    checked={selected.has(item.index)}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.target.checked) next.add(item.index); else next.delete(item.index);
                      setSelected(next);
                    }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div><strong>{item.title}</strong> <Tag>{item.priority}</Tag></div>
                    <div className="muted" style={{ fontSize: 12, wordBreak: 'break-all' }}>{item.expected}</div>
                  </div>
                </label>
              ))}
            </div>
          )}
          <Space>
            <Button onClick={reset}>再生成一批</Button>
            <Button type="primary" loading={importing} disabled={!selected.size} onClick={() => void consume()}>
              导入选中（{selected.size}）
            </Button>
          </Space>
        </Space>
      )}
    </Drawer>
  );
}
