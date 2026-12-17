/** 执行工作台的动作：保存草稿/提交结果/AI 回填审核/缺陷/批量/备注上传与快捷键。 */
import { createElement, Fragment, useCallback, useEffect, useRef, useState, type ClipboardEvent } from 'react';
import { Button, Modal } from 'antd';
import { BugOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { RESULT_MAP } from '../../../entities/execution';
import { EMPTY_DRAFT, FORMAL_RESULTS, NOTE_UPLOAD_PROGRESS_MIN_BYTES, composeNote } from '../config/executionWorkbench';
import * as workbenchClient from '../api/workbenchClient';
import type { ExecutionWorkbenchModel } from './useExecutionWorkbench';
import { useBackfillActions } from './useBackfillActions';

export function useExecutionActions(wb: ExecutionWorkbenchModel) {
  const {
    roundId,
    message,
    modal,
    version,
    cases,
    setRecordsArr,
    recordsArr,
    setExecutionStates,
    idx,
    setIdx,
    draft,
    setNoteMode,
    setSavedNote,
    selectedBatch,
    setSelectedBatch,
    setDrawerOpen,
    setBackfillDrafts,
    setBackfillBusyId,
    setBackfillBulkBusy,
    setDefectOptions,
    setSubmittingResult,
    setSaving,
    defectSearchTimer,
    enteredAt,
    currentResult,
    draftRef,
    draftDirtyRef,
    savingRef,
    draftSaveTimerRef,
    caseItem,
    recordMap,
    stateMap,
    instanceProgress,
    roundWritable,
    round,
    record,
    linkedDefectId,
    persistDraft,
    updateDraft,
    replaceDraft,
    findPrevInScope,
    findNextInScope,
    execScopeActive,
    savedNote,
    caseListModules,
    load,
  } = wb;
  const navigate = useNavigate();

  const saveRecord = async (result: string) => {
    if (!caseItem || savingRef.current) return;
    if (!FORMAL_RESULTS.includes(result as typeof FORMAL_RESULTS[number])) {
      message.error('请选择正式执行结果后再提交');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const { data } = await workbenchClient.createExecutionRecord({
        round_id: Number(roundId),
        case_id: caseItem.id,
        endpoint_id: caseItem.endpoint_id ?? null,
        result,
        note: composeNote(draftRef.current),
        actual_result: composeNote(draftRef.current),
        reason: result === 'blocked' || result === 'skipped' ? composeNote(draftRef.current) : undefined,
        defect_url: draftRef.current.defectId ? undefined : (draftRef.current.defectUrl.trim() || undefined),
        defect_id: draftRef.current.defectId || undefined,
        attachment_tokens: draftRef.current.attachmentTokens,
        duration_ms: Date.now() - enteredAt.current,
      });
      // 新服务端直接回传落库记录；旧服务端只回 id，需要回查一次记录本体（服务重启后不再走这条分支）。
      let saved = data?.record;
      if (!saved && data?.id) {
        const { data: fetched } = await workbenchClient.getLatestExecutionRecord(roundId, caseItem.id, caseItem.endpoint_id ?? 0);
        saved = fetched;
      }
      if (saved) {
        setRecordsArr((prev) => {
          const rest = prev.filter((r) => r.id !== saved.id);
          return [...rest, saved];
        });
        currentResult.current = result;
        // 状态键必须带用例与端标识：同一用例的多个端实例共用 case_id，缺省会互相覆盖。
        const nextState = data.current_state
          ? { ...data.current_state, case_id: caseItem.id, endpoint_id: caseItem.endpoint_id ?? null }
          : { round_id: Number(roundId), case_id: caseItem.id, endpoint_id: caseItem.endpoint_id ?? null, result };
        setExecutionStates((prev) => [...prev.filter((item) => !(item.case_id === caseItem.id && (item.endpoint_id ?? 0) === (caseItem.endpoint_id ?? 0))), nextState]);
        draftDirtyRef.current = false;
        setSavedNote(true);
      }
      return saved;
    } catch (error: unknown) {
      // 全局拦截器已弹错，这里只保留失败信号给调用方
      throw error;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const saveDraft = async () => {
    if (!caseItem || !roundWritable || !draftDirtyRef.current) return;
    try {
      await persistDraft();
      setSavedNote(true);
    } catch {
      setSavedNote(false);
      message.error('草稿保存失败，请检查网络后重试');
    }
  };

  const queueDraftSave = () => {
    if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
    // 输入停顿后仅保存本地草稿，绝不创建执行记录。
    if (!roundWritable) return;
    draftSaveTimerRef.current = setTimeout(() => {
      draftSaveTimerRef.current = null;
      void saveDraft();
    }, 800);
  };

  /**
   * 提交成功后清理输入区：执行记录接口已在同一事务里删除草稿，
   * 这里只重置本地状态，并把仍在等待的自动保存定时器取消，避免给下一条用例补写草稿。
   */
  const resetDraftAfterSubmit = () => {
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    replaceDraft(EMPTY_DRAFT);
    draftDirtyRef.current = false;
    setSavedNote(true);
  };

  /** 连续执行时用固定 key 覆盖同一条提示，避免快速点击把 toast 堆满屏幕。 */
  const notifyResultSaved = (content: string) => {
    void message.open({ key: 'exec-result-saved', type: 'success', content, duration: 2 });
  };

  const submitResult = async (result: string, force = false) => {
    if (!caseItem || savingRef.current) return;
    // 已有结论的用例允许复测重提，但同结果重复提交大概率是误触：除失败弹窗等已显式确认的路径外先确认一次。
    if (!force && currentResult.current === result) {
      const confirmed = await new Promise<boolean>((resolve) => {
        modal.confirm({
          title: `该用例已标记为「${RESULT_MAP[result]?.label || result}」`,
          content: '再次提交会新增一条执行记录，用于复测留痕。确定重新提交吗？',
          okText: '重新提交',
          cancelText: '取消',
          onOk: () => resolve(true),
          onCancel: () => resolve(false),
        });
      });
      if (!confirmed) return;
    }
    setSubmittingResult(result);
    try {
      const saved = await saveRecord(result);
      // 保存失败或并发提交被拒时不推进用例，避免出现「没落库却跳到下一条」。
      if (!saved) return;
      resetDraftAfterSubmit();
      setNoteMode('edit');
      // 推进走执行范围：限定了模块时只在所选模块内前进，走完给明确提示，不悄悄跳出范围。
      const nextIndex = findNextInScope(idx);
      if (nextIndex >= 0) {
        const nextCase = cases[nextIndex];
        const nextKey = nextCase?.key;
        // 结果提交后立即切换编辑器状态，避免上一条的截图/备注在下一条用例中残留。
        enteredAt.current = Date.now();
        currentResult.current = stateMap[nextKey]?.result || recordMap[nextKey]?.result || null;
        setIdx(nextIndex);
        // 同一用例的多个端实例相邻且标题相同，必须说明「换了端」而不是「没前进」。
        if (nextCase?.id === caseItem.id) {
          const endpointLabel = nextCase.endpoint_name || '下一个端';
          const endpointPosition = instanceProgress ? `（${instanceProgress.index + 1}/${instanceProgress.total}）` : '';
          notifyResultSaved(`已保存 · 同一用例切换到「${endpointLabel}」${endpointPosition}`);
        } else {
          notifyResultSaved('已保存 · 进入下一条');
        }
      } else {
        notifyResultSaved(execScopeActive ? '已保存 · 筛选范围内已全部执行，可清除筛选继续' : '已保存 · 已是最后一条');
      }
    } catch {
      // 失败提示由全局拦截器负责，当前用例与输入保持不变
    } finally {
      setSubmittingResult(null);
    }
  };

  const chooseFailedResult = () => {
    let dialog: { destroy: () => void };
    dialog = modal.confirm({
      title: '保存失败结果',
      closable: true,
      maskClosable: true,
      centered: true,
      footer: () => createElement(
        Fragment,
        null,
        createElement(Button, { onClick: () => { dialog.destroy(); void submitResult('failed', true); } }, '仅保存失败'),
        createElement(Button, {
          type: 'primary',
          icon: createElement(BugOutlined),
          onClick: () => { dialog.destroy(); void saveFailedAndCreateDefect(); },
        }, '保存并创建缺陷'),
      ),
    });
  };

  const confirmDraftNavigation = () => {
    if (!draftDirtyRef.current) return Promise.resolve(true);
    void saveDraft();
    return new Promise<boolean>((resolve) => {
      Modal.confirm({
        title: '当前用例有未提交输入',
        content: '未提交内容已保存为服务端草稿，不会写入执行历史。确定继续吗？',
        okText: '继续',
        cancelText: '留在当前页',
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
  };

  const goTo = async (i: number) => {
    if (i < 0 || i >= cases.length) return;
    if (!(await confirmDraftNavigation())) return;
    setIdx(i);
  };

  const {
    loadBackfillDrafts,
    jumpToDraftCase,
    applyBackfillDraft,
    rejectBackfillDraft,
    applyAllBackfillDrafts,
    rejectAllBackfillDrafts,
  } = useBackfillActions({
    roundId, cases, goTo, load, message,
    setBackfillDrafts, setBackfillBusyId, setBackfillBulkBusy,
  });

  const leaveExecution = async () => {
    if (!(await confirmDraftNavigation())) return;
    navigate(`/versions/${version?.id}`);
  };

  // 抽屉常驻挂载，回调必须保持稳定身份，否则每次父级渲染都会击穿行组件的 memo。
  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const selectCaseFromDrawer = useCallback((index: number) => {
    void goToRef.current(index);
    setDrawerOpen(false);
  }, []);

  const onDeleteRecord = async (recordId: number) => {
    const isLatest = recordMap[`${caseItem?.id}:${caseItem?.endpoint_id ?? 0}`]?.id === recordId;
    await workbenchClient.deleteExecutionRecord(recordId);
    setRecordsArr((prev) => prev.filter((r) => r.id !== recordId));
    if (isLatest) {
      const { data: latest } = await workbenchClient.getLatestExecutionRecord(roundId, caseItem.id, caseItem?.endpoint_id ?? 0);
      currentResult.current = latest?.current_state?.result || latest?.result || null;
      setExecutionStates((prev) => [...prev.filter((item) => !(item.case_id === caseItem?.id && (item.endpoint_id ?? 0) === (caseItem?.endpoint_id ?? 0))), latest?.current_state || { case_id: caseItem?.id, endpoint_id: caseItem?.endpoint_id ?? null, result: 'unexecuted' }]);
      replaceDraft(EMPTY_DRAFT);
      draftDirtyRef.current = false;
      setSavedNote(true);
    }
    message.success('执行记录已删除');
  };

  const openDefectTab = () => {
    const defectTab = window.open('', '_blank');
    if (!defectTab) {
      message.error('浏览器阻止了新标签页，请允许弹窗后重试');
      return null;
    }
    return defectTab;
  };

  const openDefectDraftForRecord = (recordId: number, defectTab: Window) => {
    defectTab.location.replace(`/defects/new?execution_id=${recordId}`);
  };

  const createDefectFromCurrent = async () => {
    if (!record?.id) {
      message.info('请先保存一次执行结果，再创建缺陷');
      return;
    }
    const defectTab = openDefectTab();
    if (!defectTab) return;
    try {
      openDefectDraftForRecord(record.id, defectTab);
      message.info('已打开缺陷草稿，请补充负责人和处理计划后提交');
    } catch {
      defectTab.close();
    }
  };

  const saveFailedAndCreateDefect = async () => {
    const defectTab = openDefectTab();
    if (!defectTab) return;
    try {
      const savedRecord = await saveRecord('failed');
      if (!savedRecord?.id) throw new Error('失败结果保存后未找到执行记录');
      resetDraftAfterSubmit();
      openDefectDraftForRecord(savedRecord.id, defectTab);
      message.info('失败结果已保存，请补充缺陷信息后提交');
    } catch (error: any) {
      defectTab.close();
      // 本地 throw 的 Error（保存成功但无记录）不经拦截器，需本地提示；http 错误由拦截器负责
      if (!(error as { isAxiosError?: boolean })?.isAxiosError) message.error(error?.message || '创建缺陷失败');
    }
  };

  const openLinkedDefect = () => {
    if (linkedDefectId) window.open(`/defects?open=${linkedDefectId}`, '_blank');
  };

  const onBatchResult = async (result: string) => {
    if (!selectedBatch.length || !roundWritable) return;
    if (!['passed', 'skipped'].includes(result)) return;
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const failedKeys: string[] = [];
      const savedRecords: any[] = [];
      const savedStates: any[] = [];
      for (const instKey of selectedBatch) {
        const c = cases.find((x) => x.key === instKey);
        if (!c) continue;
        try {
          const { data } = await workbenchClient.createExecutionRecord({
            round_id: Number(roundId),
            case_id: c.id,
            endpoint_id: c.endpoint_id ?? null,
            result,
            note: result === 'skipped' ? '批量跳过' : '',
            reason: result === 'skipped' ? '批量跳过' : undefined,
            duration_ms: 0,
          });
          if (data?.record) savedRecords.push(data.record);
          if (data?.current_state) savedStates.push(data.current_state);
        } catch {
          // 逐条兜底：单条失败不中断批次，最后按「成功 X 条、失败 Y 条」汇总（对齐缺陷批量范式）
          failedKeys.push(instKey);
        }
      }
      // 直接用接口回传的记录合并本地状态：轮次用例可达数千条，批量后整表重拉代价过高。
      if (savedRecords.length) {
        const savedIds = new Set(savedRecords.map((record) => record.id));
        setRecordsArr((prev) => [...prev.filter((record) => !savedIds.has(record.id)), ...savedRecords]);
        setExecutionStates((prev) => {
          const merged = new Map(prev.map((state) => [`${state.case_id}:${state.endpoint_id ?? 0}`, state]));
          savedStates.forEach((state) => {
            if (state?.case_id) merged.set(`${state.case_id}:${state.endpoint_id ?? 0}`, state);
          });
          return [...merged.values()];
        });
      }
      // 只清成功的勾选，失败项保留在选中集中供重试
      setSelectedBatch(failedKeys);
      const succeeded = selectedBatch.length - failedKeys.length;
      if (failedKeys.length) {
        message.warning(`已标记 ${succeeded} 条，${failedKeys.length} 条失败（已保留勾选，可重试）`);
      } else {
        message.success(`已批量标记 ${succeeded} 条为「${RESULT_MAP[result]?.label}」`);
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const batchResultRef = useRef(onBatchResult);
  batchResultRef.current = onBatchResult;
  const handleBatchResult = useCallback((result: string) => { void batchResultRef.current(result); }, []);

  const [noteUploads, setNoteUploads] = useState<{ uid: string; name: string; percent: number; controller: AbortController }[]>([]);

  const cancelNoteUpload = (uid: string) => {
    const task = noteUploads.find((item) => item.uid === uid);
    task?.controller.abort();
    setNoteUploads((list) => list.filter((item) => item.uid !== uid));
  };

  const onNotePaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files || []);
    const img = files.find((f) => f.type.startsWith('image/'));
    if (!img) return;
    e.preventDefault();
    const withProgress = img.size >= NOTE_UPLOAD_PROGRESS_MIN_BYTES;
    const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    if (withProgress) setNoteUploads((list) => [...list, { uid, name: img.name, percent: 0, controller }]);
    try {
      const data = await workbenchClient.uploadExecutionAttachment(img, {
        signal: controller.signal,
        onProgress: withProgress
          ? (percent) => setNoteUploads((list) => list.map((task) => (task.uid === uid ? { ...task, percent } : task)))
          : undefined,
      });
      const currentDraft = draftRef.current;
      const nextDraft = {
        ...currentDraft,
        images: [...currentDraft.images, { stored_name: data.stored_name, filename: data.filename || '图片', token: data.temp_token }],
        attachmentTokens: [...currentDraft.attachmentTokens, data.temp_token].filter(Boolean),
      };
      replaceDraft(nextDraft);
      draftDirtyRef.current = true;
      setSavedNote(false);
      void persistDraft(nextDraft);
      message.success('截图已添加到备注');
    } catch (error: any) {
      if (!error?.canceled) message.error(error?.message || '图片上传失败');
    } finally {
      if (withProgress) setNoteUploads((list) => list.filter((task) => task.uid !== uid));
    }
  };

  /** 备注编辑统一置脏并落入自动保存队列。 */
  const markDraftDirty = () => {
    draftDirtyRef.current = true;
    setSavedNote(false);
    queueDraftSave();
  };

  const onNoteChange = (value: string) => {
    updateDraft({ note: value });
    markDraftDirty();
  };

  const removeDraftImage = (index: number) => {
    const removed = draft.images[index];
    updateDraft({
      images: draft.images.filter((_, imageIndex) => imageIndex !== index),
      attachmentTokens: removed.token ? draft.attachmentTokens.filter((token) => token !== removed.token) : draft.attachmentTokens,
    });
    markDraftDirty();
  };

  // 缺陷模糊搜索：输入编号/标题关键字检索项目内已有缺陷，选中即关联，避免同一缺陷反复粘贴外链。
  const searchDefectOptions = (keyword: string) => {
    if (defectSearchTimer.current) clearTimeout(defectSearchTimer.current);
    const text = keyword.trim();
    const projectId = round?.project_id;
    if (!projectId || text.length < 2 || /^https?:\/\//i.test(text)) { setDefectOptions([]); return; }
    defectSearchTimer.current = setTimeout(async () => {
      try {
        const { data } = await workbenchClient.searchDefects(projectId, text, 20);
        setDefectOptions((data.rows || []).map((defect: any) => ({
          value: `${defect.defect_no} · ${defect.title}`,
          label: createElement(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 } },
            createElement('b', null, defect.defect_no),
            createElement('span', { className: 'text-ellipsis', style: { maxWidth: 260 } }, defect.title),
            createElement('span', { className: 'muted' }, defect.assignee_name || '未指派'),
          ),
          defect,
        })));
      } catch { setDefectOptions([]); }
    }, 250);
  };

  const onDefectSearch = (text: string) => {
    // 选中缺陷后 antd 会回放一次 onSearch，值等于当前标签时不视为重新输入。
    if (draftRef.current.defectId && text === draftRef.current.defectLabel) return;
    updateDraft({ defectUrl: text, defectId: undefined, defectLabel: undefined });
    markDraftDirty();
    searchDefectOptions(text);
  };

  const onDefectSelect = (_value: string, option: any) => {
    const defect = option?.defect;
    if (!defect) return;
    updateDraft({ defectId: defect.id, defectLabel: `${defect.defect_no} · ${defect.title}`, defectUrl: '' });
    markDraftDirty();
    message.success(`已关联缺陷 ${defect.defect_no}`);
  };

  const onDefectClear = () => {
    updateDraft({ defectUrl: '', defectId: undefined, defectLabel: undefined });
    markDraftDirty();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); void goTo(findPrevInScope(idx)); }
      if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); void goTo(findNextInScope(idx)); }
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
      if (!roundWritable) return;
      if (e.key === 'p' || e.key === 'P') submitResult('passed');
      if (e.key === 'f' || e.key === 'F') chooseFailedResult();
      if (e.key === 'b' || e.key === 'B') submitResult('blocked');
      if (e.key === 's' || e.key === 'S') submitResult('skipped');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [idx, savedNote, caseItem, cases.length, recordsArr, roundWritable, caseListModules]);

  useEffect(() => () => {
    if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
  }, []);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!draftDirtyRef.current) return;
      void persistDraft();
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  return {
    saveRecord,
    saveDraft,
    submitResult,
    chooseFailedResult,
    goTo,
    loadBackfillDrafts,
    jumpToDraftCase,
    applyBackfillDraft,
    rejectBackfillDraft,
    applyAllBackfillDrafts,
    rejectAllBackfillDrafts,
    leaveExecution,
    closeDrawer,
    selectCaseFromDrawer,
    onDeleteRecord,
    createDefectFromCurrent,
    saveFailedAndCreateDefect,
    openLinkedDefect,
    handleBatchResult,
    noteUploads,
    cancelNoteUpload,
    onNotePaste,
    onNoteChange,
    removeDraftImage,
    onDefectSearch,
    onDefectSelect,
    onDefectClear,
  };
}

export type ExecutionWorkbenchActions = ReturnType<typeof useExecutionActions>;
