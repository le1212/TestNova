/** 测试点工作台：发起用例生成（单点/批量/重试）。 */
import { useEffect } from 'react';
import { readGenerationTask, readLatestGenerationTask, retryUncoveredGeneration, startPointCaseGeneration } from '../../../entities/requirement';
import { errorText } from '../../../shared/lib/errorText';
import { clientRequestId, generationErrorText } from '../../../entities/requirement';
import type { TestPoint } from '../../../entities/requirement';
import { pickRowsByIdentity } from './workbenchShared';
import type { useWorkbenchData } from './useWorkbenchData';
import type { useWorkbenchExtraction } from './useWorkbenchExtraction';
import type { useWorkbenchSave } from './useWorkbenchSave';

export function useWorkbenchGenerate(
  data: ReturnType<typeof useWorkbenchData>,
  extraction: ReturnType<typeof useWorkbenchExtraction>,
  save: ReturnType<typeof useWorkbenchSave>,
) {
  const {
    tpList,
    dirty,
    setGenCases,
    setGenSelected,
    setGenCoveragePointIds,
    setGenTestPointCoverage,
    setGenCoverageCases,
    setGenRetrying,
    setGenStage,
    setGenLoading,
    setGenTaskId,
    genTaskResultId,
    setGenTaskResultId,
    setGenProgress,
    precheck,
    setPrecheck,
    selected,
    genTaskResultIdRef,
    invalidateGenDraft,
    uncoveredIds,
    taskMatchesCurrentScope,
    project,
    message,
    modal,
    open,
    docId,
    points,
    caseTaskId,
    onCaseTaskHandled,
    onCasesImported,
    genCasesRef,
    docIdRef,
    persistTestPoints,
    stopGenPolling,
    settleGenTask,
    startGenPolling,
  } = { ...data, ...extraction, ...save };
  const generateCases = async (force = false, overrideRows?: TestPoint[]) => {
    if (!docId) return;
    // 生成前先把未保存的编辑落库：一是避免后续保存冲掉生成结果，二是拿到测试点 id 用于追溯链。
    // 保存失败必须中止：否则会用旧 id/旧内容生成，导入后追溯链挂错。
    let persisted: TestPoint[] | null = null;
    if (dirty) {
      try {
        persisted = await persistTestPoints(true);
      } catch {
        message.error('测试点保存失败，已取消生成；请重试保存后再生成');
        return;
      }
    }
    // 新生成替换当前草稿：旧结果同时作废，避免生成过程中仍能把上一次的用例导入
    invalidateGenDraft('');
    const sourceList = persisted && persisted.length ? persisted : tpList;
    const selectedRows = [...selected].map((index) => tpList[index]).filter(Boolean);
    // 覆盖对账按需求点整组传入时不再看表格勾选，其余场景保持「勾选优先、否则全部」的原语义
    const target = overrideRows
      ? pickRowsByIdentity(sourceList, overrideRows)
      : selected.size
        ? pickRowsByIdentity(sourceList, selectedRows)
        : sourceList;
    const valid = target.filter((p: any) => p.title?.trim());
    if (!valid.length) {
      message.warning('请先提取或填写测试点');
      return;
    }
    setGenCoveragePointIds([...new Set(valid.map((p: any) => Number(p.requirement_point_id)).filter((id: any) => Number.isInteger(id) && id > 0))]);
    setGenTestPointCoverage(undefined);
    setGenLoading(true);
    setGenStage({ phase: 'running' });
    try {
      const { data } = await startPointCaseGeneration({
          project_id: project?.id,
          points: valid.map((p: any) => ({
            point: p.title,
            category: p.category || '功能',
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
            test_point_id: p.id ?? null,
          })),
          force,
          origin: 'point_workbench',
          requirement_id: docId,
          client_request_id: clientRequestId(),
        });
      // 服务端预检命中：目标需求点已有关联用例，弹窗让用户在「使用已有 / 仍要生成」间拍板
      if (data.precheck) {
        setPrecheck(data.precheck);
        setGenLoading(false);
        return;
      }
      if (!data.task_id) throw new Error('任务创建失败');
      setGenTaskId(data.task_id);
      setGenProgress({ done: 0, total: 0, cases: 0 });
      startGenPolling(data.task_id);
    } catch (caughtError: unknown) {
      setGenLoading(false);
      setGenStage({ phase: 'idle' });
      message.error(generationErrorText(caughtError, '创建用例生成任务失败，请稍后重试'));
    }
  };

  /** 覆盖对账的第三级缺口：按需求点整组生成用例，不要求用户先回表格勾选。 */
  const generateCasesForPoint = (pointId: number, pointTitle: string) => {
    const rows = tpList.filter((row) => Number(row.requirement_point_id) === pointId && row.title?.trim());
    if (!rows.length) {
      message.warning(`需求点「${pointTitle}」当前没有可生成用例的测试点，请先提取或补充测试点`);
      return;
    }
    void generateCases(false, rows);
  };

  // 关闭抽屉时停止轮询但任务继续跑；重新打开时按 latest 恢复进度
  useEffect(() => {
    if (open) return;
    stopGenPolling();
    setGenLoading(false);
    setGenTaskId(null);
    setGenProgress(null);
    // 关闭即丢弃本地草稿（服务端任务未消费，重新打开同一范围仍可恢复），避免下次打开闪现旧用例
    setGenCases([]);
    setGenSelected(new Set());
    setGenCoveragePointIds([]);
    setGenCoverageCases([]);
    setGenRetrying(false);
    setGenStage({ phase: 'idle' });
    setPrecheck(null);
    genTaskResultIdRef.current = null;
    setGenTaskResultId(null);
  }, [open, stopGenPolling]);

  // 切换文档：旧文档的任务继续在后台跑，但本地生成态必须清空，避免在新文档上误取消/误展示
  useEffect(() => {
    stopGenPolling();
    setGenTaskId(null);
    genTaskResultIdRef.current = null;
    setGenTaskResultId(null);
    setGenProgress(null);
    setGenLoading(false);
    setGenCases([]);
    setGenSelected(new Set());
    setGenCoveragePointIds([]);
    setGenCoverageCases([]);
    setGenRetrying(false);
    setGenStage({ phase: 'idle' });
    setPrecheck(null);
  }, [docId, stopGenPolling]);

  useEffect(() => () => stopGenPolling(), [stopGenPolling]);

  // 通知深链：按任务 id 恢复运行进度或已完成结果
  useEffect(() => {
    if (!open || !caseTaskId) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await readGenerationTask(caseTaskId);
        if (cancelled) return;
        if (data.requirement_id && data.requirement_id !== docIdRef.current) {
          message.warning('该生成任务不属于当前需求文档');
          return;
        }
        if (!taskMatchesCurrentScope(data)) {
          message.warning('该生成任务属于其他需求点，请在对应需求点的工作台查看');
          return;
        }
        if (data.status === 'succeeded' && data.consumed) {
          message.info('该生成结果已导入过');
          return;
        }
        if (data.status === 'running') {
          setGenTaskId(data.id);
          setGenProgress(data.progress);
          setGenLoading(true);
          setGenStage({ phase: 'running' });
          startGenPolling(data.id);
        } else {
          await settleGenTask(data, true);
        }
      } catch (caughtError: unknown) {
        if (!cancelled) message.error(errorText(caughtError, '载入生成任务失败'));
      } finally {
        if (!cancelled) onCaseTaskHandled?.();
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, caseTaskId, docId, taskMatchesCurrentScope]);

  // 重新打开工作台：恢复仍在运行或已完成未消费的结果（拿不到任务不阻塞工作台）
  useEffect(() => {
    if (!open || !docId || !project?.id || caseTaskId) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await readLatestGenerationTask(project.id, docId, 'point_workbench');
        const task = data.task;
        if (cancelled) return;
        // 没有任务，或任务属于同一文档的其他需求点/其他勾选范围：清掉本地草稿，不展示旧用例
        if (!task || !taskMatchesCurrentScope(task)) {
          setGenTaskId(null);
          setGenProgress(null);
          setGenLoading(false);
          setGenCases([]);
          setGenStage({ phase: 'idle' });
          setPrecheck(null);
          genTaskResultIdRef.current = null;
          setGenTaskResultId(null);
          return;
        }
        if (task.status === 'running') {
          setGenTaskId(task.id);
          setGenProgress(task.progress);
          setGenLoading(true);
          setGenStage({ phase: 'running' });
          startGenPolling(task.id);
        } else if (task.status === 'succeeded' && !task.consumed && !genCasesRef.current.length) {
          await settleGenTask(task, true);
          message.info(`已恢复上次生成的 ${task.cases?.length || 0} 条用例`);
        }
      } catch {
        // 恢复失败不阻塞工作台
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, docId, project?.id, caseTaskId, startGenPolling, taskMatchesCurrentScope]);

  const retryUncoveredGen = (uncoveredIds: number[], testPointIndexes?: number[]) => {
    const sourceTaskId = genTaskResultId;
    const targetCount = testPointIndexes?.length || uncoveredIds.length;
    if (!sourceTaskId || !targetCount) return;
    modal.confirm({
      title: testPointIndexes?.length ? `补生成 ${targetCount} 个未覆盖测试点` : `补生成 ${targetCount} 个未覆盖需求点`,
      content: '当前未导入的生成草稿会被替换；如需保留已选结果，请先导入再补生成。',
      okText: '补生成',
      cancelText: '取消',
      onOk: async () => {
        setGenRetrying(true);
        try {
          const { data } = await retryUncoveredGeneration(sourceTaskId, {
            client_request_id: clientRequestId(),
            ...(testPointIndexes?.length ? { test_point_indexes: testPointIndexes } : {}),
          });
          if (!data.task_id) throw new Error('补生成任务创建失败');
          setGenCases([]);
          setGenSelected(new Set());
          setGenTaskResultId(null);
          genTaskResultIdRef.current = null;
          setGenCoveragePointIds(uncoveredIds);
          setGenCoverageCases([]);
          setGenTestPointCoverage(undefined);
          setGenProgress({ done: 0, total: 0, cases: 0 });
          setGenLoading(true);
          setGenStage({ phase: 'running' });
          setGenTaskId(data.task_id);
          startGenPolling(data.task_id);
        } catch (caughtError: unknown) {
          message.error(generationErrorText(caughtError, '补生成失败'));
        } finally {
          setGenRetrying(false);
        }
      },
    });
  };

  const useExistingCases = () => {
    const total = precheck?.total_cases ?? 0;
    setPrecheck(null);
    setGenTestPointCoverage(undefined);
    // 用户已就「生成用例」拍板（沿用已有用例）：流程同样收尾，不能停在 AI 评审步骤
    setGenStage({ phase: 'settled', outcome: { inserted: 0, linked: 0, reused: total } });
    message.success(`需求点已有 ${total} 条关联用例，本次未重复生成`);
    onCasesImported();
  };


  return {
    generateCases, generateCasesForPoint, retryUncoveredGen, useExistingCases,
  };
}
