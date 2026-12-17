/** 原型需求草稿：去重校验、章节动作、冲突闭环与确认落库。 */
import { useCallback, useEffect, useMemo } from 'react';
import { confirmDraftRequirement, planDraftRequirement } from '../../../entities/prototype';
import { consumeExtractionTask } from '../../../entities/requirement';
import { describeRequestError } from '../lib/protoDocDraftHelpers';
import { PLAN_DEBOUNCE_MS, type ConfirmResult, type ConflictView, type MergePlanResponse, type PlanSection, type ProtoDocSection, type PrototypeRef, type SectionAction, type SectionDecision } from './protoDocTypes';
import { applyMergeGroups, planSignature } from '../lib/protoDocDraftHelpers';
import type { useProtoDocFlow } from './useProtoDocFlow';

export function useProtoDocPlan(flow: ReturnType<typeof useProtoDocFlow>, env: {
  projectId: number;
  generatePoints: boolean;
  docName: string;
  docs: any[];
  prototypes: any[];
  protoId: number | null;
  onClose: () => void;
  onCreated?: (_id: number, _name: string, _appended: boolean) => void;
  message: any;
}) {
  const { projectId, generatePoints, docName, docs, prototypes, protoId, onClose, onCreated, message } = env;
  const {
    step,
    setStep,



    setDocName,
    mode,
    setMode,

    targetId,
    setTargetId,
    draft,
    setDraft,
    sourceBoardIds,
    setSourceBoardIds,
    planByUid,
    setPlanByUid,
    decisions,
    setDecisions,
    existingSections,
    setExistingSections,
    planConflicts,
    setPlanConflicts,
    serverConflicts,
    setServerConflicts,
    setPlanLoading,
    setPlanReady,
    setPlanError,
    setMergedNotice,
    prototypeGuard,
    setPrototypeGuard,
    boardNamesRef,
    planSeqRef,
    lastPlanSignatureRef,
    sectionsRef,
    decisionsRef,
    draftTaskIdRef,
    resetPlanState,
  } = flow;
  const runPlan = useCallback(async (snapshot: ProtoDocSection[], signature: string) => {
    if (!snapshot.length) return;
    const seq = ++planSeqRef.current;
    setPlanLoading(true);
    setPlanError('');
    try {
      const { data } = await planDraftRequirement<MergePlanResponse>(
        {
          project_id: projectId,
          target_requirement_id: mode === 'append' ? targetId : null,
          task_id: draftTaskIdRef.current,
          source_board_ids: sourceBoardIds,
          sections: snapshot.map((section) => ({ title: section.title, content: section.content, category: section.category || '', priority: section.priority || 'P2', board_ids: section.board_ids })),
        });
      if (seq !== planSeqRef.current) return;
      // 请求期间用户继续编辑：丢弃过期结果（effect 已为新内容排队），旧匹配不能覆盖新草稿
      if (planSignature(sectionsRef.current, mode, targetId, sourceBoardIds) !== signature) return;

      setPrototypeGuard({
        draft: data.draft_prototypes || [],
        target: data.target_prototypes || [],
        conflict: data.prototype_conflict ?? null,
        suggestedId: data.suggested_requirement_id ?? null,
      });

      const uidByIndex = new Map(snapshot.map((section, index) => [index, section.uid]));
      const nextSections = applyMergeGroups(snapshot, data.merged || []);
      if (nextSections !== snapshot) {
        sectionsRef.current = nextSections;
        setDraft((prev) => (prev ? { ...prev, sections: nextSections } : prev));
        setMergedNotice((prev) => prev + (data.summary?.merged || 0));
      }
      const nextPlan: Record<number, PlanSection> = {};
      for (const planSection of data.sections || []) {
        const uid = uidByIndex.get(planSection.index);
        if (uid !== undefined) nextPlan[uid] = planSection;
      }
      setExistingSections(data.existing_sections || []);
      setPlanByUid(nextPlan);
      setPlanConflicts(
        (data.conflicts || [])
          .map((conflict) => {
            const uid = uidByIndex.get(conflict.index);
            return uid === undefined ? null : {
              uid,
              index: conflict.index,
              title: conflict.title,
              existingSectionId: conflict.existing_section_id || null,
              existingTitle: conflict.existing_title || null,
            };
          })
          .filter((conflict): conflict is ConflictView => conflict !== null)
      );
      // 保留用户主动改过的动作；目标章节已消失或标题已变化时回退到服务端建议，避免继续更新错章
      const existingById = new Map((data.existing_sections || []).map((section) => [section.id, section]));
      const previousDecisions = decisionsRef.current;
      const nextDecisions: Record<number, SectionDecision> = {};
      for (const section of nextSections) {
        const planSection = nextPlan[section.uid];
        if (!planSection) continue;
        const previous = previousDecisions[section.uid];
        const currentTarget = previous?.targetSectionId ? existingById.get(previous.targetSectionId) : undefined;
        const targetStillSame = Boolean(previous?.targetSectionId)
          && Boolean(currentTarget)
          && currentTarget?.title === previous?.targetSectionTitle;
        const keepManual = Boolean(previous?.manual) && (previous?.action !== 'update' || targetStillSame);
        if (keepManual && previous) {
          nextDecisions[section.uid] = {
            ...previous,
            // 目标章节仍在且标题一致：用最新标题快照覆盖（正常情况下与原快照相同）
            targetSectionTitle: previous.action === 'update' ? (currentTarget?.title ?? previous.targetSectionTitle) : previous.targetSectionTitle,
          };
        } else {
          nextDecisions[section.uid] = {
            action: planSection.action,
            targetSectionId: planSection.matched_section_id,
            targetSectionTitle: planSection.matched_title,
            manual: false,
          };
        }
      }
      decisionsRef.current = nextDecisions;
      setDecisions(nextDecisions);
      setPlanReady(true);
      lastPlanSignatureRef.current = planSignature(nextSections, mode, targetId, sourceBoardIds);
    } catch (caughtError: unknown) {
      if (seq !== planSeqRef.current) return;
      setPlanError(describeRequestError(caughtError, '章节去重校验失败，请重试'));
      setPlanReady(false);
    } finally {
      if (seq === planSeqRef.current) setPlanLoading(false);
    }
  }, [mode, projectId, sourceBoardIds, targetId]);

  /* 预览内容变化（标题/正文/增删）后防抖重算；同签名不重复请求，合并结果回流也不会自激 */
  useEffect(() => {
    if (step !== 'preview' || !draft?.sections.length) return;
    const signature = planSignature(draft.sections, mode, targetId, sourceBoardIds);
    if (signature === lastPlanSignatureRef.current) return;
    setPlanReady(false);
    setPlanError('');
    const timer = window.setTimeout(() => void runPlan(draft.sections, signature), PLAN_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [step, draft, mode, targetId, sourceBoardIds, runPlan]);

  const refreshPlan = () => {
    const current = sectionsRef.current;
    if (!current.length) return;
    lastPlanSignatureRef.current = '';
    setPlanReady(false);
    void runPlan(current, planSignature(current, mode, targetId, sourceBoardIds));
  };

  const changeDecision = (uid: number, action: SectionAction) => {
    const planSection = planByUid[uid];
    let targetSectionId: string | null = null;
    let targetSectionTitle: string | null = null;
    if (action === 'update') {
      targetSectionId = decisions[uid]?.targetSectionId || planSection?.matched_section_id || null;
      targetSectionTitle = decisions[uid]?.targetSectionTitle || planSection?.matched_title || null;
      if (!targetSectionId) {
        message.warning('该章节没有匹配到已有章节，无法更新；可调整标题后等待重新校验，或改为新增');
        return;
      }
    }
    setDecisions((prev) => {
      const next = { ...prev, [uid]: { action, targetSectionId, targetSectionTitle, manual: true } };
      decisionsRef.current = next;
      return next;
    });
    setServerConflicts([]);
  };

  const stats = useMemo(() => {
    let update = 0;
    let add = 0;
    let skip = 0;
    let unchanged = 0;
    for (const section of draft?.sections || []) {
      const decision = decisions[section.uid];
      if (!decision) continue;
      if (decision.action === 'update') update += 1;
      else if (decision.action === 'add') add += 1;
      else {
        skip += 1;
        if (!decision.manual && planByUid[section.uid]?.unchanged) unchanged += 1;
      }
    }
    const actionSummary = [update ? `更新 ${update}` : '', add ? `新增 ${add}` : ''].filter(Boolean).join(' · ');
    return { update, add, skip, unchanged, writable: update + add, actionSummary };
  }, [draft, decisions, planByUid]);

  /** 当前需要处理的冲突：预检冲突只保留仍为「新增」的章节；409 冲突在用户修改后清除 */
  const activePlanConflicts = useMemo(
    () => planConflicts.filter((conflict) => decisions[conflict.uid]?.action === 'add'),
    [planConflicts, decisions]
  );
  const conflictByUid = useMemo(() => {
    const map = new Map<number, ConflictView>();
    for (const conflict of activePlanConflicts) map.set(conflict.uid, conflict);
    for (const conflict of serverConflicts) map.set(conflict.uid, conflict);
    return map;
  }, [activePlanConflicts, serverConflicts]);
  const conflictItems = useMemo(() => [...conflictByUid.values()], [conflictByUid]);
  const fixableConflicts = conflictItems.filter(
    (conflict) => Boolean(conflict.existingSectionId) && decisions[conflict.uid]?.action !== 'update'
  );

  /** 冲突闭环一：把「新增」改为更新同名章节（保留内容，不再重复追加） */
  const fixConflictsAsUpdate = () => {
    if (!fixableConflicts.length) return;
    setDecisions((prev) => {
      const next = { ...prev };
      for (const conflict of fixableConflicts) {
        next[conflict.uid] = {
          action: 'update',
          targetSectionId: conflict.existingSectionId,
          targetSectionTitle: conflict.existingTitle,
          manual: true,
        };
      }
      decisionsRef.current = next;
      return next;
    });
    setServerConflicts([]);
    message.success(`已把 ${fixableConflicts.length} 个章节改为更新同名章节，请核对后落库`);
  };

  /** 冲突闭环二：标题追加序号（保留为新增章节），改完由下一轮预检重新确认 */
  const autoRenameConflicts = () => {
    if (!conflictItems.length || !draft) return;
    const taken = new Set<string>([
      ...existingSections.map((section) => section.title.trim()),
      ...draft.sections.map((section) => section.title.trim()),
    ]);
    const nextTitles = new Map<number, string>();
    for (const conflict of conflictItems) {
      const section = draft.sections.find((item) => item.uid === conflict.uid);
      if (!section) continue;
      const base = section.title.trim().slice(0, 92) || '章节';
      let ordinal = 2;
      let candidate = `${base}-${ordinal}`;
      while (taken.has(candidate)) {
        ordinal += 1;
        candidate = `${base}-${ordinal}`;
      }
      taken.add(candidate);
      nextTitles.set(section.uid, candidate);
    }
    if (!nextTitles.size) return;
    setDraft((prev) => (prev ? {
      ...prev,
      sections: prev.sections.map((section) => (nextTitles.has(section.uid) ? { ...section, title: nextTitles.get(section.uid) as string } : section)),
    } : prev));
    setServerConflicts([]);
    message.success(`已为 ${nextTitles.size} 个冲突章节追加序号，请核对标题后再落库`);
  };

  /** 草稿已确认（含「全部跳过」）：标记任务已消费，下次打开不再作为未落库草稿提示 */
  const backToSelect = () => {
    setStep('select');
    setDraft(null);
    setSourceBoardIds([]);
    draftTaskIdRef.current = null;
    resetPlanState();
  };

  /** 冲突闭环：改为新建文档（文档名沿用当前草稿/来源原型）；预检 effect 会按新模式重新比对 */
  const switchToCreateDoc = () => {
    const prototype = protoId ? prototypes.find((item) => item.id === protoId) : undefined;
    setMode('create');
    setTargetId(null);
    const fallbackName = draft?.title || (prototype ? `${prototype.name} 需求` : '');
    if (fallbackName) setDocName(fallbackName);
  };

  /** 冲突闭环：切换到草稿原型对应的文档（服务端只在能定位到候选文档时给出） */
  const switchToSuggestedDoc = () => {
    if (!prototypeGuard.suggestedId) return;
    setMode('append');
    setTargetId(prototypeGuard.suggestedId);
  };

  const boardLabel = (ids: number[]): string => ids.map((id) => boardNamesRef.current.get(id)).filter(Boolean).join('、');

  /** 每章状态标签与说明：更新/新增/跳过 + 匹配依据，全部来自服务端比对结果 */

  return { stats, activePlanConflicts, conflictByUid, conflictItems, fixableConflicts, refreshPlan, changeDecision, fixConflictsAsUpdate, autoRenameConflicts, backToSelect, switchToCreateDoc, switchToSuggestedDoc, boardLabel };
}
