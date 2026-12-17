/** 测试点工作台：AI 提取任务与轮询。 */
import { useCallback, useRef } from 'react';
import { cancelExtractionTask as cancelExtractionTaskRequest, readExtractionTask, startPointExtraction, startProtoExtraction } from '../../../entities/requirement';
import { errorText } from '../../../shared/lib/errorText';
import type { GeneratedCase } from '../../../entities/requirement';
import { buildProtoGroups, testPointKey, type ProtoTaskPoint } from './workbenchShared';
import type { useWorkbenchData } from './useWorkbenchData';

export function useWorkbenchExtraction(data: ReturnType<typeof useWorkbenchData>) {
  const {
    setTpList,
    setTpExtracting,
    setProtoExtracting,
    protoLinks,
    genCases,
    genTaskId,
    genTaskResultId,
    setSelected,
    setExpandedRows,
    genTaskResultIdRef,
    genTaskIdRef,
    markDirty,
    scopePointRef,
    scopePointIds,
    pendingConsumeIdsRef,
    consumeTasks,
    markReviewStale,
    project,
    message,
    docId,
    points,
    tpTaskId,
    setTpTaskId,
    setTpProgress,
    setExtractionFailures,
    protoTaskId,
    setProtoTaskId,
    tpProgress,
    extractionFailures,
    docRawContent,
  } = data;
  /* ---------- 后台提取任务：提交即返回，轮询状态；可关闭抽屉，完成/失败有站内通知 ---------- */
  /** 后台提取进度：仅运行中展示，终态清空避免残留旧数字 */
  /** 最近一次提取未完整覆盖的需求点：常驻告警，避免只弹一次 toast 后遗漏无人追踪 */
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** 轮询中的任务种类：points 走需求点归属合并，proto_points 走画板溯源合并（结果行结构不同） */
  const pollKindRef = useRef<'points' | 'proto'>('points');

  const stopTaskPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  /** 用例生成任务轮询：与提取任务分开，避免两类任务同时存在时互相清掉定时器 */
  const genPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const genPollTokenRef = useRef(0);
  const genCasesRef = useRef<GeneratedCase[]>([]);
  genCasesRef.current = genCases;
  genTaskResultIdRef.current = genTaskResultId;
  genTaskIdRef.current = genTaskId;
  const docIdRef = useRef(docId);
  docIdRef.current = docId;

  interface TaskPoint {
    point: string;
    category?: string;
    detail?: string;
    priority?: string;
    technique?: string;
    precondition?: string;
    method?: string;
    test_data?: string;
    expected?: string;
    source_excerpt?: string;
    source_ref?: string;
    quality_status?: 'complete' | 'incomplete' | 'unknown';
    requirement_point_id?: number | null;
    requirement_point_title?: string | null;
  }

  interface ExtractionTaskView {
    id: number;
    status: 'running' | 'succeeded' | 'failed' | 'canceled';
    kind?: string;
    error: string | null;
    failures: string[];
    points: TaskPoint[] | null;
    /** 任务创建时圈定的需求点 id；用于判断未消费结果是否属于当前打开的范围 */
    scope_point_ids: number[];
    /** 后台提取进度（已完成/总数），运行中用于按钮文案 */
    progress?: { done: number; total: number } | null;
    consumed: boolean;
  }

  const mergeTaskPoints = useCallback(
    (points: TaskPoint[], failures: string[], taskScopeIds: number[]) => {
      const forcedPoint = scopePointRef.current;
      // 与已有测试点合并：AI 结果在前（带归属），已有行按规则保留在后（函数式更新避免闭包过期）。
      // 任务圈定范围内的旧 AI 行让位给本轮新结果（重提取刷新语义）；范围外的行（含其他需求点已落库的
      // AI 行）必须原样保留，否则文档级保存时会被 replace 静默删掉。范围以任务自带 scope_point_ids
      // 为准而不是当前下拉框，避免提取期间切换范围后误判。
      // 指定需求点范围内提取的结果无条件归属该点，模型漏填归属时也不会散落到「未归类」
      const refreshScope = new Set(forcedPoint ? [forcedPoint.id] : taskScopeIds);
      const incomingKeys = new Set(
        points.map((p) => testPointKey(p.point, forcedPoint ? forcedPoint.id : (p.requirement_point_id ?? null)))
      );
      setTpList((current) => [
        ...points.map((p) => ({
          title: p.point,
          category: p.category || '',
          detail: p.detail || '',
          priority: p.priority,
          technique: p.technique,
          precondition: p.precondition,
          method: p.method,
          test_data: p.test_data,
          expected: p.expected,
          source_excerpt: p.source_excerpt,
          source_ref: p.source_ref,
          quality_status: p.quality_status,
          source: 'ai' as const,
          requirement_point_id: forcedPoint ? forcedPoint.id : (p.requirement_point_id ?? null),
          requirement_point_title: forcedPoint ? forcedPoint.title : (p.requirement_point_title ?? null),
        })),
        ...current.filter((p) => {
          if (p.source === 'user') return true;
          if (p.requirement_point_id != null && refreshScope.has(p.requirement_point_id)) return false;
          return !incomingKeys.has(testPointKey(p.title, p.requirement_point_id));
        }),
      ]);
      markDirty();
      markReviewStale();
      setSelected(new Set());
      setExpandedRows(new Set());
      if (forcedPoint) {
        message.success(`AI 提取 ${points.length} 个测试点，已归属到「${forcedPoint.title}」，请检查后保存`);
      } else {
        const linked = points.filter((p) => p.requirement_point_id).length;
        message.success(`AI 提取 ${points.length} 个测试点，其中 ${linked} 个已归属需求点，请检查后保存`);
      }
      // 部分需求点未完整覆盖不能静默：常驻告警 + 一次性提示，避免用户误以为提取结果是完备的
      setExtractionFailures(failures);
      if (failures.length) message.warning(`有 ${failures.length} 个需求点未完整覆盖（已保留可用结果），建议重新提取补齐：${failures[0]}`, 8);
    },
    [markDirty, message]
  );

  /** 原型提取结果合并：结果行一律未归类（requirement_point_id=null），由人工核对时归位；带画板溯源标 */
  const mergeProtoPoints = useCallback(
    (incoming: ProtoTaskPoint[], failures: string[]) => {
      const incomingKeys = new Set(incoming.map((p) => testPointKey(p.point, null)));
      setTpList((current) => [
        ...incoming.map((p) => ({
          title: p.point,
          category: p.category || '',
          detail: p.detail || '',
          source: 'ai' as const,
          requirement_point_id: null,
          requirement_point_title: null,
          prototype_board_id: p.board_id ?? null,
        })),
        ...current.filter((p) => !incomingKeys.has(testPointKey(p.title, p.requirement_point_id))),
      ]);
      markDirty();
      markReviewStale();
      setSelected(new Set());
      const traced = incoming.filter((p) => p.board_id).length;
      message.success(`原型提取 ${incoming.length} 个测试点（${traced} 条带画板溯源；均已归入「未归类」，请核对归属后保存）`);
      if (failures.length) message.warning(`另有 ${failures.length} 条提示（含原文-画板差异与失败分组）：${failures[0]}`, 8);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [message]
  );

  const settleTask = useCallback(
    (task: ExtractionTaskView) => {
      stopTaskPolling();
      if (pollKindRef.current === 'proto') {
        setProtoTaskId(null);
        setProtoExtracting(false);
        if (task.status === 'succeeded' && Array.isArray(task.points)) {
          mergeProtoPoints(task.points as unknown as ProtoTaskPoint[], task.failures || []);
          pendingConsumeIdsRef.current.add(task.id);
        } else if (task.status === 'failed') {
          message.error(`原型提取任务失败：${task.error || '未知原因'}`, 6);
          consumeTasks([task.id]);
        } else if (task.status === 'canceled') {
          message.info('已取消原型提取任务');
        }
        return;
      }
      setTpTaskId(null);
      setTpExtracting(false);
      setTpProgress(null);
      if (task.status === 'succeeded' && Array.isArray(task.points)) {
        mergeTaskPoints(task.points, task.failures || [], task.scope_point_ids || []);
        // 结果已合并但尚未落库：保存成功或显式丢弃时才消费，中途关闭抽屉结果不丢
        pendingConsumeIdsRef.current.add(task.id);
      } else if (task.status === 'failed') {
        message.error(`后台提取任务失败：${task.error || '未知原因'}`, 6);
        consumeTasks([task.id]);
      } else if (task.status === 'canceled') {
        message.info('已取消后台提取任务');
      }
    },
    [consumeTasks, mergeTaskPoints, mergeProtoPoints, message, stopTaskPolling]
  );

  const startTaskPolling = useCallback(
    (taskId: number, kind: 'points' | 'proto' = 'points') => {
      stopTaskPolling();
      pollKindRef.current = kind;
      pollTimerRef.current = setInterval(async () => {
        try {
          const { data } = await readExtractionTask(taskId);
          if (data.status !== 'running') settleTask(data);
          else if (kind === 'points') setTpProgress(data.progress ?? null);
        } catch {
          // 单次轮询失败忽略，下一轮再取
        }
      }, 4000);
    },
    [settleTask, stopTaskPolling]
  );

  const extractTestPoints = async () => {
    if (!docId) return;
    if (!scopePointIds.length) {
      message.warning('当前作用域没有需要提取的需求点');
      return;
    }
    setTpExtracting(true);
    setExtractionFailures([]);
    try {
      const { data } = await startPointExtraction({
        project_id: project?.id,
        requirement_id: docId,
        // 提取范围以界面显示为准：即使选「全部需求点」也显式下发 id，
        // 不能退化成服务端「只提无测试点的点」的增量语义（否则用户以为整批重提，实际大半被跳过）
        point_ids: scopePointIds,
      });
      message.info(`已创建后台提取任务 #${data.task_id}（${data.scope_point_count} 个需求点），可关闭抽屉继续其他工作，完成后会通知你`);
      setTpTaskId(data.task_id);
      setTpProgress({ done: 0, total: data.scope_point_count });
      startTaskPolling(data.task_id);
    } catch (caughtError: unknown) {
      setTpExtracting(false);
      setTpProgress(null);
      message.error(errorText(caughtError, '创建后台提取任务失败，请稍后重试'));
    }
  };

  const cancelExtractionTask = async () => {
    if (!tpTaskId) return;
    try {
      await cancelExtractionTaskRequest(tpTaskId);
    } catch (caughtError: unknown) {
      // 任务可能恰好已结束（非 running 不可取消）：回读状态并收敛，避免操作栏卡死
      try {
        const { data } = await readExtractionTask(tpTaskId);
        if (data.status !== 'running') {
          settleTask(data);
          return;
        }
      } catch {
        // 回读失败按原逻辑提示
      }
      message.error(errorText(caughtError, '取消失败，任务可能已结束'));
      return;
    }
    stopTaskPolling();
    setTpTaskId(null);
    setTpExtracting(false);
    message.info('已取消后台提取任务');
  };

  /** 从原型提取：绑定画板图 + 章节原文联合提取，结果未归类待人工归位；结果行带画板溯源 */
  const protoExtract = async () => {
    if (!docId) return;
    const groups = buildProtoGroups(docRawContent || '', protoLinks);
    if (!groups.length) {
      message.warning('没有可提取的画板绑定：请先在需求文档的「原型」面板中把画板绑定到章节');
      return;
    }
    setProtoExtracting(true);
    try {
      const { data } = await startProtoExtraction({ requirement_id: docId, groups });
      message.info(`已创建原型提取任务 #${data.task_id}（${data.group_count} 个绑定组），完成后会通知你`);
      setProtoTaskId(data.task_id);
      startTaskPolling(data.task_id, 'proto');
    } catch (caughtError: unknown) {
      setProtoExtracting(false);
      message.error(errorText(caughtError, '创建原型提取任务失败，请稍后重试'));
    }
  };

  const cancelProtoExtractionTask = async () => {
    if (!protoTaskId) return;
    try {
      await cancelExtractionTaskRequest(protoTaskId);
      stopTaskPolling();
      setProtoTaskId(null);
      setProtoExtracting(false);
      message.info('已取消原型提取任务');
    } catch {
      message.error('取消失败，任务可能已结束');
    }
  };

  /** 落库并回读服务端结果；返回是否真的写成功。 */

  return {
    tpTaskId, setTpTaskId, tpProgress, setTpProgress, extractionFailures, setExtractionFailures, protoTaskId, setProtoTaskId, pollTimerRef, pollKindRef, stopTaskPolling, genPollTimerRef, genPollTokenRef, genCasesRef, docIdRef, mergeTaskPoints, mergeProtoPoints, settleTask, startTaskPolling, extractTestPoints, cancelExtractionTask, protoExtract, cancelProtoExtractionTask,
  };
}
