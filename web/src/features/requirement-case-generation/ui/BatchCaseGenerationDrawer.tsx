/**
 * 需求管理批量生成用例：勾选多个需求点后一次发起后台任务，按文档分组生成，
 * 结果统一进入复核（逐条勾选/编辑/补生成），确认后才导入用例库。
 * 与测试点工作台共用生成任务与复核组件，区别只在「范围来自需求点勾选」而非单文档测试点列表。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App as AntApp, Button, Drawer, InputNumber, Progress, Select, Space, Spin } from 'antd';
import { RobotOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { ModuleNode } from '../../../shared/api/client';
import { cancelGenerationTask, consumeGenerationTask, importGeneratedCases, readCaseGenerationTemplates, readGenerationTask, readLatestGenerationTask, readProjectModules, retryUncoveredGeneration, startRequirementCaseGeneration, clientRequestId, generationErrorText, markDuplicateCases } from '../../../entities/requirement';
import GeneratedCaseReview, { defaultIncludedIndexes } from './GeneratedCaseReview';
import BatchGenerationControls from './BatchGenerationControls';
import BatchGenerationStatus from './BatchGenerationStatus';
import BatchGenerationContent from './BatchGenerationContent';
import type { BatchCaseGenerationDrawerProps, SettledOutcome } from '../model/types';
import { CasePrecheckModal } from './CasePrecheckModal';
import type { CaseGenerationTaskView, CasePrecheck, GeneratedCase } from '../../../entities/requirement';

export default function BatchCaseGenerationDrawer({
  open,
  projectId,
  pointIds,
  pointTitleById,
  taskId,
  onTaskHandled,
  onClose,
  onImported,
}: BatchCaseGenerationDrawerProps) {
  const { message, modal } = AntApp.useApp();
  const [style, setStyle] = useState<'详细' | '简短'>('详细');
  // 项目模块树：复核界面覆写模块归属的数据源
  const [modules, setModules] = useState<ModuleNode[]>([]);
  // 用例生成模板：null = 走系统激活默认
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string }>>([]);
  const [count, setCount] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [runningTaskId, setRunningTaskId] = useState<number | null>(null);
  /** 当前草稿对应的已完成任务 id：任务跑完后 runningTaskId 会清空，导入/补生成仍要带这个 id */
  const [resultTaskId, setResultTaskId] = useState<number | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0, cases: 0 });
  const [cases, setCases] = useState<GeneratedCase[]>([]);
  /** 覆盖率统计快照：删除/编辑导入草稿不改变「本次生成了哪些点」 */
  const [generatedCases, setGeneratedCases] = useState<GeneratedCase[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [scopePointIds, setScopePointIds] = useState<number[]>([]);
  const [requirementCount, setRequirementCount] = useState(0);
  /** 任务自带的点标题：跨文档批量时当前页只有当前文档的点，用它补齐其他文档的标题 */
  const [taskPointTitles, setTaskPointTitles] = useState<Map<number, string>>(new Map());
  /** 测试点级覆盖：需求点覆盖会把“1/20 个测试点有用例”算成已覆盖，这里单独暴露真实缺口 */
  const [testPointCoverage, setTestPointCoverage] = useState<CaseGenerationTaskView['test_point_coverage']>(undefined);
  const [precheck, setPrecheck] = useState<CasePrecheck | null>(null);
  const [importing, setImporting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [failures, setFailures] = useState<string[]>([]);
  const [fallbackPointCount, setFallbackPointCount] = useState(0);
  const [settled, setSettled] = useState<SettledOutcome | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollTokenRef = useRef(0);
  const casesRef = useRef<GeneratedCase[]>([]);
  casesRef.current = cases;

  const selectedPointIds = useMemo(
    () => [...new Set(pointIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))],
    [pointIds]
  );
  /** 任务回调里读当前勾选范围：异步回包时闭包里的 pointIds 可能已过期 */
  const selectedPointIdsRef = useRef<number[]>([]);
  selectedPointIdsRef.current = selectedPointIds;

  const stopPolling = useCallback(() => {
    pollTokenRef.current += 1;
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const reset = useCallback(() => {
    stopPolling();
    setRunningTaskId(null);
    setResultTaskId(null);
    setProgress({ done: 0, total: 0, cases: 0 });
    setCases([]);
    setGeneratedCases([]);
    setSelected(new Set());
    setScopePointIds([]);
    setRequirementCount(0);
    setTaskPointTitles(new Map());
    setTestPointCoverage(undefined);
    setPrecheck(null);
    setFailures([]);
    setFallbackPointCount(0);
    setSettled(null);
    setStarting(false);
    setImporting(false);
    setRetrying(false);
  }, [stopPolling]);

  const settleTask = useCallback(async (task: CaseGenerationTaskView) => {
    stopPolling();
    setRunningTaskId(null);
    setProgress(task.progress);
    if (task.status === 'succeeded') {
      if (task.consumed) {
        message.info('该生成结果已导入过');
        setCases([]);
        setSelected(new Set());
        return;
      }
      const nextCases = await markDuplicateCases(projectId ?? undefined, task.cases || []);
      setCases(nextCases);
      setGeneratedCases(nextCases);
      setSelected(defaultIncludedIndexes(nextCases));
      setScopePointIds(task.scope_point_ids?.length ? task.scope_point_ids : selectedPointIdsRef.current);
      setRequirementCount(task.requirement_ids?.length || 0);
      if (task.point_coverage?.length) {
        setTaskPointTitles(new Map(task.point_coverage.map((item) => [item.point_id, item.title])));
      }
      setTestPointCoverage(task.test_point_coverage);
      setFailures(task.failures || []);
      setResultTaskId(task.id);
      setSettled(null);
    } else if (task.status === 'failed') {
      message.error(`用例生成失败：${task.error || '未知原因'}`, 6);
    } else if (task.status === 'canceled') {
      message.info('已取消用例生成任务');
    }
  }, [message, projectId, stopPolling]);

  const startPolling = useCallback((id: number) => {
    stopPolling();
    const token = pollTokenRef.current;
    pollTimerRef.current = setInterval(async () => {
      try {
        const { data } = await readGenerationTask(id, true);
        if (pollTokenRef.current !== token) return;
        setProgress(data.progress);
        if (data.status !== 'running') void settleTask(data);
      } catch {
        // 单次轮询失败忽略，下一轮再取
      }
    }, 2500);
  }, [settleTask, stopPolling]);

  /** 接管一个仍在运行的任务：进度、范围、文档数与轮询一起恢复。 */
  const resumeRunningTask = useCallback((task: CaseGenerationTaskView, fallbackPointIds: number[]) => {
    setRunningTaskId(task.id);
    setProgress(task.progress);
    setScopePointIds(task.scope_point_ids?.length ? task.scope_point_ids : fallbackPointIds);
    setRequirementCount(task.requirement_ids?.length || 0);
    startPolling(task.id);
  }, [startPolling]);

  const start = useCallback(async (force = false) => {
    if (!projectId || !selectedPointIds.length) return;
    setStarting(true);
    setSettled(null);
    setRequirementCount(0);
    setTaskPointTitles(new Map());
    setFallbackPointCount(0);
    try {
      const { data } = await startRequirementCaseGeneration({
        project_id: projectId,
        point_ids: selectedPointIds,
        count: count ? Number(count) : undefined,
        style,
        template_id: templateId ? Number(templateId) : undefined,
        force,
        client_request_id: clientRequestId(),
      });
      if (data.precheck) {
        setPrecheck(data.precheck);
        return;
      }
      if (!data.task_id) throw new Error('任务创建失败');
      setFallbackPointCount(Number(data.fallback_point_count) || 0);
      setRequirementCount(Number(data.requirement_count) || 0);
      setCases([]);
      setGeneratedCases([]);
      setSelected(new Set());
      setResultTaskId(null);
      setScopePointIds(selectedPointIds);
      setProgress({ done: 0, total: 0, cases: 0 });
      setRunningTaskId(data.task_id);
      startPolling(data.task_id);
    } catch (error: unknown) {
      message.error(generationErrorText(error, '创建批量生成任务失败，请稍后重试'));
    } finally {
      setStarting(false);
    }
  }, [count, message, projectId, selectedPointIds, startPolling, style]);

  const cancel = async () => {
    if (!runningTaskId) return;
    const id = runningTaskId;
    try {
      await cancelGenerationTask(id);
      stopPolling();
      setRunningTaskId(null);
      message.info('已取消用例生成任务');
    } catch {
      try {
        const { data } = await readGenerationTask(id);
        if (data.status !== 'running') {
          await settleTask(data);
          return;
        }
      } catch {
        // 回读失败按原逻辑提示
      }
      message.error('取消失败，任务可能已结束');
    }
  };

  const importSelected = async () => {
    const target = casesRef.current.filter((_, index) => selected.has(index));
    if (!target.length) {
      message.warning('请先勾选要导入的用例');
      return;
    }
    if (!projectId) return;
    const taskIdForImport = resultTaskId;
    setImporting(true);
    try {
      const { data } = await importGeneratedCases({
        project_id: projectId,
        cases: target,
        generation_task_id: taskIdForImport,
      });
      if (taskIdForImport) {
        try {
          await consumeGenerationTask(taskIdForImport);
        } catch {
          message.warning('任务状态标记失败，重新打开时可能再次显示本批结果');
        }
      }
      const linked = Number(data.generation_linked) || target.filter((item) => item.requirement_point_id).length;
      setSettled({ inserted: Number(data.inserted) || 0, linked });
      setCases([]);
      setGeneratedCases([]);
      setSelected(new Set());
      setResultTaskId(null);
      onImported();
    } catch (error: unknown) {
      message.error(generationErrorText(error, '导入用例失败'));
    } finally {
      setImporting(false);
    }
  };

  const retryUncovered = (uncoveredIds: number[], testPointIndexes?: number[]) => {
    const targetCount = testPointIndexes?.length || uncoveredIds.length;
    if (!resultTaskId || !targetCount) return;
    const retrySourceTaskId = resultTaskId;
    modal.confirm({
      title: testPointIndexes?.length ? `补生成 ${targetCount} 个未覆盖测试点` : `补生成 ${targetCount} 个未覆盖需求点`,
      content: '当前未导入的生成草稿会被替换；如需保留已选结果，请先导入再补生成。',
      okText: '补生成',
      cancelText: '取消',
      onOk: async () => {
        setRetrying(true);
        try {
          const { data } = await retryUncoveredGeneration(retrySourceTaskId, {
            client_request_id: clientRequestId(),
            ...(testPointIndexes?.length ? { test_point_indexes: testPointIndexes } : {}),
          });
          if (!data.task_id) throw new Error('补生成任务创建失败');
          setCases([]);
          setGeneratedCases([]);
          setSelected(new Set());
          setSettled(null);
          setTestPointCoverage(undefined);
          setScopePointIds(uncoveredIds);
          setProgress({ done: 0, total: 0, cases: 0 });
          setResultTaskId(data.task_id);
          setRunningTaskId(data.task_id);
          startPolling(data.task_id);
        } catch (error: unknown) {
          message.error(generationErrorText(error, '补生成失败'));
        } finally {
          setRetrying(false);
        }
      },
    });
  };

  // 通知深链：按任务 id 恢复进度/结果
  // 模块树加载（覆写入口数据源）：失败静默
  useEffect(() => {
    if (!projectId) return;
    readProjectModules(projectId).then((r) => setModules(r.data || [])).catch(() => undefined);
  }, [projectId]);

  useEffect(() => {
    // 模板清单：失败静默（生成走系统默认）
    readCaseGenerationTemplates().then((r) => setTemplates((r.data.templates || []).map((t: any) => ({ id: t.id, name: t.name })))).catch(() => undefined);
    if (!open || !taskId || !projectId) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await readGenerationTask(taskId);
        if (cancelled) return;
        if (data.status === 'running') {
          resumeRunningTask(data, []);
        } else {
          await settleTask(data);
        }
      } catch (error: unknown) {
        if (!cancelled) message.error(generationErrorText(error, '载入生成任务失败'));
      } finally {
        if (!cancelled) onTaskHandled?.();
      }
    })();
;

  return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, taskId, projectId]);

  // 打开时恢复本入口最近一次未消费任务（仅当范围与当前勾选一致，避免把别的勾选结果展示过来）
  useEffect(() => {
    if (!open || taskId || !projectId || !selectedPointIds.length) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await readLatestGenerationTask(projectId);
        if (cancelled || !data.task) return;
        const currentPointIds = selectedPointIdsRef.current;
        const taskPointIds = new Set(data.task.scope_point_ids || []);
        const sameScope = taskPointIds.size > 0
          && taskPointIds.size === currentPointIds.length
          && currentPointIds.every((id) => taskPointIds.has(id));
        if (!sameScope) return;
        if (data.task.status === 'running') {
          resumeRunningTask(data.task, currentPointIds);
        } else if (data.task.status === 'succeeded' && !data.task.consumed) {
          await settleTask(data.task);
          message.info(`已恢复上次生成的 ${data.task.cases?.length || 0} 条用例`);
        }
      } catch {
        // 恢复失败不阻塞新生成
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId, taskId]);

  // 关闭：停止轮询但任务继续跑；重新打开按 latest 恢复
  useEffect(() => {
    if (open) return;
    stopPolling();
    setRunningTaskId(null);
    setStarting(false);
  }, [open, stopPolling]);

  // 范围变化：旧任务结果不再对应当前勾选，清空本地草稿（任务保留在后台）
  useEffect(() => {
    reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPointIds.join(',')]);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const reviewPointTitles = useMemo(
    () => new Map([...pointTitleById, ...taskPointTitles]),
    [pointTitleById, taskPointTitles]
  );
  const testPointUncovered = useMemo(
    () => (testPointCoverage || []).filter((item) => item.cases === 0),
    [testPointCoverage]
  );

  const contentModel = {
  scopePointIds, selectedPointIds, requirementCount, cases, runningTaskId, settled, style,
  onStyleChange: setStyle, templateId, onTemplateChange: setTemplateId, templates, count,
  onCountChange: setCount, starting, onStart: start, progress, onCancel: cancel,
  fallbackPointCount, failures, testPointCoverage, testPointUncovered, resultTaskId,
  retrying, onRetryUncovered: retryUncovered, generatedCases, reviewPointTitles, selected,
  onSelectedChange: setSelected, onCasesChange: setCases, importing,
  onImport: () => void importSelected(), modules, precheck, onPrecheckChange: setPrecheck,
  onSettledChange: setSettled, onImported,
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={960}
      title="批量生成用例"
      className="requirements-batch-gen-drawer"
      destroyOnClose={false}
    >
      <BatchGenerationContent {...contentModel} />
    </Drawer>
  );
}
