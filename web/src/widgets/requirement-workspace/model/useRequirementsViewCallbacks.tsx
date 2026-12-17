/** 需求管理页：传给 memo 子组件的稳定回调。 */
import { useCallback, useMemo } from 'react';
import type { QualityIssue, RequirementPoint, RequirementPointStatus } from '../../../entities/requirement';
import RequirementPointExpanded from '../ui/RequirementPointExpanded';

export function useRequirementsViewCallbacks(ctx: any) {
  const {
    docs,
    docId,
    points,
    setDocOpen,
    setAiDrawerOpen,
    setEditingDoc,
    setFocusRawOnOpen,
    setPointOpen,
    setEditingPoint,
    setPointFilter,
    expandCache,
    expandLoading,
    setBatchGenTaskId,
    setQualityOpen,
    setCommentOpen,
    commentPoint,
    setCommentPoint,
    pointAnalysis,
    setScenarioOpen,
    setRawOpen,
    setRawFocusPointId,
    setRawFocusSectionId,
    setRawFocusAnnotationId,
    docForm,
    pointForm,
    loadDocs,
    loadPoints,
    deletePoint,
    setPointStatus,
    refreshExpanded,
    openCasePicker,
    openPointWorkbench,
    openPointDetail,
    openRawReader,
  } = ctx;
  /* ---------- 传给 memo 子组件的回调保持稳定引用，避免无关状态变更触发整棵子树重渲染 ---------- */
  const editPoint = useCallback((point: RequirementPoint) => {
    setEditingPoint(point);
    pointForm.setFieldsValue({ title: point.title, description: point.description, priority: point.priority, category: point.category, code: point.code || '' });
    setPointOpen(true);
  }, [pointForm]);

  const openRawForPoint = useCallback((point: RequirementPoint) => openRawReader(point.id), [openRawReader]);

  const changeKeyword = useCallback((keyword: string) => setPointFilter((f: any) => ({ ...f, keyword })), []);
  const handleCasesImported = useCallback(() => {
    // 覆盖口径变了：展开行的用例/测试点重拉，需求点计数与文档统计同步
    refreshExpanded();
    loadPoints();
    loadDocs();
  }, [refreshExpanded, loadPoints, loadDocs]);
  /** 批量生成抽屉接管深链任务后清掉局部任务 id（URL 参数在打开抽屉时已移除） */
  const handleBatchTaskHandled = useCallback(() => setBatchGenTaskId(null), []);
  const pointTitleById = useMemo(() => new Map<number, string>(points.map((point: any) => [Number(point.id), String(point.title || '')])), [points]);
  const closeScenario = useCallback(() => setScenarioOpen(false), []);
  const closeAiDrawer = useCallback(() => setAiDrawerOpen(false), []);
  const closeReader = useCallback(() => {
    setRawOpen(false);
    setRawFocusPointId(null);
    setRawFocusSectionId(null);
    setRawFocusAnnotationId(null);
  }, []);
  const openPointFromReader = useCallback((point: RequirementPoint) => void openPointDetail(point), [openPointDetail]);
  /** 从体检清单定位：关掉抽屉并打开对应需求点详情（体检项自带 point_id）。 */
  const locateQualityIssue = useCallback((issue: QualityIssue) => {
    setQualityOpen(false);
    if (!issue.point_id) return;
    const target = points.find((point: any) => point.id === issue.point_id);
    if (target) void openPointDetail(target);
  }, [points, openPointDetail]);
  const closeQuality = useCallback(() => setQualityOpen(false), []);
  const getAiPageContext = useCallback(
    () => ({ page: 'requirements', doc_id: docId ?? undefined, doc_name: docs.find((item: any) => item.id === docId)?.name }),
    [docId, docs]
  );

  const renderExpanded = useCallback((point: RequirementPoint) => (
    <RequirementPointExpanded
      point={point}
      loading={Boolean(expandLoading[point.id])}
      testPoints={expandCache[point.id]?.testPoints}
      cases={expandCache[point.id]?.cases}
      onOpenWorkbench={openPointWorkbench}
      onOpenCasePicker={openCasePicker}
    />
  ), [expandLoading, expandCache, openPointWorkbench, openCasePicker]);

  const updateCommentPointStatus = (status: RequirementPointStatus) => {
    if (!commentPoint) return;
    void setPointStatus(commentPoint.id, status);
    setCommentPoint({ ...commentPoint, status });
  };

  const editCommentPoint = () => {
    if (!commentPoint) return;
    editPoint(commentPoint);
  };

  const deleteCommentPoint = () => {
    if (!commentPoint) return;
    void deletePoint(commentPoint.id);
    setCommentOpen(false);
  };

  const analysisSections = pointAnalysis ? [
    { title: '需求理解', values: pointAnalysis.understanding || [] },
    { title: '风险与歧义', values: pointAnalysis.risks || [] },
    { title: '验收关注点', values: pointAnalysis.acceptance_criteria || [] },
    { title: '建议测试场景', values: pointAnalysis.test_scenarios || [] },
    { title: '已有用例覆盖建议', values: pointAnalysis.coverage_suggestions || [] },
  ].filter((section) => section.values.length) : [];

  const createDoc = () => {
    setEditingDoc(null);
    setFocusRawOnOpen(false);
    docForm.resetFields();
    setDocOpen(true);
  };
  const createPoint = () => { setEditingPoint(null); pointForm.resetFields(); setPointOpen(true); };


  return { editPoint, openRawForPoint, changeKeyword, handleCasesImported, handleBatchTaskHandled, pointTitleById, closeScenario, closeAiDrawer, closeReader, openPointFromReader, locateQualityIssue, closeQuality, getAiPageContext, renderExpanded, updateCommentPointStatus, editCommentPoint, deleteCommentPoint, analysisSections, createDoc, createPoint };
}
