/** 业务场景工作台：单场景/批量 E2E 生成、复核、预检与导入。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { cancelScenarioE2eBatch, consumeScenarioBatch, importScenarioCases, readLatestScenarioBatch, readScenarioBatch, runScenarioCaseGeneration, startScenarioE2eBatch } from '../api/scenario';
import { errorText } from '../../../shared/lib/errorText';
import { markDuplicateCases } from '../../../entities/requirement';
import { endpointAssignNote, moduleAssignNote } from '../../../entities/requirement';
import type { CasePrecheck, GeneratedCase, RequirementScenario, ScenarioE2eBatchFailure, ScenarioE2eBatchTask } from '../../../entities/requirement';

export function useScenarioCaseFlow(input: {
  open: boolean;
  docId: number | null;
  projectId?: number;
  message: any;
  reload: (_selectId?: number | null) => Promise<void>;
  selectedId: number | null;
  e2eUncovered: RequirementScenario[];
  e2eMainUncovered: RequirementScenario[];
  onCasesImported: () => void;
  docEndpointId?: number | null;
  docEndpointName?: string | null;
}) {
  const { open, docId, projectId, message, reload, selectedId, e2eUncovered, e2eMainUncovered, onCasesImported, docEndpointId, docEndpointName } = input;

  /** 批量结果消费：失败时保留任务并提示，避免下一次打开把已丢弃的批次又恢复出来。 */
  const consumeBatchTask = useCallback(async (taskId: number): Promise<boolean> => {
    try {
      await consumeScenarioBatch(taskId);
      return true;
    } catch (caughtError) {
      message.warning(errorText(caughtError, '批量任务标记已处理失败，下次打开可能再次显示这批结果'));
      return false;
    }
  }, [message]);
  const [genCases, setGenCases] = useState<GeneratedCase[]>([]);
  const [genMode, setGenMode] = useState<'e2e' | 'point'>('e2e');
  const [previewCase, setPreviewCase] = useState<GeneratedCase | null>(null);
  const [genLoading, setGenLoading] = useState(false);
  const genPanelRef = useRef<HTMLDivElement | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchScope, setBatchScope] = useState<'main' | 'all'>('main');
  const [batchStarting, setBatchStarting] = useState(false);
  const [batchCancelling, setBatchCancelling] = useState(false);
  const [batchTask, setBatchTask] = useState<ScenarioE2eBatchTask | null>(null);
  const [batchFailures, setBatchFailures] = useState<ScenarioE2eBatchFailure[]>([]);
  const [batchMode, setBatchMode] = useState(false);
  const [genImporting, setGenImporting] = useState(false);
  const [precheck, setPrecheck] = useState<CasePrecheck | null>(null);
  // 切换文档/关闭工作台时清空批量与单场景生成结果，避免 A 的结果被导入 B。
  useEffect(() => {
    setGenCases([]);
    setBatchOpen(false);
    setBatchTask(null);
    setBatchFailures([]);
    setBatchMode(false);
  }, [open, docId]);
  // 切换场景只清空单场景生成结果；批量结果属于整个文档，不能因切换左侧场景而丢失
  const batchModeRef = useRef(batchMode);
  useEffect(() => {
    batchModeRef.current = batchMode;
  }, [batchMode]);
  useEffect(() => {
    if (!batchModeRef.current) setGenCases([]);
  }, [selectedId]);
  // 生成结果在步骤链下方，长出 10+ 步时会被挤出视口；生成后滚到复核区，避免用户以为没有结果
  useEffect(() => {
    if (!genCases.length) return;
    genPanelRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [genCases]);

  // 打开工作台时恢复未消费的批量任务：运行中继续显示进度，已完成则直接载入候选用例
  useEffect(() => {
    if (!open || !docId) return;
    let cancelled = false;
    readLatestScenarioBatch(docId)
      .then(async ({ data }) => {
        if (cancelled || !data.task) return;
        setBatchTask(data.task);
        if (data.task.status === 'running') {
          setBatchOpen(true);
          return;
        }
        if (data.task.status === 'succeeded' && data.task.cases.length) {
          const marked = await markDuplicateCases(projectId, data.task.cases);
          if (cancelled) return;
          setBatchMode(true);
          setGenMode('e2e');
          setGenCases(marked);
          setBatchFailures(data.task.failures);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, docId, projectId]);

  useEffect(() => {
    const taskId = batchTask?.task_id;
    if (!taskId || batchTask?.status !== 'running') return;
    let stopped = false;
    let ticking = false;
    const tick = async () => {
      if (ticking) return;
      ticking = true;
      try {
        const { data } = await readScenarioBatch(taskId);
        if (stopped) return;
        if (data.task.status === 'succeeded') {
          const marked = await markDuplicateCases(projectId, data.task.cases);
          if (stopped) return;
          setBatchTask(data.task);
          setBatchMode(true);
          setGenMode('e2e');
          setGenCases(marked);
          setBatchFailures(data.task.failures);
          setBatchOpen(false);
          message.success(`已生成 ${data.task.cases.length} 条 E2E 用例，请核对后导入`);
          return;
        }
        setBatchTask(data.task);
        if (data.task.status === 'canceled') {
          setBatchOpen(false);
          message.info('已取消批量生成');
        } else if (data.task.status === 'failed') {
          setBatchFailures(data.task.failures);
          setBatchOpen(false);
          message.error(data.task.error || '批量生成失败');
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
  }, [batchTask?.task_id, batchTask?.status, projectId, message]);

  /* ---------- 场景生成用例 ---------- */
  const generateCases = async (scenario: RequirementScenario, force = false, mode: 'e2e' | 'point' = 'e2e') => {
    if (genCases.length) {
      message.info('请先处理当前生成结果（导入或跳过）再重新生成');
      genPanelRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    if (batchTask?.status === 'running') {
      message.info('批量生成正在进行，请等待完成或先取消');
      setBatchOpen(true);
      return;
    }
    if (batchTask) {
      // 已完成的旧批次先消费再开新一轮：消费失败就中止，避免旧结果下次打开又被恢复
      if (batchTask.status === 'succeeded' && !(await consumeBatchTask(batchTask.task_id))) return;
      setBatchTask(null);
    }
    setGenMode(mode);
    setBatchMode(false);
    setBatchFailures([]);
    setGenLoading(true);
    try {
      const response = await runScenarioCaseGeneration(projectId, scenario.id, mode, force);
      const data = response.data.data;
      // 服务端预检命中：E2E 模式看该场景是否已有整链用例，点级模式看关联需求点是否已有点级用例
      if (data.precheck) {
        setPrecheck(data.precheck);
        return;
      }
      setGenCases(await markDuplicateCases(projectId, data.cases || []));
      message.success(mode === 'e2e'
        ? '已生成 1 条 E2E 用例，确认后导入用例库'
        : `已生成 ${data.cases?.length ?? 0} 条点级用例，确认后导入用例库`);
    } catch (caughtError) {
      message.error(errorText(caughtError, mode === 'e2e' ? '生成 E2E 用例失败' : '按步骤生成点级用例失败'));
    } finally {
      setGenLoading(false);
    }
  };

  const removeGenCase = (index: number) => {
    const next = genCases.filter((_, i) => i !== index);
    setGenCases(next);
    // 全部跳过等于放弃本次批次结果：及时消费任务，避免下次打开又恢复出已丢弃的候选
    if (!next.length && batchTask?.status === 'succeeded') {
      void consumeBatchTask(batchTask.task_id).then((consumed) => {
        if (!consumed) return;
        setBatchTask(null);
        setBatchMode(false);
        setBatchFailures([]);
      });
    }
  };

  /* ---------- 批量生成场景 E2E 用例 ---------- */
  const openBatch = async () => {
    if (batchTask?.status === 'running') {
      setBatchOpen(true);
      return;
    }
    if (genCases.length) {
      message.info('请先处理当前生成结果（导入或跳过）再发起新的批量生成');
      genPanelRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    if (batchTask?.status === 'succeeded' && !(await consumeBatchTask(batchTask.task_id))) return;
    setBatchTask(null);
    setBatchOpen(true);
  };

  const startBatch = async (scenarioIds?: number[]) => {
    if (!docId) return;
    setBatchStarting(true);
    try {
      const clientRequestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      const body: Record<string, unknown> = { client_request_id: clientRequestId };
      if (scenarioIds?.length) body.scenario_ids = scenarioIds;
      else body.scope = batchScope;
      const { data } = await startScenarioE2eBatch(docId, body);
      setBatchMode(true);
      setBatchFailures([]);
      setGenCases([]);
      setBatchTask({
        task_id: data.task_id,
        requirement_id: docId,
        status: 'running',
        progress: { done: 0, total: data.total, cases: 0, failed: 0 },
        cases: [],
        failures: [],
        error: null,
        consumed: false,
        created_at: new Date().toISOString(),
        finished_at: null,
      });
      setBatchOpen(true);
      message.success(`已创建批量任务，共 ${data.total} 个场景，后台生成中`);
    } catch (caughtError) {
      message.error(errorText(caughtError, '创建批量生成任务失败'));
    } finally {
      setBatchStarting(false);
    }
  };

  const cancelBatch = async () => {
    if (!batchTask || batchCancelling) return;
    setBatchCancelling(true);
    try {
      await cancelScenarioE2eBatch(batchTask.task_id);
      setBatchTask((prev) => (prev ? { ...prev, status: 'canceled' } : prev));
      setBatchOpen(false);
      message.info('已取消批量生成');
    } catch (caughtError) {
      // 409 = 任务已结束（完成/已取消）：按幂等处理，不再弹失败文案
      if ((caughtError as { response?: { status?: number } })?.response?.status === 409) {
        setBatchOpen(false);
        message.info('任务已结束，无需取消');
        return;
      }
      message.error(errorText(caughtError, '取消批量生成失败'));
    } finally {
      setBatchCancelling(false);
    }
  };

  const retryFailedBatch = () => {
    const ids = [...new Set(batchFailures.map((failure) => failure.scenario_id))];
    if (!ids.length) return;
    setBatchFailures([]);
    void startBatch(ids);
  };

  const useExistingCases = () => {
    const total = precheck?.total_cases ?? 0;
    const mode = precheck?.mode || 'point';
    setPrecheck(null);
    message.success(mode === 'e2e'
      ? `该场景已有 ${total} 条 E2E 用例，场景 E2E 覆盖已生效，本次未重复生成`
      : `点级需求点已有 ${total} 条专项用例，点级覆盖已生效，本次未重复生成`);
    onCasesImported();
    void reload(selectedId);
  };

  const importGenCases = async () => {
    if (!genCases.length) return;
    setGenImporting(true);
    try {
      // 文档已标端时继承给导入用例；服务端按「显式 → 同点沿用 → AI 提名 → 端名对齐」归属模块，涉及端参数端优先、空则 AI 提名
      const { data } = await importScenarioCases({
        project_id: projectId,
        cases: genCases,
        endpoint_ids: docEndpointId ? [docEndpointId] : [],
      });
      const linked = genCases.filter((item) => item.requirement_point_id).length;
      const e2eScenarios = new Set(genCases.map((item) => item.scenario_id).filter(Boolean)).size;
      const endpointNote = docEndpointId && docEndpointName ? `，并归属端「${docEndpointName}」` : '';
      message.success(genMode === 'e2e'
        ? batchMode
          ? `已导入 ${data.inserted} 条 E2E 用例，覆盖 ${e2eScenarios} 个场景，E2E 覆盖已生效${endpointNote}${moduleAssignNote(data.modules)}${endpointAssignNote(data.endpoints)}`
          : `已导入 1 条 E2E 用例，场景 E2E 覆盖已生效${endpointNote}${moduleAssignNote(data.modules)}${endpointAssignNote(data.endpoints)}`
        : `已导入 ${data.inserted} 条用例，其中 ${linked} 条已关联需求点${endpointNote}${moduleAssignNote(data.modules)}${endpointAssignNote(data.endpoints)}`);
      if (batchTask?.status === 'succeeded') {
        await consumeBatchTask(batchTask.task_id);
      }
      setGenCases([]);
      setBatchTask(null);
      setBatchMode(false);
      setBatchFailures([]);
      onCasesImported();
      await reload(selectedId);
    } catch (caughtError) {
      message.error(errorText(caughtError, '导入用例失败'));
    } finally {
      setGenImporting(false);
    }
  };


  return {
    genCases, setGenCases, genMode, previewCase, setPreviewCase, genLoading, genPanelRef,
    precheck, setPrecheck, genImporting, batchOpen, setBatchOpen, batchScope, setBatchScope,
    batchStarting, batchCancelling, batchTask, batchFailures, batchMode,
    generateCases, removeGenCase, openBatch, startBatch, cancelBatch, retryFailedBatch, useExistingCases, importGenCases,
  };
}
