/** 执行工作台的状态与派生数据：轮次加载、用例/执行状态索引、草稿与执行范围。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp } from 'antd';
import { useParams, useSearchParams } from 'react-router-dom';
import { EXECUTION_CASE_UPDATED_EVENT, type ExecutionCaseUpdatePayload } from '../../../features/ai';
import type { BatchCaseItem } from '../../../features/execution-case-batch';
import { useStore } from '../../../entities/session';
import { can } from '../../../shared/lib/permissions';
import {
  EMPTY_DRAFT,
  caseModulePath,
  composeNote,
  getExecutionResult,
  splitNoteImages,
  type ExecutionDraft,
} from '../config/executionWorkbench';
import {
  getCaseHistory,
  getDefectById,
  getExecutionDraft,
  getExecutionRound,
  saveExecutionDraft,
} from '../api/workbenchClient';

export function useExecutionWorkbench() {
  // 使用 ref 保存计时和导航状态，避免每次输入都触发重新渲染。
  const { roundId } = useParams();
  const [searchParams] = useSearchParams();
  const { message, modal } = AntApp.useApp();
  const user = useStore((s) => s.user);
  const project = useStore((s) => s.project);
  const canWrite = ['admin', 'member'].includes(user?.role || '');

  const [round, setRound] = useState<any>(null);
  /** 轮次加载失败标记：此前失败时整页 return null 无任何反馈，现渲染错误 + 重试 */
  const [loadFailed, setLoadFailed] = useState(false);
  const [version, setVersion] = useState<any>(null);
  const [cases, setCases] = useState<any[]>([]);
  const [recordsArr, setRecordsArr] = useState<any[]>([]);
  const [executionStates, setExecutionStates] = useState<any[]>([]);
  const [historyRecords, setHistoryRecords] = useState<any[]>([]);
  const [selectedHistoryRecord, setSelectedHistoryRecord] = useState<any>(null);
  const [loadedRoundId, setLoadedRoundId] = useState<number | null>(null);
  const [idx, setIdx] = useState(0);
  const [draft, setDraft] = useState<ExecutionDraft>(EMPTY_DRAFT);
  const [savedNote, setSavedNote] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [maintainOpen, setMaintainOpen] = useState(false);
  const [batchMaintainOpen, setBatchMaintainOpen] = useState(false);
  const [collabOpen, setCollabOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 正在提交的结果按钮：点击即置为选中并显示加载，避免等待服务端时界面无反馈。 */
  const [submittingResult, setSubmittingResult] = useState<string | null>(null);
  const [noteMode, setNoteMode] = useState<'edit' | 'preview'>('edit');
  const [defectOptions, setDefectOptions] = useState<Array<{ value: string; label: any; defect: any }>>([]);
  const defectSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectedBatch, setSelectedBatch] = useState<string[]>([]);
  const [caseListKeyword, setCaseListKeyword] = useState('');
  const [caseListResult, setCaseListResult] = useState<string | undefined>();
  /** 执行范围：选中的模块路径列表；空 = 整轮全部（默认行为）。同时驱动列表筛选与「进入下一条」的推进范围。 */
  const [caseListModules, setCaseListModules] = useState<string[]>([]);
  /** AI 回填草稿：AI 提议的判定先落草稿，人工确认后才写入执行记录（确认前界面数据不变）。 */
  const [backfillDrafts, setBackfillDrafts] = useState<any[]>([]);
  const [backfillBusyId, setBackfillBusyId] = useState<number | null>(null);
  /** 批量审核进行中标记：'apply' | 'reject'，用于禁用整批按钮并显示 loading。 */
  const [backfillBulkBusy, setBackfillBulkBusy] = useState<'apply' | 'reject' | null>(null);
  const enteredAt = useRef(Date.now());
  const currentResult = useRef<string | null>(null);
  const draftRef = useRef<ExecutionDraft>(EMPTY_DRAFT);
  const draftDirtyRef = useRef(false);
  const savingRef = useRef(false);
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialPositionedRoundId = useRef<number | null>(null);

  const replaceDraft = (nextDraft: ExecutionDraft) => {
    draftRef.current = nextDraft;
    setDraft(nextDraft);
  };

  const updateDraft = (patch: Partial<ExecutionDraft>) => {
    replaceDraft({ ...draftRef.current, ...patch });
  };

  const load = useCallback(async () => {
    // 失败不能整页空白：catch 置错误态渲染重试（轮次接口失败此前直接抛出、页面无任何反馈）
    try {
      const { data } = await getExecutionRound(roundId);
      data.cases = (data.cases || []).map((item: any) => ({ ...item, key: `${item.id}:${item.endpoint_id ?? 0}` }));
      setRound(data.round);
      setVersion(data.version);
      setCases(data.cases);
      setRecordsArr(data.records);
      setExecutionStates(data.states || data.cases.map((item: any) => item.execution_state).filter(Boolean));
      setLoadedRoundId(data.round.id);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [roundId]);

  useEffect(() => { load(); }, [load]);

  // 切换轮次属于全新上下文：列表搜索、执行状态、模块范围与勾选一次性清空，避免把上一轮的筛选带进新轮次。
  useEffect(() => {
    setCaseListModules([]);
    setCaseListKeyword('');
    setCaseListResult(undefined);
    setSelectedBatch([]);
  }, [roundId]);

  /* AI 在执行中维护用例：合并短时间内的多次维护，一次定向刷新本轮内容；
     只替换内容字段，选中项、滚动位置与备注草稿保持不变 */
  useEffect(() => {
    const pending = new Set<number>();
    let timer: number | undefined;
    let cancelled = false;
    const flush = async () => {
      timer = undefined;
      const caseIds = new Set(pending);
      pending.clear();
      if (!caseIds.size) return;
      try {
        const { data } = await getExecutionRound(roundId);
        if (cancelled) return;
        const fresh = new Map<number, any>();
        for (const item of data.cases || []) {
          const id = Number(item.id);
          if (caseIds.has(id)) fresh.set(id, item);
        }
        if (!fresh.size) return;
        setCases((prev) => prev.map((item) => {
          const updated = fresh.get(Number(item.id));
          return updated
            ? {
              ...item,
              title: updated.title,
              precondition: updated.precondition,
              steps: updated.steps,
              expected: updated.expected,
              updated_at: updated.updated_at,
            }
            : item;
        }));
      } catch {
        // 刷新失败不打断执行：下一次维护或手动刷新会补齐
      }
    };
    const onMaintained = (event: Event) => {
      const payload = (event as CustomEvent<ExecutionCaseUpdatePayload>).detail;
      if (!payload || payload.round_id !== Number(roundId) || !payload.snapshot_synced) return;
      pending.add(payload.case_id);
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => { void flush(); }, 300);
    };
    window.addEventListener(EXECUTION_CASE_UPDATED_EVENT, onMaintained);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      window.removeEventListener(EXECUTION_CASE_UPDATED_EVENT, onMaintained);
    };
  }, [roundId]);

  useEffect(() => {
    const caseId = Number(searchParams.get('case_id'));
    if (!caseId || !cases.length) return;
    const targetIndex = cases.findIndex((item) => item.id === caseId);
    if (targetIndex >= 0) setIdx(targetIndex);
  }, [cases, searchParams]);

  const recordMap = useMemo(() => {
    const m: Record<string, any> = {};
    for (const r of recordsArr) {
      const key = `${r.case_id}:${r.endpoint_id ?? 0}`;
      if (!m[key] || r.id > m[key].id) m[key] = r;
    }
    return m;
  }, [recordsArr]);

  const stateMap = useMemo(() => {
    const m: Record<string, any> = {};
    for (const state of executionStates) m[`${state.case_id}:${state.endpoint_id ?? 0}`] = state;
    return m;
  }, [executionStates]);

  /** 同一用例按适用端拆成多条执行实例时，它们在列表里相邻且标题相同，需要显式标出端序号。 */
  const caseInstanceMap = useMemo(() => {
    const map = new Map<number, any[]>();
    for (const item of cases) {
      const list = map.get(item.id);
      if (list) list.push(item);
      else map.set(item.id, [item]);
    }
    return map;
  }, [cases]);

  const displayRecordMap = useMemo(() => Object.fromEntries(cases.map((item) => [item.key, {
    ...(recordMap[item.key] || {}),
    ...(stateMap[item.key] || {}),
    result: getExecutionResult(stateMap[item.key], recordMap[item.key]),
  }])), [cases, recordMap, stateMap]);

  useEffect(() => {
    if (!loadedRoundId || initialPositionedRoundId.current === loadedRoundId || !cases.length) return;
    const firstUnexecuted = cases.findIndex((item) => {
      return getExecutionResult(stateMap[item.key], recordMap[item.key]) === 'unexecuted';
    });
    setIdx(firstUnexecuted === -1 ? cases.length - 1 : firstUnexecuted);
    initialPositionedRoundId.current = loadedRoundId;
  }, [loadedRoundId, cases, recordMap, stateMap]);

  const caseItem = cases[idx];
  // 滚动位置属于上一条用例：切换后必须在绘制前归零，否则下一条会带着上一条的页尾位置打开
  const caseScrollRef = useRef<HTMLDivElement>(null);
  const noteScrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (caseScrollRef.current) caseScrollRef.current.scrollTop = 0;
    if (noteScrollRef.current) noteScrollRef.current.scrollTop = 0;
  }, [caseItem?.id]);
  const canEditCaseItem = Boolean(
    user
    && caseItem
    && (can(user, project, 'case.write')
      || String(caseItem.author || '').trim() === String(user.display_name || '').trim())
  );
  // 本轮任一实例已执行或已有记录时，服务端会拒绝同步快照；这里提前告知并禁用勾选
  const caseHasExecution = useMemo(() => {
    if (!caseItem) return false;
    if (recordsArr.some((recordRow) => Number(recordRow.case_id) === Number(caseItem.id))) return true;
    return (caseInstanceMap.get(caseItem.id) || []).some(
      (instance) => getExecutionResult(stateMap[instance.key], recordMap[instance.key]) !== 'unexecuted'
    );
  }, [caseItem, recordsArr, caseInstanceMap, stateMap, recordMap]);
  // 批量维护按用例去重（同一用例多个端实例只维护一次），并预先算出有执行记录的用例
  const batchSelectedCases = useMemo<BatchCaseItem[]>(() => {
    const seen = new Set<number>();
    const result: BatchCaseItem[] = [];
    for (const key of selectedBatch) {
      const item = cases.find((row) => row.key === key);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
    }
    return result;
  }, [selectedBatch, cases]);
  const batchExecutedCaseIds = useMemo(() => {
    const ids: number[] = [];
    for (const item of batchSelectedCases) {
      if (recordsArr.some((row) => Number(row.case_id) === Number(item.id))) {
        ids.push(item.id);
        continue;
      }
      const executed = (caseInstanceMap.get(item.id) || []).some(
        (instance) => getExecutionResult(stateMap[instance.key], recordMap[instance.key]) !== 'unexecuted'
      );
      if (executed) ids.push(item.id);
    }
    return ids;
  }, [batchSelectedCases, recordsArr, caseInstanceMap, stateMap, recordMap]);
  const instanceProgress = useMemo(() => {
    if (!caseItem) return null;
    const instances = caseInstanceMap.get(caseItem.id) || [];
    if (instances.length < 2) return null;
    const index = instances.findIndex((item) => item.key === caseItem.key);
    return index >= 0 ? { index: index + 1, total: instances.length } : null;
  }, [caseInstanceMap, caseItem]);
  const roundWritable = canWrite && round?.status === 'running';
  const caseHistory = useMemo(
    () => (caseItem ? historyRecords.filter((r) => r.case_id === caseItem.id).sort((a, b) => b.id - a.id) : []),
    [historyRecords, caseItem?.id]
  );
  const record = caseItem ? recordMap[caseItem.key] : null;
  const linkedDefectId = caseItem ? stateMap[caseItem.key]?.defect_id || record?.defect_id : undefined;
  const persistDraft = async (nextDraft = draftRef.current) => {
    if (!caseItem || !roundWritable) return;
    await saveExecutionDraft(roundId, caseItem.id, {
      note: composeNote(nextDraft),
      defect_url: nextDraft.defectUrl,
      actual_result: composeNote(nextDraft),
      attachments: nextDraft.attachmentTokens,
      defect_id: nextDraft.defectId || null,
    });
  };

  useEffect(() => {
    if (!caseItem) {
      setHistoryRecords([]);
      return;
    }
    let active = true;
    setHistoryRecords(recordsArr.filter((item) => item.case_id === caseItem.id && (item.endpoint_id ?? 0) === (caseItem.endpoint_id ?? 0)));
    // 专用的执行历史接口：只查记录，不触发用例详情里的需求知识库检索。
    // 新旧服务端兼容：旧进程没有这个按用例取历史的接口，失败时保留当前轮次记录即可，不弹全局错误。
    getCaseHistory(caseItem.id, caseItem.endpoint_id ?? 0)
      .then(({ data }) => {
        if (active) setHistoryRecords(Array.isArray(data) ? data : []);
      })
      .catch(() => {
// 即使跨版本历史请求失败，也要保留当前轮次的执行记录。
      });
    return () => { active = false; };
  }, [caseItem?.id, caseItem?.endpoint_id, recordsArr]);

  useEffect(() => {
    if (!caseItem || !roundWritable) return;
    enteredAt.current = Date.now();
    currentResult.current = stateMap[caseItem.key]?.result || record?.result || null;
    // 备注框只承载本次待提交的输入；历史执行证据通过下方执行历史查看，
    // 避免切换到已执行用例时把上一条执行记录回填成新的草稿。
    // 请求带活动标记：连续切换用例时旧响应不得覆盖新用例的草稿。
    let active = true;
    getExecutionDraft(roundId, caseItem.id).then(({ data }) => {
      if (!active) return;
      const draftRow = data || {};
      const tokens: string[] = Array.isArray(draftRow.attachments) ? draftRow.attachments : [];
      const { text, images } = splitNoteImages(draftRow.note || draftRow.actual_result || '');
      replaceDraft({
        note: text,
        defectUrl: draftRow.defect_url || '',
        attachmentTokens: tokens,
        // 草稿里附件令牌与图片按粘贴顺序一一对应，用于删除时同步解绑。
        images: images.map((img, index) => ({ ...img, token: tokens[index] })),
        defectId: Number(draftRow.defect_id) || undefined,
      });
      draftDirtyRef.current = Boolean(data);
      setSavedNote(!data);
      const draftDefectId = Number(draftRow.defect_id) || 0;
      if (draftDefectId && round?.project_id) {
        // 刷新后草稿只存了缺陷 ID，反查一次补全展示标签。
        getDefectById(round.project_id, draftDefectId).then(({ data: found }) => {
          if (!active) return;
          const defect = (found.rows || [])[0];
          if (defect) updateDraft({ defectLabel: `${defect.defect_no} · ${defect.title}` });
        }).catch(() => { /* 标签缺失时显示默认占位 */ });
      }
    }).catch(() => {
      if (!active) return;
      replaceDraft(EMPTY_DRAFT);
      draftDirtyRef.current = false;
      setSavedNote(true);
    });
    setNoteMode('edit');
    return () => { active = false; };
  }, [idx, caseItem?.id, caseItem?.endpoint_id, roundId]);

  const executedCount = useMemo(
    () => cases.filter((item) => getExecutionResult(stateMap[item.key], recordMap[item.key]) !== 'unexecuted').length,
    [cases, recordMap, stateMap]
  );
  const progress = cases.length ? Math.round((executedCount / cases.length) * 100) : 0;
  const executionCounts = useMemo(() => {
    const counts = { passed: 0, failed: 0, blocked: 0, skipped: 0 };
    cases.forEach((caseRow) => {
      const result = getExecutionResult(stateMap[caseRow.key], recordMap[caseRow.key]);
      if (result in counts) counts[result as keyof typeof counts] += 1;
    });
    return counts;
  }, [cases, recordMap, stateMap]);
  /** 执行范围口径：只受模块筛选驱动；搜索与执行状态筛选只是找用例的视图条件，不改变推进范围。 */
  const execScopeSet = useMemo(() => new Set(caseListModules), [caseListModules]);
  const execScopeActive = caseListModules.length > 0;
  const execScopeCases = useMemo(
    () => (execScopeActive ? cases.filter((item) => execScopeSet.has(caseModulePath(item))) : cases),
    [cases, execScopeActive, execScopeSet]
  );
  const moduleOptions = useMemo(() => {
    const paths = new Set<string>();
    let hasUncategorized = false;
    for (const item of cases) {
      const path = caseModulePath(item);
      if (path) paths.add(path);
      else hasUncategorized = true;
    }
    const options = [...paths].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')).map((path) => ({ value: path, label: path }));
    if (hasUncategorized) options.push({ value: '', label: '未分类' });
    return options;
  }, [cases]);
  /** 范围内上/下一条：从指定位置向后/向前找第一条范围内实例；-1 = 已到边界。 */
  const findPrevInScope = (from: number) => {
    for (let i = from - 1; i >= 0; i--) {
      if (!execScopeActive || execScopeSet.has(caseModulePath(cases[i]))) return i;
    }
    return -1;
  };
  const findNextInScope = (from: number) => {
    for (let i = from + 1; i < cases.length; i++) {
      if (!execScopeActive || execScopeSet.has(caseModulePath(cases[i]))) return i;
    }
    return -1;
  };
  const scopeModulesLabel = useMemo(() => {
    const labels = caseListModules.map((path) => path || '未分类');
    if (labels.length <= 1) return labels[0] || '';
    return `${labels[0]} 等 ${labels.length} 个模块`;
  }, [caseListModules]);
  const currentInScope = !caseItem || !execScopeActive || execScopeSet.has(caseModulePath(caseItem));
  const scopePosition = useMemo(() => {
    if (!execScopeActive || !caseItem || !execScopeSet.has(caseModulePath(caseItem))) return null;
    const index = execScopeCases.findIndex((item) => item.key === caseItem.key);
    return index >= 0 ? { index: index + 1, total: execScopeCases.length } : null;
  }, [execScopeActive, caseItem, execScopeCases, execScopeSet]);

  const filteredDrawerCases = useMemo(() => {
    const keyword = caseListKeyword.trim().toLocaleLowerCase();
    return execScopeCases.filter((item) => {
      const result = getExecutionResult(stateMap[item.key], recordMap[item.key]);
      if (caseListResult && result !== caseListResult) return false;
      if (!keyword) return true;
      return [item.title, item.external_id, item.endpoint_name, item.module1_name, item.module2_name, item.module3_name]
        .filter(Boolean)
        .some((value) => String(value).toLocaleLowerCase().includes(keyword));
    });
  }, [execScopeCases, caseListKeyword, caseListResult, recordMap, stateMap]);

  return {
    roundId,
    message,
    modal,
    user,
    project,
    canWrite,
    round,
    loadFailed,
    version,
    cases,
    setCases,
    recordsArr,
    setRecordsArr,
    executionStates,
    setExecutionStates,
    historyRecords,
    selectedHistoryRecord,
    setSelectedHistoryRecord,
    loadedRoundId,
    idx,
    setIdx,
    draft,
    savedNote,
    setSavedNote,
    drawerOpen,
    setDrawerOpen,
    maintainOpen,
    setMaintainOpen,
    batchMaintainOpen,
    setBatchMaintainOpen,
    collabOpen,
    setCollabOpen,
    saving,
    setSaving,
    submittingResult,
    setSubmittingResult,
    noteMode,
    setNoteMode,
    defectOptions,
    setDefectOptions,
    defectSearchTimer,
    selectedBatch,
    setSelectedBatch,
    caseListKeyword,
    setCaseListKeyword,
    caseListResult,
    setCaseListResult,
    caseListModules,
    setCaseListModules,
    backfillDrafts,
    setBackfillDrafts,
    backfillBusyId,
    setBackfillBusyId,
    backfillBulkBusy,
    setBackfillBulkBusy,
    enteredAt,
    currentResult,
    draftRef,
    draftDirtyRef,
    savingRef,
    draftSaveTimerRef,
    initialPositionedRoundId,
    replaceDraft,
    updateDraft,
    load,
    recordMap,
    stateMap,
    caseInstanceMap,
    displayRecordMap,
    caseItem,
    caseScrollRef,
    noteScrollRef,
    canEditCaseItem,
    caseHasExecution,
    batchSelectedCases,
    batchExecutedCaseIds,
    instanceProgress,
    roundWritable,
    caseHistory,
    record,
    linkedDefectId,
    persistDraft,
    executedCount,
    progress,
    executionCounts,
    execScopeSet,
    execScopeActive,
    execScopeCases,
    moduleOptions,
    findPrevInScope,
    findNextInScope,
    scopeModulesLabel,
    currentInScope,
    scopePosition,
    filteredDrawerCases,
  };
}

export type ExecutionWorkbenchModel = ReturnType<typeof useExecutionWorkbench>;
