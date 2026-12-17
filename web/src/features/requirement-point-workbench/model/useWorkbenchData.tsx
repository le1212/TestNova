/** 测试点工作台：状态、作用域派生与数据子集。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp } from 'antd';
import { useStore } from '../../../entities/session';
import { cancelGenerationTask, consumeExtractionTask, consumeGenerationTask, readLatestExtractionTask, readProjectModules, setWorkbenchUnsaved } from '../../../entities/requirement';
import { readTestPointReview, readTestPoints, readWorkbenchPrototypeLinks } from '../api/workbench';
import type { CaseGenerationTaskView, CasePrecheck, GeneratedCase, PersistedTestPointReview, TestPoint } from '../../../entities/requirement';
import type { ModuleNode } from '../../../shared/api/client';
import type { VirtualListHandle } from '../../../shared/ui';
import { toTestPoint, type GenStage, type TestPointWorkbenchDrawerProps, type WorkbenchListItem, type ProtoTaskPoint, type WorkbenchProtoLink, type WorkbenchScopeType } from './workbenchShared';

export function useWorkbenchData(props: TestPointWorkbenchDrawerProps) {
  const { open, docId, docEndpointId, docEndpointName, docRawContent, points, scope, caseTaskId, onCaseTaskHandled, onCasesImported, onClose } = props;
  const { project } = useStore();
  const { message, modal } = AntApp.useApp();
  const [tpList, setTpList] = useState<TestPoint[]>([]);
  const [tpLoading, setTpLoading] = useState(false);
  const [tpExtracting, setTpExtracting] = useState(false);
  const [protoExtracting, setProtoExtracting] = useState(false);
  /** 该文档的画板绑定（打开时拉一次）：「从原型提取」入口的可用性与分组依据 */
  const [protoLinks, setProtoLinks] = useState<WorkbenchProtoLink[]>([]);
  const [tpSaving, setTpSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [reviewInfo, setReviewInfo] = useState<PersistedTestPointReview | null>(null);
  const [tpReviewing, setTpReviewing] = useState(false);
  /** 覆盖对账弹窗（原文逐段 ↔ 已保存测试点），结果缓存按内容哈希失效 */
  const [auditOpen, setAuditOpen] = useState(false);
  const [genCases, setGenCases] = useState<GeneratedCase[]>([]);
  // 项目模块树：复核界面覆写模块归属的数据源
  const [modules, setModules] = useState<ModuleNode[]>([]);
  /** 生成结果复核勾选：默认跳过疑似重复，导入只提交勾选项 */
  const [genSelected, setGenSelected] = useState<Set<number>>(new Set());
  /** 本次生成覆盖的需求点 id：用于逐点覆盖率展示 */
  const [genCoveragePointIds, setGenCoveragePointIds] = useState<number[]>([]);
  /** 测试点级覆盖：index 对齐本次提交的测试点列表，用于暴露“需求点已覆盖但测试点没覆盖”的缺口 */
  const [genTestPointCoverage, setGenTestPointCoverage] = useState<CaseGenerationTaskView['test_point_coverage']>(undefined);
  /** 覆盖率统计快照：用户删除/编辑导入草稿不影响「本次生成了哪些点」 */
  const [genCoverageCases, setGenCoverageCases] = useState<GeneratedCase[]>([]);
  const [genRetrying, setGenRetrying] = useState(false);
  /** 生成环节状态与草稿解耦：草稿导入后即清空、「沿用已有用例」路径从未产生草稿，由其反推会让步骤条退回「AI 评审」 */
  const [genStage, setGenStage] = useState<GenStage>({ phase: 'idle' });
  const [genLoading, setGenLoading] = useState(false);
  const [genImporting, setGenImporting] = useState(false);
  const [genTaskId, setGenTaskId] = useState<number | null>(null);
  const [genTaskResultId, setGenTaskResultId] = useState<number | null>(null);
  const [genProgress, setGenProgress] = useState<{ done: number; total: number; cases: number } | null>(null);
  const [precheck, setPrecheck] = useState<CasePrecheck | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  /** 展开测试点设计详情的行下标：行列表变化时按 index 收起，避免错位展开 */
  const [expandedRows, setExpandedRows] = useState<Set<number>>(new Set());
  const [scopeType, setScopeType] = useState<WorkbenchScopeType>(scope.type);
  /** 测试点列表的滚动容器（tpw-body）：传给虚拟列表，列表本身不产生第二层滚动条 */
  const [listScroller, setListScroller] = useState<HTMLDivElement | null>(null);
  const [tpTaskId, setTpTaskId] = useState<number | null>(null);
  const [tpProgress, setTpProgress] = useState<{ done: number; total: number } | null>(null);
  const [extractionFailures, setExtractionFailures] = useState<string[]>([]);
  const [protoTaskId, setProtoTaskId] = useState<number | null>(null);
  const listRef = useRef<VirtualListHandle>(null);
  const startTaskPollingRef = useRef<any>(() => {});
  const stopTaskPollingRef = useRef<any>(() => {});
  const mergeTaskPointsRef = useRef<any>(() => {});
  const mergeProtoPointsRef = useRef<any>(() => {});
  const listItemsRef = useRef<WorkbenchListItem[]>([]);
  const tpListRef = useRef(tpList);
  tpListRef.current = tpList;
  const pointsRef = useRef(points);
  pointsRef.current = points;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  /** 当前展示的生成草稿对应的任务 id：测试点变化/重新生成/切换范围时用于作废旧结果 */
  const genTaskResultIdRef = useRef<number | null>(null);
  /** 正在生成的任务 id（同步 state，供 markDirty 这类不用重渲染的回调读取） */
  const genTaskIdRef = useRef<number | null>(null);
  /** 已被测试点编辑作废的任务：结果回包时直接丢弃并消费，避免旧用例重新出现 */
  const discardGenTaskIdsRef = useRef<Set<number>>(new Set());

  // 未保存标记供通知深链在切换文档/项目前拦截，避免抽屉被重置后编辑无提示丢失
  useEffect(() => {
    setWorkbenchUnsaved(open && dirty);
    return () => setWorkbenchUnsaved(false);
  }, [open, dirty]);

  // 模块树加载（覆写入口数据源）：失败静默，入口不展示
  const projectKey = project?.id ?? null;
  useEffect(() => {
    if (!open || !projectKey) return;
    readProjectModules(projectKey).then((r) => setModules(r.data || [])).catch(() => undefined);
  }, [open, projectKey]);

  /** 作废当前生成草稿：测试点/归属变化后旧结果不再有效；任务一并取消或消费，避免重新打开又冒出来 */
  const invalidateGenDraft = useCallback((notice: string) => {
    setGenCases([]);
    setGenSelected(new Set());
    setGenCoveragePointIds([]);
    setGenCoverageCases([]);
    setGenTestPointCoverage(undefined);
    setPrecheck(null);
    setGenStage((prev) => (prev.phase === 'running' ? prev : { phase: 'idle' }));
    const runningTaskId = genTaskIdRef.current;
    const staleTaskId = genTaskResultIdRef.current;
    if (runningTaskId) {
      discardGenTaskIdsRef.current.add(runningTaskId);
      cancelGenerationTask(runningTaskId).catch(() => {});
    }
    if (staleTaskId) {
      discardGenTaskIdsRef.current.add(staleTaskId);
      genTaskResultIdRef.current = null;
      setGenTaskResultId(null);
      consumeGenerationTask(staleTaskId, true)
        .catch(() => message.warning('旧生成结果标记失败，重新打开工作台可能再次显示该草稿'));
    }
    if ((runningTaskId || staleTaskId) && notice) message.info(notice);
  }, [message]);

  /** 测试点内容变更：回到「核对归属并保存」阶段，生成环节随之作废（流程重新开始）。 */
  const markDirty = useCallback(() => {
    setDirty(true);
    setGenStage({ phase: 'idle' });
    invalidateGenDraft('测试点已修改，之前生成的用例已作废，请重新生成');
  }, [invalidateGenDraft]);

  /* ---------- 作用域：把"对哪些需求点下手"变成可读的显式选项 ---------- */
  // 零覆盖默认范围按点级专项用例判定（E2E 不计入），与需求页覆盖口径一致
  const uncoveredIds = useMemo(() => points.filter((p) => !(p.point_case_count || 0)).map((p) => p.id), [points]);
  const missingIds = useMemo(() => points.filter((p) => !(p.test_point_count || 0)).map((p) => p.id), [points]);
  /** 测试点级缺口：需求点覆盖统计会把“同一需求点下 1/20 个测试点有用例”算成已覆盖，这里单独暴露。 */
  const genTestPointUncovered = useMemo(
    () => (genTestPointCoverage || []).filter((item) => item.cases === 0),
    [genTestPointCoverage]
  );
  const scopePoint = scope.type === 'point' ? points.find((p) => p.id === scope.pointId) : undefined;

  /* ---------- 数据作用域：从需求点行打开时只管理该点的测试点（与展开行「关联用例」同口径）；
     其余提取范围仍按整份文档载入。保存走文档级 replace，基线里其他需求点的行原样并回防误删 ---------- */
  const scopedPointId = scope.type === 'point' && scope.pointId ? scope.pointId : null;
  /** 当前提取范围（异步回调里读 ref，避免拿到切换前的过期闭包） */
  const scopeMatchRef = useRef({ scopeType, scopedPointId, selectedIds: scope.selectedIds || [] });
  scopeMatchRef.current = { scopeType, scopedPointId, selectedIds: scope.selectedIds || [] };
  /** 生成任务是否属于当前工作台范围：按某个需求点生成的旧结果不能显示到其他需求点/勾选范围里 */
  const taskMatchesCurrentScope = useCallback((task: CaseGenerationTaskView): boolean => {
    const current = scopeMatchRef.current;
    const taskPointIds = [...new Set((task.scope_point_ids || [])
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id) && id > 0))];
    if (current.scopeType === 'point') {
      return current.scopedPointId != null && taskPointIds.length > 0 && taskPointIds.every((id) => id === current.scopedPointId);
    }
    if (current.scopeType === 'selected') {
      const selected = new Set(current.selectedIds);
      return selected.size > 0 && taskPointIds.length > 0 && taskPointIds.every((id) => selected.has(id));
    }
    // 文档级范围（全部/未覆盖/无测试点）沿用按文档恢复的行为
    return true;
  }, []);
  const scopedPointRef = useRef<number | null>(null);
  scopedPointRef.current = scopedPointId;
  const scopePointRef = useRef<{ id: number; title: string } | null>(null);
  scopePointRef.current = scopePoint ? { id: scopePoint.id, title: scopePoint.title } : null;
  const docBaselineRef = useRef<TestPoint[]>([]);
  const dataScopeKey = scopedPointId != null ? `p${scopedPointId}` : 'doc';

  useEffect(() => {
    if (!open) return;
    setScopeType(scope.type);
  }, [open, scope.type, scope.pointId]);

  const scopePointIds = useMemo(() => {
    if (scopeType === 'uncovered') return uncoveredIds;
    if (scopeType === 'missing') return missingIds;
    if (scopeType === 'selected') return scope.selectedIds || [];
    if (scopeType === 'point') return scope.pointId ? [scope.pointId] : [];
    return points.map((p) => p.id);
  }, [scopeType, uncoveredIds, missingIds, scope.selectedIds, scope.pointId, points]);

  const scopeOptions = useMemo(() => {
    const options = [
      { value: 'uncovered', label: `仅未覆盖（${uncoveredIds.length}）` },
      { value: 'missing', label: `无测试点（${missingIds.length}）` },
      { value: 'all', label: `全部需求点（${points.length}）` },
      { value: 'selected', label: `表格勾选（${(scope.selectedIds || []).length}）`, disabled: !(scope.selectedIds || []).length },
    ];
    if (scopePoint) options.unshift({ value: 'point', label: `指定需求点：${scopePoint.title}` });
    return options;
  }, [uncoveredIds.length, missingIds.length, points.length, scope.selectedIds, scopePoint]);

  /* ---------- 数据子集：「表格勾选/仅未覆盖/无测试点」只显示范围内需求点的测试点，让提取范围与所见一致；
     未归类行始终可见（漏归属的行要能改挂回来），「显示整份文档」开关临时放开。
     裁剪只在展示层：保存仍走文档级 replace，范围外的基线行原样并回防误删 ---------- */
  const scopeIdsFor = (type: WorkbenchScopeType): number[] => {
    if (type === 'uncovered') return uncoveredIds;
    if (type === 'missing') return missingIds;
    if (type === 'selected') return scope.selectedIds || [];
    if (type === 'point') return scope.pointId ? [scope.pointId] : [];
    return points.map((p) => p.id);
  };
  const [showWholeDoc, setShowWholeDoc] = useState(false);
  const subsetIds = useMemo(() => {
    if (scopeType === 'all' || scopeType === 'point') return null;
    return new Set(scopePointIds);
  }, [scopeType, scopePointIds]);
  const subsetIdsRef = useRef<Set<number> | null>(null);
  subsetIdsRef.current = subsetIds;
  const showWholeDocRef = useRef(false);
  showWholeDocRef.current = showWholeDoc;

  const sliceRowsByScope = useCallback((rows: TestPoint[], type: WorkbenchScopeType): TestPoint[] => {
    const scoped = type === 'point' && scopedPointRef.current != null ? scopedPointRef.current : null;
    if (scoped != null) return rows.filter((row) => row.requirement_point_id === scoped);
    const ids = type === 'all' ? null : new Set(scopeIdsFor(type));
    if (!ids || showWholeDocRef.current) return rows;
    return rows.filter((row) => row.requirement_point_id == null || ids.has(row.requirement_point_id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 某个范围选项对应的可见行集合标识；变化即列表内容会换血，未保存时切换必须拦截 */
  const subsetKeyOf = useCallback(
    (type: WorkbenchScopeType) => {
      if (type === 'point') return scopedPointId != null ? `p${scopedPointId}` : 'doc';
      if (type === 'all') return 'doc';
      return `f${[...scopeIdsFor(type)].sort((a, b) => a - b).join(',')}`;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopedPointId, points]
  );

  /** 载入/切范围时按哪个范围选项裁剪：state 在 effect 里同步，闭包里读 ref 防过期 */
  const scopeTypeRef = useRef<WorkbenchScopeType>(scope.type);
  scopeTypeRef.current = scopeType;
  /** 已合并进列表、等待「保存成功」或「显式丢弃」后才消费的提取任务 id；提前消费会让丢失的结果无法恢复 */
  const pendingConsumeIdsRef = useRef<Set<number>>(new Set());

  const consumeTasks = useCallback((ids: number[]) => {
    for (const id of ids) consumeExtractionTask(id).catch(() => {});
  }, []);

  useEffect(() => {
    setTpList([]);
    setReviewInfo(null);
    setGenCases([]);
    setGenStage({ phase: 'idle' });
    setPrecheck(null);
    genTaskResultIdRef.current = null;
    setGenTaskResultId(null);
    setSelected(new Set());
    setDirty(false);
    setShowWholeDoc(false);
    pendingConsumeIdsRef.current.clear();
    docBaselineRef.current = [];
    setTpProgress(null);
    setExtractionFailures([]);
    if (!open || !docId || !project) return;
    setTpLoading(true);
    Promise.all([
      readTestPoints(project.id, docId),
      readTestPointReview(docId),
      readLatestExtractionTask(docId).catch(() => ({ data: { task: null } })),
    ])
      .then(([pointsRes, reviewRes, taskRes]) => {
        const allRows = pointsRes.data.map(toTestPoint);
        docBaselineRef.current = allRows;
        // 按打开范围裁剪展示：指定点只看该点；勾选/未覆盖/无测试点只看范围内（未归类行保留）；全部看整表。
        // 范围外的行留在基线里，保存时原样并回
        const scopedId = scopedPointRef.current;
        setTpList(sliceRowsByScope(allRows, scopeTypeRef.current));
        listRef.current?.scrollToTop();
        setReviewInfo(reviewRes.data);
        // 恢复后台任务状态：运行中继续轮询；已结束且未消费的结果载入（避免关闭抽屉后丢结果）。
        // 指定需求点打开时只恢复针对该点的任务，其他范围的结果留给对应范围的工作台载入。
        // 组件跨开关持有状态：无论是否命中任务，先把上一次会话遗留的运行态收敛掉
        const task = taskRes.data.task;
        const isProtoTask = task?.kind === 'proto_points';
        const taskScopeIds = task?.scope_point_ids || [];
        const taskInScope = Boolean(task) && (isProtoTask || scopedId == null || (taskScopeIds.length === 1 && taskScopeIds[0] === scopedId));
        if (task && taskInScope && task.status === 'running') {
          if (isProtoTask) {
            setProtoTaskId(task.id);
            setProtoExtracting(true);
          } else {
            setTpTaskId(task.id);
            setTpExtracting(true);
            setTpProgress(task.progress ?? null);
          }
          startTaskPollingRef.current(task.id, isProtoTask ? 'proto' : 'points');
        } else {
          // 终态任务：组件不随抽屉卸载，必须在此收敛运行态，否则操作栏永远停在「后台提取中」
          if (task && taskInScope && !task.consumed) {
            if (task.status === 'succeeded' && Array.isArray(task.points)) {
              if (isProtoTask) mergeProtoPointsRef.current(task.points as unknown as ProtoTaskPoint[], task.failures || []);
              else mergeTaskPointsRef.current(task.points, task.failures || [], task.scope_point_ids || []);
              // 结果已合并但尚未落库：保存成功或显式丢弃时才消费，中途关闭抽屉结果不丢
              pendingConsumeIdsRef.current.add(task.id);
            } else if (task.status === 'failed') {
              message.warning(`上次后台提取任务失败：${task.error || '未知原因'}`, 6);
              consumeTasks([task.id]);
            }
          }
          setTpTaskId(null);
          setTpExtracting(false);
          setTpProgress(null);
          setProtoTaskId(null);
          setProtoExtracting(false);
        }
      })
      .finally(() => setTpLoading(false));
    // 打开抽屉/切换文档/数据作用域在「点↔文档」间切换时重载；文档内的提取范围切换不重新拉取
    return () => stopTaskPollingRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, docId, project?.id, dataScopeKey]);

  useEffect(() => {
    if (!open || !docId) {
      setProtoLinks([]);
      return;
    }
    let alive = true;
    readWorkbenchPrototypeLinks(docId)
      .then(({ data }) => { if (alive) setProtoLinks(data); })
      .catch(() => { if (alive) setProtoLinks([]); });
    return () => { alive = false; };
  }, [open, docId]);

  /** 可提取画板数（有图未漂移绑定）：入口按钮的可用性依据 */
  const protoBoardCount = useMemo(() => new Set(protoLinks.filter((l) => l.board_id && !l.drifted && l.image_url).map((l) => l.board_id)).size, [protoLinks]);
  /** 画板 id → 名称（行内溯源标的 tooltip 用） */
  const protoBoardNames = useMemo(() => new Map(protoLinks.filter((l) => l.board_id).map((l) => [l.board_id as number, l.board_name])), [protoLinks]);

  const markReviewStale = useCallback(() => setReviewInfo((prev) => (prev?.review ? { ...prev, stale: true } : prev)), []);


  return {
    tpList, setTpList, tpLoading, setTpLoading, tpExtracting, setTpExtracting, protoExtracting, setProtoExtracting, protoLinks, setProtoLinks, tpSaving, setTpSaving, dirty, setDirty, reviewInfo, setReviewInfo, tpReviewing, setTpReviewing, auditOpen, setAuditOpen, genCases, setGenCases, modules, setModules, genSelected, setGenSelected, genCoveragePointIds, setGenCoveragePointIds, genTestPointCoverage, setGenTestPointCoverage, genCoverageCases, setGenCoverageCases, genRetrying, setGenRetrying, genStage, setGenStage, genLoading, setGenLoading, genImporting, setGenImporting, genTaskId, setGenTaskId, genTaskResultId, setGenTaskResultId, genProgress, setGenProgress, precheck, setPrecheck, selected, setSelected, expandedRows, setExpandedRows, scopeType, setScopeType, listScroller, setListScroller, showWholeDoc, setShowWholeDoc, listRef, listItemsRef, tpListRef, pointsRef, dirtyRef, genTaskResultIdRef, genTaskIdRef, discardGenTaskIdsRef, projectKey, invalidateGenDraft, markDirty, uncoveredIds, missingIds, genTestPointUncovered, scopePoint, scopedPointId, scopeMatchRef, taskMatchesCurrentScope, scopedPointRef, scopePointRef, docBaselineRef, dataScopeKey, scopePointIds, scopeOptions, scopeIdsFor, subsetIds, subsetIdsRef, showWholeDocRef, sliceRowsByScope, subsetKeyOf, scopeTypeRef, pendingConsumeIdsRef, consumeTasks, protoBoardCount, protoBoardNames, markReviewStale,
    project, message, modal, open, docId, docEndpointId, docEndpointName, docRawContent, points, scope, caseTaskId, onCaseTaskHandled, onCasesImported, onClose, tpTaskId, setTpTaskId, tpProgress, setTpProgress, extractionFailures, setExtractionFailures, protoTaskId, setProtoTaskId, startTaskPollingRef, stopTaskPollingRef, mergeTaskPointsRef, mergeProtoPointsRef,
  };
}
