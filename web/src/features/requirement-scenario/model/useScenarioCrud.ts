/** 业务场景工作台：场景增删改与 AI 提取/草案采纳。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Form } from 'antd';
import { cancelScenarioExtraction, consumeScenarioExtraction, createScenario, createScenariosBatch, deleteScenario as deleteScenarioRequest, readLatestScenarioExtraction, readScenarioExtraction, startScenarioExtraction, updateScenario } from '../api/scenario';
import { errorText } from '../../../shared/lib/errorText';
import type { RequirementPoint, RequirementScenario, RequirementScenarioItem, ScenarioDraft, ScenarioExtractionTask, ScenarioKind } from '../../../entities/requirement';

interface ScenarioFormValues { name: string; kind: ScenarioKind; description?: string; }

export function useScenarioCrud(input: {
  open: boolean;
  docId: number | null;
  points: RequirementPoint[];
  projectId?: number;
  message: any;
  reload: (_selectId?: number | null) => Promise<void>;
  selected: RequirementScenario | null;
}) {
  const { open, docId, points, projectId, message, reload, selected } = input;
  const [extractTask, setExtractTask] = useState<ScenarioExtractionTask | null>(null);
  const [extractStarting, setExtractStarting] = useState(false);
  const [extractCancelling, setExtractCancelling] = useState(false);
  const [drafts, setDrafts] = useState<ScenarioDraft[]>([]);
  const [adopting, setAdopting] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editingScenario, setEditingScenario] = useState<RequirementScenario | null>(null);
  const [form] = Form.useForm<ScenarioFormValues>();
  const [pendingPointIds, setPendingPointIds] = useState<number[]>([]);
  const [freeStep, setFreeStep] = useState('');

  const pointOptions = useMemo(() => points.map((p) => ({ value: p.id, label: p.title })), [points]);

  // 切换文档/关闭工作台时清空上一份文档的提取任务与草稿，避免把 A 的草稿采纳进 B。
  useEffect(() => {
    setDrafts([]);
    setPendingPointIds([]);
    setFreeStep('');
    setExtractTask(null);
    setExtractCancelling(false);
  }, [open, docId]);

  /* ---------- 场景增删改 ---------- */
  const openCreate = () => {
    setEditingScenario(null);
    form.resetFields();
    form.setFieldsValue({ kind: 'main' } as ScenarioFormValues);
    setFormOpen(true);
  };

  const openEdit = (scenario: RequirementScenario) => {
    setEditingScenario(scenario);
    form.setFieldsValue({ name: scenario.name, kind: scenario.kind, description: scenario.description });
    setFormOpen(true);
  };

  const submitScenario = async (values: ScenarioFormValues) => {
    if (!docId) return;
    const body = { name: values.name.trim(), kind: values.kind, description: values.description || '' };
    try {
      if (editingScenario) {
        await updateScenario(editingScenario.id, {
          ...body,
          items: editingScenario.items.map((item) => ({ requirement_point_id: item.requirement_point_id, label: item.label })),
        });
        message.success('场景已更新');
        await reload(editingScenario.id);
      } else {
        const { data } = await createScenario(docId, { ...body, items: [] });
        message.success('场景已创建，接下来串联需求点');
        await reload(data.id);
      }
      setFormOpen(false);
    } catch (caughtError) {
      message.error(errorText(caughtError, '保存场景失败'));
    }
  };

  const deleteScenario = async (scenario: RequirementScenario) => {
    await deleteScenarioRequest(scenario.id);
    message.success('已删除场景');
    await reload(null);
  };

  /** 步骤整表替换：顺序即数组顺序，前端每次操作都回写完整 items */
  const persistItems = async (scenario: RequirementScenario, items: RequirementScenarioItem[]) => {
    try {
      await updateScenario(scenario.id, {
        name: scenario.name,
        kind: scenario.kind,
        description: scenario.description,
        items: items.map((item) => ({ requirement_point_id: item.requirement_point_id, label: item.label })),
      });
      await reload(scenario.id);
    } catch (caughtError) {
      message.error(errorText(caughtError, '保存场景步骤失败'));
    }
  };

  const appendPoints = (ids: number[]) => {
    if (!selected || !ids.length) return;
    const titleById = new Map(points.map((p) => [p.id, p.title]));
    const items: RequirementScenarioItem[] = [...selected.items];
    for (const id of ids) items.push({ requirement_point_id: id, label: titleById.get(id) || '' });
    void persistItems(selected, items);
  };

  const appendFreeStep = () => {
    if (!selected || !freeStep.trim()) return;
    void persistItems(selected, [...selected.items, { requirement_point_id: null, label: freeStep.trim() }]);
    setFreeStep('');
  };

  const removeItem = (index: number) => {
    if (!selected) return;
    void persistItems(selected, selected.items.filter((_item, i) => i !== index));
  };

  const moveItem = (index: number, delta: number) => {
    if (!selected) return;
    const next = [...selected.items];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    void persistItems(selected, next);
  };

  /* ---------- AI 提取与采纳 ---------- */
  /** 提取结果消费：失败时保留任务并提示，避免下一次打开把已展示过的结果又恢复出来 */
  const consumeExtractTask = useCallback(async (taskId: number): Promise<boolean> => {
    try {
      await consumeScenarioExtraction(taskId);
      return true;
    } catch (caughtError) {
      message.warning(errorText(caughtError, '提取结果标记已处理失败，下次打开可能再次显示这批结果'));
      return false;
    }
  }, []);

  // 结果消费前要确认弹窗仍打开：关闭瞬间消费掉任务会让下次打开既拿不到结果也恢复不回来
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  /** 提取完成：草稿进入复核区，并标记任务已消费；弹窗已关闭时保留任务，交给下次打开的 latest 恢复 */
  const applyExtractResult = useCallback(async (task: ScenarioExtractionTask) => {
    setDrafts(task.scenarios);
    const failureNote = task.failures.length ? `（${task.failures.length} 段未覆盖，可重新提取补齐）` : '';
    message.success(`AI 提取 ${task.scenarios.length} 个业务场景${failureNote}，确认步骤归属后采纳`);
    if (!openRef.current) return;
    await consumeExtractTask(task.task_id);
  }, [consumeExtractTask]);

  const startExtract = async () => {
    if (!docId || extractStarting || extractTask?.status === 'running') return;
    setExtractStarting(true);
    try {
      const response = await startScenarioExtraction(projectId, docId);
      setExtractTask({
        task_id: response.data.data.task_id,
        requirement_id: docId,
        status: 'running',
        progress: { done: 0, total: 0, scenarios: 0, failed: 0 },
        scenarios: [],
        failures: [],
        error: null,
        consumed: false,
        created_at: '',
        finished_at: null,
      });
    } catch (caughtError) {
      message.error(errorText(caughtError, 'AI 提取业务场景失败'));
    } finally {
      setExtractStarting(false);
    }
  };

  const cancelExtract = async () => {
    if (!extractTask || extractTask.status !== 'running' || extractCancelling) return;
    setExtractCancelling(true);
    try {
      await cancelScenarioExtraction(extractTask.task_id);
      setExtractTask((prev) => (prev ? { ...prev, status: 'canceled' } : prev));
      message.info('已取消 AI 提取');
    } catch (caughtError) {
      message.error(errorText(caughtError, '取消提取失败'));
    } finally {
      setExtractCancelling(false);
    }
  };

  // 打开工作台时恢复未消费的提取任务：运行中继续轮询进度，已完成直接载入草稿；同一任务只提示一次
  const restoredExtractTaskRef = useRef<number | null>(null);
  useEffect(() => {
    if (!open || !docId) return;
    let cancelled = false;
    readLatestScenarioExtraction(docId)
      .then(async ({ data }) => {
        if (cancelled || !data.data.task) return;
        const task = data.data.task;
        setExtractTask(task);
        if (task.status !== 'succeeded' || !task.scenarios.length) return;
        if (restoredExtractTaskRef.current === task.task_id) return;
        restoredExtractTaskRef.current = task.task_id;
        setDrafts(task.scenarios);
        await consumeExtractTask(task.task_id);
        if (!cancelled) message.info(`已恢复上次提取的 ${task.scenarios.length} 个业务场景`);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, docId, consumeExtractTask, message]);

  // 提取任务轮询：长文档耗时数分钟，脱离 HTTP 请求生命周期，关闭弹窗后任务仍在后台继续
  useEffect(() => {
    const taskId = extractTask?.task_id;
    if (!open || !taskId || extractTask?.status !== 'running') return;
    let stopped = false;
    let ticking = false;
    const tick = async () => {
      if (ticking) return;
      ticking = true;
      try {
        const { data } = await readScenarioExtraction(taskId);
        if (stopped) return;
        const task = data.data;
        setExtractTask(task);
        if (task.status === 'succeeded') {
          await applyExtractResult(task);
        } else if (task.status === 'canceled') {
          message.info('AI 提取已取消');
        } else if (task.status === 'failed') {
          message.error(task.error || 'AI 提取业务场景失败');
        }
      } catch {
        // 轮询失败保留上一状态，下一轮继续
      } finally {
        ticking = false;
      }
    };
    const timer = setInterval(tick, 2000);
    void tick();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [open, extractTask?.task_id, extractTask?.status, applyExtractResult, message]);

  const setDraftStep = (draftIndex: number, stepIndex: number, patch: { requirement_point_id?: number | null; label?: string }) => {
    setDrafts((prev) => prev.map((draft, i) => (i === draftIndex
      ? { ...draft, steps: draft.steps.map((step, j) => (j === stepIndex ? { ...step, ...patch } : step)) }
      : draft)));
  };

  const updateDraft = (draftIndex: number, patch: Partial<ScenarioDraft>) => {
    setDrafts((prev) => prev.map((draft, i) => (i === draftIndex ? { ...draft, ...patch } : draft)));
  };

  const adoptDrafts = async () => {
    if (!docId) return;
    const payload = drafts
      .map((draft) => ({
        name: draft.name.trim(),
        kind: draft.kind,
        description: draft.description,
        items: draft.steps
          .map((step) => ({ requirement_point_id: step.requirement_point_id, label: step.label.trim() }))
          .filter((item) => item.requirement_point_id || item.label),
      }))
      .filter((draft) => draft.name && draft.items.length);
    if (!payload.length) {
      message.warning('没有可采纳的场景');
      return;
    }
    setAdopting(true);
    try {
      await createScenariosBatch(docId, payload);
      message.success(`已采纳 ${payload.length} 个业务场景`);
      setDrafts([]);
      await reload();
    } catch (caughtError) {
      message.error(errorText(caughtError, '采纳场景失败'));
    } finally {
      setAdopting(false);
    }
  };


  return {
    form, formOpen, setFormOpen, editingScenario, pendingPointIds, setPendingPointIds, freeStep, setFreeStep,
    pointOptions, drafts, setDrafts, adopting, extractTask, extractStarting, extractCancelling,
    openCreate, openEdit, submitScenario, deleteScenario, persistItems, appendPoints, appendFreeStep,
    removeItem, moveItem, startExtract, cancelExtract, setDraftStep, updateDraft, adoptDrafts,
  };
}
