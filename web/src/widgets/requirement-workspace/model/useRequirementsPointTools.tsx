/** 需求管理页：行内追溯展开、需求点详情抽屉、测试点工作台入口。 */
import { useCallback, useEffect, useMemo } from 'react';
import { listPointCaseRows, listPointComments, readLatestExtractionTask, readPointAiAnalysis, readPointPolish, runPointAiAnalysis, runPointPolish as runPointPolishRequest, applyPointPolish as applyPointPolishRequest, hasUnsavedWorkbench } from '../../../entities/requirement';
import { listTestPoints } from '../api/requirements';
import type { RequirementPoint } from '../../../entities/requirement';
import type { WorkbenchScope } from '../../../features/requirement-point-workbench';
import type { useRequirementsCore } from './useRequirementsCore';

export function useRequirementsPointTools(core: ReturnType<typeof useRequirementsCore>) {
  const {
    project,
    message,
    searchParams,
    setSearchParams,
    docs,
    docId,
    setDocId,
    points,
    expandedPointIds,
    setExpandedPointIds,
    expandCache,
    setExpandCache,
    setExpandLoading,
    workbenchOpen,
    setWorkbenchOpen,
    setWorkbenchCaseTaskId,
    setWorkbenchScope,
    setBatchGenOpen,
    setBatchGenTaskId,
    commentOpen,
    setCommentOpen,
    commentPoint,
    setCommentPoint,
    pointCases,
    setPointCases,
    setComments,
    setCommentText,
    setPointTestPoints,
    setPointAnalysis,
    setPointAnalysisLoading,
    pointPolish,
    setPointPolish,
    setPointPolishLoading,
    setPolishApplying,
    casePickerPoint,
    setCasePickerPoint,
    setScenarioOpen,
    focusedPointKey,
    expandCacheRef,
    loadDocs,
    loadPoints,
    loadQuality,
  } = core;
  /* ---------- 行内展开：就地补齐「需求点 → 测试点 → 用例」追溯链 ---------- */
  const loadExpandDetail = useCallback(async (point: RequirementPoint) => {
    if (!project) return;
    setExpandLoading((prev) => ({ ...prev, [point.id]: true }));
    try {
      const [{ data: cases }, { data: testPoints }] = await Promise.all([
        listPointCaseRows(point.id),
        // /testpoints 服务端按 project_id 过滤，缺参会静默返回空列表，必须带上
        listTestPoints(project.id, point.requirement_id, point.id),
      ]);
      setExpandCache((prev) => ({ ...prev, [point.id]: { cases, testPoints } }));
    } finally {
      setExpandLoading((prev) => ({ ...prev, [point.id]: false }));
    }
  }, [project]);

  const handleExpandPoint = useCallback((point: RequirementPoint, expanded: boolean) => {
    setExpandedPointIds((prev) => (expanded ? [...prev, point.id] : prev.filter((key) => key !== point.id)));
    if (expanded && !expandCacheRef.current[point.id]) void loadExpandDetail(point);
  }, [loadExpandDetail]);

  /** 覆盖口径变化后刷新展开行：展开中的行立即重拉，收起的行清缓存等下次展开再取（避免陈旧缓存顶掉新数据） */
  const refreshExpanded = useCallback(() => {
    setExpandCache({});
    expandedPointIds.forEach((key) => {
      const point = points.find((p) => p.id === key);
      if (point) void loadExpandDetail(point);
    });
  }, [expandedPointIds, points, loadExpandDetail]);

  /* ---------- 需求点详情抽屉：数据加载与同步（首开 / 工作台关闭 / 列表刷新共用） ---------- */
  /** 首开与刷新共用：三个明细接口 + 预载已完成的 AI 深度分析与润色缓存（GET 只读不触发生成，失败不影响抽屉打开） */
  const loadPointDetail = useCallback(async (p: RequirementPoint) => {
    const [{ data: cmts }, { data: cs }, { data: tps }, analysis, polish] = await Promise.all([
      listPointComments(p.id),
      listPointCaseRows(p.id),
      listTestPoints(project?.id, p.requirement_id, p.id),
      readPointAiAnalysis(p.requirement_id, p.id).catch(() => null),
      readPointPolish(p.requirement_id, p.id).catch(() => null),
    ]);
    setComments(cmts);
    setPointCases(cs);
    setPointTestPoints(tps);
    // 关联用例变化后同步抽屉头部的覆盖计数，避免列表已刷新而抽屉标签仍是旧值
    setCommentPoint((previous) => (previous && previous.id === p.id ? { ...previous, case_count: cs.length } : previous));
    if (analysis?.data?.exists && analysis.data.analysis) setPointAnalysis(analysis.data.analysis);
    if (polish?.data?.data?.exists && polish.data.data.polish) setPointPolish(polish.data.data.polish);
  }, [project]);

  /** 测试点工作台关闭后同步抽屉：测试点与关联用例都可能在工作台里被改过，不重拉会留下陈旧列表与计数 */
  const refreshPointDetail = useCallback(() => {
    if (!commentOpen || !commentPoint) return;
    void loadPointDetail(commentPoint);
  }, [commentOpen, commentPoint, loadPointDetail]);

  /* ---------- 从用例库关联用例 ---------- */
  /** 关联成功后同步三处视图：展开行缓存、需求点列表与覆盖计数、详情抽屉 */
  const handleCasesLinked = useCallback(() => {
    refreshExpanded();
    void loadPoints();
    void loadDocs();
    refreshPointDetail();
  }, [refreshExpanded, loadPoints, loadDocs, refreshPointDetail]);

  const openCasePicker = useCallback((point: RequirementPoint) => setCasePickerPoint(point), []);

  /** 目标点已关联用例的即时快照：抽屉打开时取详情数据，否则取展开行缓存；服务端回读会覆盖为权威值 */
  const casePickerTargetIds = useMemo(() => {
    if (!casePickerPoint) return [];
    if (commentOpen && commentPoint?.id === casePickerPoint.id) return pointCases.map((item) => item.id);
    return (expandCache[casePickerPoint.id]?.cases || []).map((item) => item.id);
  }, [casePickerPoint, commentOpen, commentPoint, pointCases, expandCache]);

  /* ---------- 测试点工作台 ---------- */
  const openWorkbench = useCallback((scope: WorkbenchScope) => {
    setWorkbenchScope(scope);
    setWorkbenchOpen(true);
  }, []);

  const openPointWorkbench = useCallback((point: RequirementPoint) => {
    openWorkbench({ type: 'point', pointId: point.id });
  }, [openWorkbench]);

  const closeWorkbench = useCallback(() => {
    setWorkbenchOpen(false);
    // 工作台内的保存/删除/归属调整都会改展开行内容与需求点计数：关闭即刷新，保证面板同步
    refreshExpanded();
    loadPoints();
    refreshPointDetail();
  }, [refreshExpanded, loadPoints, refreshPointDetail]);

  /* ---------- 需求点详情抽屉（描述 + 测试点 + 关联用例 + 留言澄清 + AI 深度分析） ---------- */
  const openPointDetail = useCallback(async (p: RequirementPoint) => {
    setCommentPoint(p);
    setCommentOpen(true);
    setCommentText('');
    setPointTestPoints([]);
    setPointAnalysis(null);
    setPointPolish(null);
    await loadPointDetail(p);
  }, [loadPointDetail]);

  /** 抽屉里的「提取测试点」：按当前需求点范围打开工作台，由用户在工作台里手动发起提取，结果归属到该需求点 */
  const extractPointTestPoints = useCallback(() => {
    if (!commentPoint) return;
    openPointWorkbench(commentPoint);
  }, [commentPoint, openPointWorkbench]);

  const runPointAnalysis = async (force = false) => {
    if (!commentPoint) return;
    setPointAnalysisLoading(true);
    try {
      const { data } = await runPointAiAnalysis(commentPoint.requirement_id, commentPoint.id, force);
      setPointAnalysis(data.analysis);
    } finally {
      setPointAnalysisLoading(false);
    }
  };

  /* ---------- AI 润色（资深产品经理视角，仅手动创建的文档）：生成建议 → 预览 → 采用/放弃 ---------- */
  const runPointPolish = async (force = false) => {
    if (!commentPoint) return;
    setPointPolishLoading(true);
    try {
      const response = await runPointPolishRequest(commentPoint.requirement_id, commentPoint.id, force);
      setPointPolish(response.data.data.polish);
    } finally {
      setPointPolishLoading(false);
    }
  };

  /**
   * 采用润色稿：走专用的最小写路径只更新描述（标题等锚点字段不动），
   * 成功后放弃建议并重拉需求点（loadPoints 会同步抽屉里的描述快照）、体检与文档列表。
   */
  const applyPointPolish = async () => {
    if (!commentPoint || !pointPolish?.description) return;
    setPolishApplying(true);
    try {
      await applyPointPolishRequest(commentPoint.requirement_id, commentPoint.id, pointPolish.description);
      message.success('已采用润色描述');
      setPointPolish(null);
      await loadPoints();
      loadQuality();
      loadDocs();
    } finally {
      setPolishApplying(false);
    }
  };

  const discardPointPolish = useCallback(() => setPointPolish(null), []);

  useEffect(() => {
    const pointId = Number(searchParams.get('point_id'));
    if (!pointId || !docId || !points.length) return;
    const target = points.find((point) => point.id === pointId);
    const key = `${docId}-${pointId}`;
    if (!target || focusedPointKey.current === key) return;
    focusedPointKey.current = key;
    void openPointDetail(target);
  }, [points, docId, searchParams]);

  // 通知深链：页面已挂载时通知携带的 requirement_id 也要切换文档（loadDocs 只在项目切换/冷加载时运行）
  useEffect(() => {
    const requestedId = Number(searchParams.get('requirement_id'));
    if (!requestedId || requestedId === docId) return;
    // 工作台有未保存编辑时禁止外部深链切文档：切文档会重置抽屉数据
    if (hasUnsavedWorkbench()) {
      message.warning('请先保存并关闭当前测试点工作台');
      setSearchParams({}, { replace: true });
      return;
    }
    if (!docs.some((d) => d.id === requestedId)) return;
    setDocId(requestedId);
  }, [searchParams, docs, docId, message, setSearchParams]);

  // 提取任务通知深链：/requirements?requirement_id=x&extract_task=1 定位文档并打开测试点工作台（未消费的后台结果由工作台自行载入）
  useEffect(() => {
    const requestedId = Number(searchParams.get('requirement_id'));
    if (searchParams.get('extract_task') !== '1' || !docId) return;
    // 等文档选择切换到通知指定的文档后再打开工作台，避免按旧文档打开
    if (requestedId && requestedId !== docId) return;
    setSearchParams({}, { replace: true });
    (async () => {
      // 按最近一次提取任务圈定的需求点作用域打开（单点→指定点，多点→点集），而不是无差别「全部」
      let scope: WorkbenchScope = { type: 'all' };
      try {
        const { data } = await readLatestExtractionTask(docId);
        const ids = (data.task?.scope_point_ids || []).map(Number).filter(Boolean);
        if (ids.length === 1) scope = { type: 'point', pointId: ids[0] };
        else if (ids.length > 1) scope = { type: 'selected', selectedIds: ids };
      } catch {
        // 取不到任务时保持「全部」
      }
      openWorkbench(scope);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, docId]);

  // 用例生成任务通知深链：/requirements?requirement_id=x&case_task=id 定位文档并打开工作台，由工作台按任务 id 恢复
  useEffect(() => {
    const requestedId = Number(searchParams.get('requirement_id'));
    const taskId = Number(searchParams.get('case_task'));
    if (!taskId || !docId) return;
    if (requestedId && requestedId !== docId) return;
    setSearchParams(requestedId ? { requirement_id: String(requestedId) } : {}, { replace: true });
    setWorkbenchCaseTaskId(taskId);
    // 工作台已打开且在同一文档：只挂任务，不重置当前作用域与未保存编辑
    if (!workbenchOpen) openWorkbench({ type: 'all' });
  }, [searchParams, docId, openWorkbench, setSearchParams, workbenchOpen]);

  // 场景工作台通知深链：E2E 批量生成 / AI 场景提取完成后定位文档并打开业务场景工作台，结果由工作台自行恢复
  useEffect(() => {
    const fromBatch = searchParams.get('scenario_batch') === '1';
    const fromExtract = searchParams.get('scenario_extract') === '1';
    if (!fromBatch && !fromExtract) return;
    const requestedId = Number(searchParams.get('requirement_id'));
    if (!docId || (requestedId && requestedId !== docId)) return;
    setSearchParams(requestedId ? { requirement_id: String(requestedId) } : {}, { replace: true });
    setScenarioOpen(true);
  }, [searchParams, docId, setSearchParams]);

  // 批量生成任务通知深链：/requirements?batch_case_task=id 打开批量生成抽屉并恢复任务
  useEffect(() => {
    const taskId = Number(searchParams.get('batch_case_task'));
    if (!taskId) return;
    setBatchGenTaskId(taskId);
    setBatchGenOpen(true);
    // 任务 id 已落到组件状态：立即清参数，避免关闭抽屉或切换文档后再次触发
    const next = new URLSearchParams(searchParams);
    next.delete('batch_case_task');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);


  return {
    loadExpandDetail, handleExpandPoint, refreshExpanded, loadPointDetail, refreshPointDetail, handleCasesLinked, openCasePicker, casePickerTargetIds, openWorkbench, openPointWorkbench, closeWorkbench, openPointDetail, extractPointTestPoints, runPointAnalysis, runPointPolish, applyPointPolish, discardPointPolish,
  };
}
