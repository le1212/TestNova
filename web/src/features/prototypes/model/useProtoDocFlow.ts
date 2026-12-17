/** 原型需求草稿：选择/生成/轮询流程。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntApp } from 'antd';
import { getPrototypeBoards, listPrototypes, readLatestDraftRequirementTask, startDraftRequirementTask } from '../../../entities/prototype';
import { cancelExtractionTask, consumeExtractionTask, listRequirementDocsLite, readExtractionTask } from '../../../entities/requirement';
import { defaultTargetFor, describeRequestError, toSections } from '../lib/protoDocDraftHelpers';
import type { ConflictView, PlanSection, PrototypeBoardLite, PrototypeGuardState, PrototypeRow, ProtoDocSection, RequirementDocLite, SectionDecision, TaskView } from './protoDocTypes';
import { EMPTY_GUARD, POLL_INTERVAL_MS } from './protoDocTypes';

export function useProtoDocFlow(input: { open: boolean; projectId: number; initialPrototypeId?: number | null }) {
  const { open, projectId, initialPrototypeId } = input;
  const { message } = AntApp.useApp();
  const [step, setStep] = useState<'select' | 'preview'>('select');
  const [prototypes, setPrototypes] = useState<PrototypeRow[]>([]);
  const [protoId, setProtoId] = useState<number | null>(null);
  const [boards, setBoards] = useState<PrototypeBoardLite[]>([]);
  const [boardsLoading, setBoardsLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  /** 画板搜索：只过滤视图；全选/清空始终作用于全部画板 */
  const [boardFilter, setBoardFilter] = useState('');
  const [docName, setDocName] = useState('');
  /** 落库方式：只默认追加到「同一原型生成的文档」，否则新建（跨原型混写的事故根因） */
  const [mode, setMode] = useState<'append' | 'create'>('create');
  /** 落库时按章节 1:1 生成需求点（默认开）：关闭则只写原文与画板绑定 */
  const [generatePoints, setGeneratePoints] = useState(true);
  const [docs, setDocs] = useState<RequirementDocLite[]>([]);
  const [targetId, setTargetId] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [taskId, setTaskId] = useState<number | null>(null);
  const [draft, setDraft] = useState<{ title: string; sections: ProtoDocSection[]; failures: string[] } | null>(null);
  const [confirming, setConfirming] = useState(false);
  /** 本次草稿的来源画板（任务范围）：跨原型写入守卫以它为准，模型未逐章标注画板也不会漏判 */
  const [sourceBoardIds, setSourceBoardIds] = useState<number[]>([]);
  /** 上次未落库的草稿：在选原型步骤提供「继续编辑」入口，不自动跳转，避免误确认别的原型的草稿 */
  const [restoreCandidate, setRestoreCandidate] = useState<TaskView | null>(null);

  /* ---------- 去重校验（服务端比对）状态 ---------- */
  const [planByUid, setPlanByUid] = useState<Record<number, PlanSection>>({});
  const [decisions, setDecisions] = useState<Record<number, SectionDecision>>({});
  const [existingSections, setExistingSections] = useState<Array<{ id: string; title: string; level: number }>>([]);
  const [planConflicts, setPlanConflicts] = useState<ConflictView[]>([]);
  const [serverConflicts, setServerConflicts] = useState<ConflictView[]>([]);
  const [planLoading, setPlanLoading] = useState(false);
  const [planReady, setPlanReady] = useState(false);
  const [planError, setPlanError] = useState('');
  const [mergedNotice, setMergedNotice] = useState(0);
  const [prototypeGuard, setPrototypeGuard] = useState<PrototypeGuardState>(EMPTY_GUARD);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const boardNamesRef = useRef<Map<number, string>>(new Map());
  /** 画板加载序号：快速切换原型/项目时丢弃先发后到的旧响应，避免画板列表与选中项错配 */
  const boardsSeqRef = useRef(0);
  const planSeqRef = useRef(0);
  const lastPlanSignatureRef = useRef('');
  const sectionsRef = useRef<ProtoDocSection[]>([]);
  const decisionsRef = useRef<Record<number, SectionDecision>>({});
  /** 当前草稿对应的后台任务 id：确认落库后标记 consumed，避免下次打开又被当成未消费草稿 */
  const draftTaskIdRef = useRef<number | null>(null);
  const docsRef = useRef<RequirementDocLite[]>([]);
  const prototypesRef = useRef<PrototypeRow[]>([]);
  /** 上次加载的项目：切换项目时清掉旧项目的原型/画板选择，避免带着旧 id 发起生成 */
  const loadedProjectRef = useRef<number | null>(null);

  useEffect(() => {
    sectionsRef.current = draft?.sections || [];
  }, [draft]);

  useEffect(() => {
    decisionsRef.current = decisions;
  }, [decisions]);

  useEffect(() => {
    docsRef.current = docs;
  }, [docs]);

  useEffect(() => {
    prototypesRef.current = prototypes;
  }, [prototypes]);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  /** 任务快照里的画板 id/名称：恢复未消费草稿时回填名称，避免「来源画板：」空白 */
  const rememberTaskBoards = useCallback((task: TaskView) => {
    const ids = task.scope?.board_ids;
    const names = task.scope?.board_names;
    if (!Array.isArray(ids) || !Array.isArray(names) || ids.length !== names.length) return;
    boardNamesRef.current = new Map(ids.map((id, index) => [Number(id), String(names[index] || '')]));
  }, []);

  /** 重新进入预览/重新生成时清空上一轮比对结果，避免旧匹配串到新草稿 */
  const resetPlanState = useCallback(() => {
    setPlanByUid({});
    setDecisions({});
    decisionsRef.current = {};
    setExistingSections([]);
    setPlanConflicts([]);
    setServerConflicts([]);
    setPlanLoading(false);
    setPlanReady(false);
    setPlanError('');
    setMergedNotice(0);
    setPrototypeGuard(EMPTY_GUARD);
    lastPlanSignatureRef.current = '';
    planSeqRef.current += 1;
  }, []);

  /** 按原型推导默认落库目标：只认「本原型生成的文档」，没有就默认新建 */
  const applyPrototypeTarget = useCallback((docList: RequirementDocLite[], prototype: PrototypeRow | undefined) => {
    const next = defaultTargetFor(docList, prototype);
    setMode(next.mode);
    setTargetId(next.targetId);
    if (next.mode === 'create' && prototype) setDocName(`${prototype.name} 需求`);
  }, []);

  const settleTask = useCallback(
    (task: TaskView) => {
      stopPolling();
      setTaskId(null);
      setStarting(false);
      rememberTaskBoards(task);
      if (task.status === 'succeeded' && task.points?.sections?.length) {
        const scopeProtoId = task.scope?.prototype_id ?? null;
        const prototype = scopeProtoId ? prototypesRef.current.find((item) => item.id === scopeProtoId) : undefined;
        setSourceBoardIds(task.scope?.board_ids || []);
        applyPrototypeTarget(docsRef.current, prototype);
        draftTaskIdRef.current = task.id;
        resetPlanState();
        setDraft({
          title: task.points.title || task.scope?.name || '',
          sections: toSections(task.points.sections),
          failures: [...(task.points.failures || []), ...(task.failures || [])],
        });
        setStep('preview');
      } else if (task.status === 'succeeded') {
        message.error('任务完成但没有生成任何章节，请重试或更换画板');
      } else if (task.status === 'failed') {
        message.error(`草稿生成失败：${task.error || '未知原因'}`, 6);
      } else if (task.status === 'canceled') {
        message.info('已取消草稿生成任务');
      }
    },
    [applyPrototypeTarget, message, rememberTaskBoards, resetPlanState, stopPolling]
  );

  const startPolling = useCallback(
    (id: number) => {
      stopPolling();
      pollRef.current = setInterval(async () => {
        try {
          const { data } = await readExtractionTask<TaskView>(id, { suppressErrorToast: true });
          if (data.status !== 'running') settleTask(data);
        } catch {
          // 单次轮询失败忽略，下一轮再取
        }
      }, POLL_INTERVAL_MS);
    },
    [settleTask, stopPolling]
  );

  /** 载入某个原型的画板并选中；presetBoardIds 用于恢复历史任务，只选当时实际使用的画板 */
  const loadPrototypeBoards = useCallback(
    async (id: number, presetBoardIds?: number[]) => {
      const seq = ++boardsSeqRef.current;
      setProtoId(id);
      setBoards([]);
      setSelectedIds([]);
      setBoardFilter('');
      setBoardsLoading(true);
      try {
        const { data } = await getPrototypeBoards<{ boards: PrototypeBoardLite[] }>(id);
        if (seq !== boardsSeqRef.current) return;
        const list = data.boards || [];
        setBoards(list);
        const preset = new Set(presetBoardIds || []);
        setSelectedIds(
          preset.size
            ? list.filter((board) => preset.has(board.id)).map((board) => board.id)
            : list.map((board) => board.id)
        );
        boardNamesRef.current = new Map(list.map((board) => [board.id, board.name]));
      } catch {
        if (seq === boardsSeqRef.current) message.error('加载画板列表失败');
      } finally {
        if (seq === boardsSeqRef.current) setBoardsLoading(false);
      }
    },
    [message]
  );

  /* 打开时加载原型/文档 + 恢复未消费任务（运行中继续轮询；已完成只提供「继续编辑」，不自动跳转） */
  useEffect(() => {
    if (!open || !projectId) return;
    // 作废上一次打开时仍在途的画板请求，防止旧响应覆盖本次选择
    boardsSeqRef.current += 1;
    if (loadedProjectRef.current !== projectId) {
      loadedProjectRef.current = projectId;
      setProtoId(null);
      setBoards([]);
      setSelectedIds([]);
      setBoardFilter('');
      setDocName('');
    }
    setStep('select');
    setDraft(null);
    setTaskId(null);
    setSourceBoardIds([]);
    setRestoreCandidate(null);
    draftTaskIdRef.current = null;
    resetPlanState();
    let alive = true;
    (async () => {
      try {
        const [protoRes, docsRes, latestRes] = await Promise.all([
          listPrototypes<PrototypeRow[]>(projectId),
          // lite：只取文档选择器需要的 id/name/原型归属，不把每份文档的原文整包拉到前端
          listRequirementDocsLite<RequirementDocLite[]>(projectId),
          readLatestDraftRequirementTask<{ task: TaskView | null }>(projectId),
        ]);
        if (!alive) return;
        const protoList = protoRes.data || [];
        const docList = docsRes.data || [];
        setPrototypes(protoList);
        setDocs(docList);
        docsRef.current = docList;
        prototypesRef.current = protoList;
        // 未选原型前不猜测追加目标：默认新建；选中原型后再按「文档↔原型」归属推导
        setMode('create');
        setTargetId(null);

        const initialProto = initialPrototypeId
          ? protoList.find((item) => item.id === initialPrototypeId)
          : undefined;
        if (initialProto) {
          applyPrototypeTarget(docList, initialProto);
          void loadPrototypeBoards(initialProto.id);
        }

        const latest = latestRes.data?.task;
        if (!latest) return;
        const scopeProtoId = latest.scope?.prototype_id ?? null;
        // 从某个原型进入时只处理该原型的任务；来源未知的旧任务同样不提示，避免把别的模块结果误当本次草稿
        if (initialPrototypeId && scopeProtoId !== initialPrototypeId) return;
        rememberTaskBoards(latest);
        if (latest.status === 'running') {
          setTaskId(latest.id);
          setStarting(true);
          if (!initialProto && scopeProtoId) {
            const scopeProto = protoList.find((item) => item.id === scopeProtoId);
            if (scopeProto) {
              applyPrototypeTarget(docList, scopeProto);
              void loadPrototypeBoards(scopeProto.id, latest.scope?.board_ids);
            }
          }
          startPolling(latest.id);
        } else if (latest.status === 'succeeded' && latest.points?.sections?.length && !latest.consumed) {
          // 不自动进入预览：先让用户确认这是当前原型的草稿，避免把别的模块结果落库
          setRestoreCandidate(latest);
        } else if (latest.status === 'failed' && !latest.consumed) {
          message.warning(`上次草稿生成失败：${latest.error || '未知原因'}`, 6);
          consumeExtractionTask(latest.id).catch(() => {});
        }
      } catch (caughtError: unknown) {
        if (alive) message.error(describeRequestError(caughtError, '加载原型列表失败'));
      }
    })();
    return () => {
      alive = false;
      stopPolling();
    };
  }, [
    open,
    projectId,
    initialPrototypeId,
    applyPrototypeTarget,
    loadPrototypeBoards,
    message,
    rememberTaskBoards,
    resetPlanState,
    startPolling,
    stopPolling,
  ]);

  const choosePrototype = (id: number) => {
    void loadPrototypeBoards(id);
    applyPrototypeTarget(docsRef.current, prototypes.find((item) => item.id === id));
  };

  /** 载入上次未落库的草稿：同步来源画板/来源原型与默认目标文档，再由预检决定更新或新增 */
  const resumeDraft = (task: TaskView) => {
    const sections = task.points?.sections;
    if (!sections?.length) return;
    setRestoreCandidate(null);
    rememberTaskBoards(task);
    draftTaskIdRef.current = task.id;
    setSourceBoardIds(task.scope?.board_ids || []);
    const scopeProtoId = task.scope?.prototype_id ?? null;
    const prototype = scopeProtoId ? prototypes.find((item) => item.id === scopeProtoId) : undefined;
    applyPrototypeTarget(docs, prototype);
    if (prototype) void loadPrototypeBoards(prototype.id, task.scope?.board_ids);
    resetPlanState();
    setDraft({
      title: task.points?.title || task.scope?.name || '',
      sections: toSections(sections),
      failures: [...(task.points?.failures || []), ...(task.failures || [])],
    });
    setStep('preview');
  };

  /** 忽略上次草稿：标记任务已消费，不再在入口反复提示 */
  const discardRestoreCandidate = () => {
    if (!restoreCandidate) return;
    consumeExtractionTask(restoreCandidate.id).catch(() => {});
    setRestoreCandidate(null);
  };

  const matchedBoards = boards.filter((board) => board.name.toLowerCase().includes(boardFilter.trim().toLowerCase()));
  const allSelected = boards.length > 0 && selectedIds.length === boards.length;

  const startGenerate = async () => {
    if (!selectedIds.length) {
      message.warning('请至少选择一个画板');
      return;
    }
    setStarting(true);
    setSourceBoardIds(selectedIds);
    draftTaskIdRef.current = null;
    try {
      const { data } = await startDraftRequirementTask<{ task_id: number }>({
        project_id: projectId,
        board_ids: selectedIds,
        name: docName.trim(),
      });
      setTaskId(data.task_id);
      startPolling(data.task_id);
    } catch (caughtError: unknown) {
      setStarting(false);
      message.error(describeRequestError(caughtError, '发起草稿生成失败'));
    }
  };

  const cancelTask = async () => {
    if (!taskId) return;
    try {
      await cancelExtractionTask(taskId);
    } catch {
      // 任务可能恰好已结束：回读并收敛
      try {
        const { data } = await readExtractionTask<TaskView>(taskId);
        if (data.status !== 'running') {
          settleTask(data);
          return;
        }
      } catch {
        // 回读失败按取消失败提示
      }
      message.error('取消失败，任务可能已结束');
      return;
    }
    stopPolling();
    setTaskId(null);
    setStarting(false);
    message.info('已取消草稿生成任务');
  };

  const updateSection = (uid: number, patch: Partial<ProtoDocSection>) => {
    setDraft((prev) => (prev ? { ...prev, sections: prev.sections.map((section) => (section.uid === uid ? { ...section, ...patch } : section)) } : prev));
    // 标题/正文变化后旧的冲突定位已失效，交给下一轮预检重新给结论
    setServerConflicts([]);
  };

  const removeSection = (uid: number) => {
    setDraft((prev) => (prev ? { ...prev, sections: prev.sections.filter((section) => section.uid !== uid) } : prev));
    setPlanByUid((prev) => {
      const next = { ...prev };
      delete next[uid];
      return next;
    });
    setDecisions((prev) => {
      const next = { ...prev };
      delete next[uid];
      decisionsRef.current = next;
      return next;
    });
    setServerConflicts([]);
  };

  /** 服务端比对：草稿内合并 + 与目标文档匹配 + 原型归属守卫，返回每章建议动作 */

  return {
    step, setStep, prototypes, setPrototypes, protoId, setProtoId, boards, setBoards, boardsLoading, setBoardsLoading, selectedIds, setSelectedIds, boardFilter, setBoardFilter, docName, setDocName, mode, setMode, generatePoints, setGeneratePoints, docs, setDocs, targetId, setTargetId, starting, setStarting, taskId, setTaskId, draft, setDraft, confirming, setConfirming, sourceBoardIds, setSourceBoardIds, restoreCandidate, setRestoreCandidate, planByUid, setPlanByUid, decisions, setDecisions, existingSections, setExistingSections, planConflicts, setPlanConflicts, serverConflicts, setServerConflicts, planLoading, setPlanLoading, planReady, setPlanReady, planError, setPlanError, mergedNotice, setMergedNotice, prototypeGuard, setPrototypeGuard, pollRef, boardNamesRef, boardsSeqRef, planSeqRef, lastPlanSignatureRef, sectionsRef, decisionsRef, draftTaskIdRef, docsRef, prototypesRef, loadedProjectRef, stopPolling, rememberTaskBoards, resetPlanState, applyPrototypeTarget, settleTask, startPolling, loadPrototypeBoards, choosePrototype, resumeDraft, discardRestoreCandidate, matchedBoards, allSelected, startGenerate, cancelTask, updateSection, removeSection,
  };
}
