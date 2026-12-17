/** 测试点工作台：保存、删除、归属与评审；生成任务轮询。 */
import { useCallback } from 'react';
import { cancelGenerationTask, consumeGenerationTask, markDuplicateCases, readGenerationTask } from '../../../entities/requirement';
import { defaultIncludedIndexes } from '../../requirement-case-generation';
import { deleteTestPoint as deleteTestPointRequest, readTestPoints, replaceTestPoints, runTestPointReview, updateTestPoint } from '../api/workbench';
import { errorText } from '../../../shared/lib/errorText';
import type { CaseGenerationTaskView, TestPoint } from '../../../entities/requirement';
import { toTestPoint } from './workbenchShared';
import type { useWorkbenchData } from './useWorkbenchData';
import type { useWorkbenchExtraction } from './useWorkbenchExtraction';

export function useWorkbenchSave(
  data: ReturnType<typeof useWorkbenchData>,
  extraction: ReturnType<typeof useWorkbenchExtraction>,
) {
  const {
    tpList,
    setTpList,
    setTpSaving,
    setDirty,
    setReviewInfo,
    setTpReviewing,
    setGenCases,
    setGenSelected,
    setGenCoveragePointIds,
    setGenTestPointCoverage,
    setGenCoverageCases,
    setGenStage,
    setGenLoading,
    genTaskId,
    setGenTaskId,
    setGenTaskResultId,
    setGenProgress,
    setSelected,
    setExpandedRows,
    tpListRef,
    pointsRef,
    genTaskResultIdRef,
    discardGenTaskIdsRef,
    invalidateGenDraft,
    markDirty,
    taskMatchesCurrentScope,
    scopedPointRef,
    docBaselineRef,
    subsetIdsRef,
    showWholeDocRef,
    sliceRowsByScope,
    scopeTypeRef,
    pendingConsumeIdsRef,
    consumeTasks,
    markReviewStale,
    project,
    message,
    docId,
    points,
    genPollTimerRef,
    genPollTokenRef,
    docIdRef,
  } = { ...data, ...extraction };
  const persistTestPoints = useCallback(async (silent = false): Promise<TestPoint[]> => {
    if (!docId) return [];
    const valid = tpList.filter((p) => p.title?.trim());
    // 范围化展示时列表只含范围内的行：基线里范围外的行原样并回，避免文档级 replace 误删；
    // 已在列表中的行以列表为准（含改归属的行），防止同一 id 重复出现；未归类行始终在列表内无需并回
    const scopedId = scopedPointRef.current;
    const subsetNow = scopedId == null ? subsetIdsRef.current : null;
    const hideWholeDoc = subsetNow != null && !showWholeDocRef.current;
    const listedIds = new Set(valid.map((p) => p.id).filter((id: any): id is number => typeof id === 'number'));
    const outOfScope = (row: TestPoint) =>
      row.requirement_point_id != null && !(row.id && listedIds.has(row.id)) && row.requirement_point_id !== scopedId && !(subsetNow && subsetNow.has(row.requirement_point_id));
    const preserved = scopedId != null || hideWholeDoc ? docBaselineRef.current.filter(outOfScope) : [];
    if (!valid.length && !preserved.length) {
      if (!silent) message.warning('测试点列表为空');
      return [];
    }
    setTpSaving(true);
    try {
      await replaceTestPoints({
        project_id: project?.id,
        requirement_id: docId,
        points: [...valid, ...preserved].map((p) => ({
          id: p.id,
          title: p.title,
          category: p.category,
          detail: p.detail,
          priority: p.priority,
          technique: p.technique,
          precondition: p.precondition,
          method: p.method,
          test_data: p.test_data,
          expected: p.expected,
          source_excerpt: p.source_excerpt,
          source_ref: p.source_ref,
          source: p.source,
          requirement_point_id: p.requirement_point_id ?? null,
          prototype_board_id: p.prototype_board_id ?? null,
        })),
      });
      // 提取结果已随本次保存落库：任务此刻才能消费，之前消费会让未保存的合并结果无法恢复
      if (pendingConsumeIdsRef.current.size) {
        consumeTasks([...pendingConsumeIdsRef.current]);
        pendingConsumeIdsRef.current.clear();
      }
      const { data } = await readTestPoints(project?.id, docId);
      const nextAll = data.map(toTestPoint);
      docBaselineRef.current = nextAll;
      const next = sliceRowsByScope(nextAll, scopeTypeRef.current);
      setTpList(next);
      setExpandedRows(new Set());
      setDirty(false);
      setSelected(new Set());
      if (!silent) {
        if (scopedId != null) message.success(`已保存 ${valid.length} 个测试点（当前需求点范围）`);
        else if (hideWholeDoc) message.success(`已保存 ${valid.length} 个测试点（当前提取范围），范围外 ${preserved.length} 行保持不变`);
        else message.success(`已保存 ${data.length} 个测试点`);
      }
      return next;
    } finally {
      setTpSaving(false);
    }
  }, [consumeTasks, docId, sliceRowsByScope, tpList, project?.id, message]);

  const deleteTestPoint = useCallback(async (index: number) => {
    const point = tpListRef.current[index];
    if (!point) return;
    try {
      if (point.id) await deleteTestPointRequest(point.id);
      setTpList((previous) => previous.filter((_, currentIndex) => currentIndex !== index));
      setExpandedRows(new Set());
      setSelected((previous) => new Set([...previous].filter((i) => i !== index).map((i) => (i > index ? i - 1 : i))));
      markDirty();
      markReviewStale();
    } catch (caughtError: unknown) {
      message.error(errorText(caughtError, '删除测试点失败'));
    }
  }, [markDirty, markReviewStale, message]);

  const assignPoint = useCallback((index: number, pointId: number | null) => {
    const row = tpListRef.current[index];
    if (!row) return;
    const target = pointsRef.current.find((p) => p.id === pointId);
    setTpList((previous) => previous.map((p, i) => (i === index ? { ...p, requirement_point_id: pointId, requirement_point_title: target?.title || null } : p)));
    if (row.id) {
      updateTestPoint(row.id, { requirement_point_id: pointId }).catch(() => message.error('归属保存失败'));
      // 归属变了：已生成用例的「关联需求点」按旧归属推导，必须作废重生成
      invalidateGenDraft('需求点归属已调整，之前生成的用例已作废，请重新生成');
      markReviewStale();
    } else {
      markDirty();
    }
  }, [invalidateGenDraft, markDirty, markReviewStale, message]);

  const reviewTestPoints = async () => {
    const valid = tpList.filter((p) => p.title?.trim());
    if (!valid.length) {
      message.warning('请先提取或填写测试点');
      return;
    }
    setTpReviewing(true);
    try {
      const response = await runTestPointReview({
          input: {
            requirement_id: docId,
            points: valid.map((p) => ({
              title: p.title,
              category: p.category,
              detail: p.detail,
              priority: p.priority,
              technique: p.technique,
              precondition: p.precondition,
              method: p.method,
              test_data: p.test_data,
              expected: p.expected,
              source_excerpt: p.source_excerpt,
              source_ref: p.source_ref,
              requirement_point_id: p.requirement_point_id ?? null,
            })),
          },
        });
      setReviewInfo({ review: response.data.data.review, stale: false });
      message.success('AI 评审完成，结论已保存');
    } finally {
      setTpReviewing(false);
    }
  };

  const toggleSelected = useCallback((index: number) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  const stopGenPolling = useCallback(() => {
    genPollTokenRef.current += 1;
    if (genPollTimerRef.current) {
      clearInterval(genPollTimerRef.current);
      genPollTimerRef.current = null;
    }
  }, []);

  const settleGenTask = useCallback(async (task: CaseGenerationTaskView, silent = false) => {
    stopGenPolling();
    setGenTaskId(null);
    setGenLoading(false);
    if (task.project_id !== project?.id) {
      message.warning('该生成任务属于其他项目，已忽略');
      return;
    }
    // 文档已切换：旧文档任务的迟到回包不能落到新文档草稿里
    if (task.requirement_id && task.requirement_id !== docIdRef.current) return;
    // 测试点已变更：该任务的结果已作废，消费掉并丢弃回包
    if (discardGenTaskIdsRef.current.delete(task.id)) {
      if (task.status === 'succeeded' && !task.consumed) {
        consumeGenerationTask(task.id, true).catch(() => {});
      }
      setGenCases([]);
      setGenStage({ phase: 'idle' });
      genTaskResultIdRef.current = null;
      setGenTaskResultId(null);
      return;
    }
    // 同一文档下其他需求点/其他勾选范围的任务：不在当前工作台展示，任务本身留在后台可恢复
    if (!taskMatchesCurrentScope(task)) {
      setGenCases([]);
      setGenSelected(new Set());
      setGenCoveragePointIds([]);
      setGenCoverageCases([]);
      setGenStage({ phase: 'idle' });
      genTaskResultIdRef.current = null;
      setGenTaskResultId(null);
      if (!silent) message.info('生成结果与当前提取范围不一致，已忽略；请回到原范围或通过通知查看');
      return;
    }
    if (task.status === 'succeeded') {
      if (task.consumed) {
        if (!silent) message.info('该生成结果已导入过');
        return;
      }
      setGenTaskResultId(task.id);
      genTaskResultIdRef.current = task.id;
      const cases = await markDuplicateCases(project?.id, task.cases || []);
      if (task.requirement_id && task.requirement_id !== docIdRef.current) return;
      setGenCases(cases);
      setGenSelected(defaultIncludedIndexes(cases));
      setGenCoverageCases(cases);
      setGenCoveragePointIds(task.scope_point_ids?.length ? task.scope_point_ids : [...new Set(cases.map((item: any) => Number(item.requirement_point_id)).filter((id: any) => Number.isInteger(id) && id > 0))]);
      setGenTestPointCoverage(task.test_point_coverage);
      setGenStage({ phase: 'running' });
      if (!silent) {
        const linked = cases.filter((c: any) => c.requirement_point_id).length;
        message.success(`AI 生成 ${cases.length} 条用例（${linked} 条将关联需求点），检查后导入用例库`);
      }
      if (task.failures?.length) {
        // 部分批次失败：原因持久展示在状态区（toast 6 秒会消失，用户回来找不到失败原因）
        message.warning(`${task.failures.length} 批生成失败已跳过：${task.failures[0]}`, 6);
        setGenStage({ phase: 'failed', reason: `${task.failures.length} 批生成失败已跳过，其余批次已导入：${task.failures[0]}` });
      }
    } else if (task.status === 'failed') {
      setGenStage({ phase: 'idle' });
      setGenTestPointCoverage(undefined);
      // 失败原因进持久状态区而非仅 toast：任务失败后用户在抽屉里随时能看到原因
      setGenStage({ phase: 'failed', reason: task.error || '未知原因' });
      message.error(`用例生成失败：${task.error || '未知原因'}`, 6);
    } else if (task.status === 'canceled') {
      setGenStage({ phase: 'idle' });
      setGenTestPointCoverage(undefined);
      message.info('已取消用例生成任务');
    }
  }, [message, project?.id, stopGenPolling, taskMatchesCurrentScope]);

  const startGenPolling = useCallback((taskId: number) => {
    stopGenPolling();
    const token = genPollTokenRef.current;
    genPollTimerRef.current = setInterval(async () => {
      try {
        const { data } = await readGenerationTask(taskId, true);
        if (genPollTokenRef.current !== token) return;
        setGenProgress(data.progress);
        if (data.status !== 'running') void settleGenTask(data);
      } catch {
        // 单次轮询失败忽略，下一轮再取
      }
    }, 2500);
  }, [settleGenTask, stopGenPolling]);

  const cancelGenTask = async () => {
    if (!genTaskId) return;
    const taskId = genTaskId;
    try {
      await cancelGenerationTask(taskId);
    } catch {
      // 任务可能恰好在取消前完成：回读真实终态并正常展示，不能吞掉已完成结果
      try {
        const { data } = await readGenerationTask(taskId);
        if (data.status !== 'running') {
          await settleGenTask(data);
          return;
        }
      } catch {
        // 回读失败按原逻辑提示
      }
      message.error('取消失败，任务可能已结束');
      return;
    }
    stopGenPolling();
    setGenTaskId(null);
    setGenLoading(false);
    setGenProgress(null);
    setGenStage({ phase: 'idle' });
    message.info('已取消用例生成任务');
  };


  return {
    persistTestPoints, deleteTestPoint, assignPoint, reviewTestPoints, toggleSelected, stopGenPolling, settleGenTask, startGenPolling, cancelGenTask,
  };
}
