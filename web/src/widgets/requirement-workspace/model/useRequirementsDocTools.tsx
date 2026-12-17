/** 需求管理页：导入导出、AI 纠偏计划、覆盖统计与原文入口。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { confirmRequirementImport, exportRequirement, generateRawFromPoints as generateRawFromPointsRequest, importRequirementPreview, readImportStructureTask, readLatestImportStructureTask, startImportStructure } from '../api/requirements';
import { Button } from 'antd';
import { applyPointPolish as applyPointPolishRequest, cancelExtractionTask, consumeExtractionTask, createPointComment, listPointComments, parseRequirementSections, STATUS_MAP } from '../../../entities/requirement';
import type { ImportStructureTaskView } from '../api/requirements';
import type { RequirementDocument, RequirementImportPreview, RequirementPointInput } from '../../../entities/requirement';
import { triggerDownload } from '../../../shared/api/client';
import { errorText } from '../../../shared/lib/errorText';
import { PRIORITY_RANK, type PointFilter } from './requirementsShared';
import type { useRequirementsCore } from './useRequirementsCore';
import type { useRequirementsPointTools } from './useRequirementsPointTools';

export function useRequirementsDocTools(core: ReturnType<typeof useRequirementsCore>, tools: ReturnType<typeof useRequirementsPointTools>) {
  const {
    project,
    message,
    modal,
    searchParams,
    setSearchParams,
    docs,
    setDocs,
    docId,
    setDocId,
    docKeyword,
    docSort,
    points,
    setDocOpen,
    setEditingDoc,
    setFocusRawOnOpen,
    pointFilter,
    setPointFilter,
    setPointPage,
    pointSort,
    setSelectedPointIds,
    setExpandedPointIds,
    setExpandCache,
    setQualityOpen,
    commentPoint,
    comments,
    setComments,
    commentText,
    setCommentText,
    setCommentSending,
    setRawOpen,
    setRawFocusPointId,
    setRawFocusSectionId,
    setRawFocusAnnotationId,
    setRawGenerating,
    docForm,
    loadDocs,
    loadPoints,
    loadQuality,
  } = { ...core, ...tools };
  // 导入结构化任务通知深链：/requirements?import_task=1 恢复导入预览与结果（或继续等待后台执行）
  const importTaskHandledRef = useRef(false);
  useEffect(() => {
    if (searchParams.get('import_task') !== '1' || !project || importTaskHandledRef.current) return;
    importTaskHandledRef.current = true;
    setSearchParams({}, { replace: true });
    (async () => {
      try {
        const { data } = await readLatestImportStructureTask();
        const task = data.task;
        if (!task) {
          message.info('没有待查看的导入结构化任务');
          return;
        }
        if (task.status === 'running') {
          if (task.preview) applyStructureResult({ ...task, points: null });
          setStructuring(true);
          setStructureTaskId(task.id);
          startStructurePolling(task.id);
          message.info('后台结构化进行中，完成后会自动回填结果');
        } else if (!task.consumed) {
          if (task.status === 'succeeded') {
            applyStructureResult(task);
            message.success(`已载入后台结构化结果：${task.points?.length || 0} 个需求点，请核对后确认导入`);
          } else if (task.status === 'failed') {
            message.error(`后台结构化任务失败：${task.error || '未知原因'}`, 6);
          }
          consumeExtractionTask(task.id).catch(() => {});
        } else {
          message.info('该导入结构化任务已处理过');
        }
      } catch {
        message.error('读取后台结构化任务失败');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, project]);

  // 章节链接深链：/requirements?requirement_id=15&raw=1&section=s-12 直接打开阅读器并定位
  // 同一条深链只消费一次：文档列表/需求点刷新会重建 docs，否则用户关掉阅读器后会被再次弹开
  const deepLinkAppliedRef = useRef('');
  useEffect(() => {
    const key = `${searchParams.get('requirement_id') || ''}|${searchParams.get('raw') || ''}|${searchParams.get('section') || ''}|${searchParams.get('annotation_id') || ''}`;
    if (searchParams.get('raw') !== '1' || !docId || deepLinkAppliedRef.current === key) return;
    const doc = docs.find((item) => item.id === docId);
    if (!doc) return;
    deepLinkAppliedRef.current = key;
    if (!doc.raw_content) {
      message.warning('该需求文档暂无原文，无法按章节定位；可在「更多 → 编辑文档信息」中补充原文');
      return;
    }
    setRawFocusPointId(null);
    setRawFocusSectionId(searchParams.get('section'));
    setRawFocusAnnotationId(Number(searchParams.get('annotation_id')) || null);
    setRawOpen(true);
  }, [searchParams, docId, docs, message]);

  const sendComment = async () => {
    if (!commentText.trim() || !commentPoint) return;
    setCommentSending(true);
    try {
      await createPointComment(commentPoint.id, commentText.trim());
      setCommentText('');
      const { data } = await listPointComments(commentPoint.id);
      setComments(data);
      loadPoints();
    } finally {
      setCommentSending(false);
    }
  };
  /* ---------- 导入导出 ---------- */
  const [importPreview, setImportPreview] = useState<RequirementImportPreview | null>(null);
  const [importing, setImporting] = useState(false);
  const [importSaving, setImportSaving] = useState(false);
  const [importName, setImportName] = useState('');
  // AI 结构化纠偏：保留规则解析结果以便一键恢复；结果只回填预览表，确认仍走 import-confirm
  const [structuring, setStructuring] = useState(false);
  const [structureApplied, setStructureApplied] = useState(false);
  const rulePreviewPoints = useRef<RequirementPointInput[]>([]);

  /* AI 结构化后台任务：提交即返回，轮询状态；可关闭弹窗，完成/失败有站内通知 */
  const [structureTaskId, setStructureTaskId] = useState<number | null>(null);
  const structurePollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopStructurePolling = useCallback(() => {
    if (structurePollRef.current) {
      clearInterval(structurePollRef.current);
      structurePollRef.current = null;
    }
  }, []);

  const applyStructureResult = useCallback(
    (task: ImportStructureTaskView) => {
      // 从任务快照重建导入预览：成功用结构化结果，否则保留规则解析点兜底
      const snap = task.preview;
      if (!snap) return;
      setImportName(snap.name || '');
      setImportPreview({
        name: snap.name || '',
        source_file: snap.source_file || '',
        raw_content: snap.raw_content,
        points: (task.points?.length ? task.points : snap.points) as RequirementPointInput[],
      });
      setStructureApplied(Boolean(task.points?.length));
    },
    []
  );

  const settleStructureTask = useCallback(
    (task: ImportStructureTaskView) => {
      stopStructurePolling();
      setStructureTaskId(null);
      setStructuring(false);
      consumeExtractionTask(task.id).catch(() => {});
      if (task.status === 'succeeded' && Array.isArray(task.points)) {
        applyStructureResult(task);
        message.success(`AI 结构化完成：${task.points.length} 个需求点${task.failures?.length ? `（${task.failures.length} 片失败已保留规则解析）` : ''}`);
      } else if (task.status === 'failed') {
        message.error(`后台结构化任务失败：${task.error || '未知原因'}`, 6);
      } else if (task.status === 'canceled') {
        message.info('已取消后台结构化任务');
      }
    },
    [applyStructureResult, message, stopStructurePolling]
  );

  const startStructurePolling = useCallback(
    (taskId: number) => {
      stopStructurePolling();
      structurePollRef.current = setInterval(async () => {
        try {
          const { data } = await readImportStructureTask(taskId);
          if (data.status !== 'running') settleStructureTask(data);
        } catch {
          // 单次轮询失败忽略，下一轮再取
        }
      }, 4000);
    },
    [settleStructureTask, stopStructurePolling]
  );

  useEffect(() => stopStructurePolling, [stopStructurePolling]);

  const importFile = async (f: File) => {
    setImporting(true);
    if (/\.(md|txt)$/i.test(f.name)) {
      message.open({
        key: 'import_loading',
        type: 'loading',
          content: '正在按 Markdown 标题层级解析文档，通常几秒内完成…',
        duration: 0,
      });
    }
    try {
      const { data } = await importRequirementPreview(f, project?.id);
      setImportPreview(data);
      setImportName(data.name);
      rulePreviewPoints.current = data.points;
      setStructureApplied(false);
    } finally {
      message.destroy('import_loading');
      setImporting(false);
    }
    return false;
  };

  const setImportRow = (i: number, patch: Partial<RequirementPointInput>) => {
    setImportPreview((prev: any) => {
      if (!prev) return prev;
      return { ...prev, points: prev.points.map((point: any, index: number) => (index === i ? { ...point, ...patch } : point)) };
    });
  };

  const confirmImport = async () => {
    if (!importPreview) return;
    const valid = importPreview.points.filter((point: any) => point.title?.trim());
    if (!valid.length) {
      message.warning('需求点列表为空');
      return;
    }
    setImportSaving(true);
    try {
      const { data } = await confirmRequirementImport({
        project_id: project?.id,
        name: importName.trim(),
        source_file: importPreview.source_file,
        raw_content: importPreview.raw_content,
        points: valid,
      });
      message.success(`已保存需求「${data.name}」${data.imported} 个需求点`);
      if (data.duplicate_codes?.length) {
        message.warning({ content: `文档中重复的需求点编号仅保留首个，其余已留空：${[...new Set(data.duplicate_codes)].join('、')}`, duration: 8 });
      }
      setImportPreview(null);
      loadDocs();
      setDocId(data.id);
    } finally {
      setImportSaving(false);
    }
  };

  /** 第 1 层：按章节原文做 AI 结构化（后台任务），结果只回填预览表，可一键恢复规则解析结果。 */
  const aiStructureImport = async () => {
    if (!importPreview?.raw_content?.trim()) {
      message.warning('本次导入没有文档原文，无法做 AI 结构化');
      return;
    }
    setStructuring(true);
    try {
      const { data } = await startImportStructure({
        project_id: project?.id,
        name: importName || importPreview.name,
        source_file: importPreview.source_file,
        raw_content: importPreview.raw_content,
        points: importPreview.points,
      });
      message.info('AI 结构化已转入后台执行，可关闭弹窗，完成后会通知你');
      setStructureTaskId(data.task_id);
      startStructurePolling(data.task_id);
    } catch (caughtError) {
      setStructuring(false);
      message.error(errorText(caughtError, '创建后台结构化任务失败，请稍后重试'));
    }
  };

  const cancelStructureTask = async () => {
    if (!structureTaskId) return;
    try {
      await cancelExtractionTask(structureTaskId);
    } catch (caughtError) {
      message.error(errorText(caughtError, '取消失败，任务可能已结束'));
      return;
    }
    stopStructurePolling();
    setStructureTaskId(null);
    setStructuring(false);
    message.info('已取消后台结构化任务');
  };

  const restoreRulePoints = () => {
    setImportPreview((prev: any) => (prev ? { ...prev, points: rulePreviewPoints.current } : prev));
    setStructureApplied(false);
    message.info('已恢复规则解析结果');
  };

  /* ---------- 第 2 层：存量文档 AI 纠偏计划 ---------- */
  const [fixPlanOpen, setFixPlanOpen] = useState(false);
  const closeFixPlan = useCallback(() => setFixPlanOpen(false), []);
  const openFixPlan = useCallback(() => {
    setQualityOpen(false);
    setFixPlanOpen(true);
  }, []);
  const handleFixPlanApplied = useCallback(() => {
    loadPoints();
    loadQuality();
    loadDocs();
  }, [loadPoints, loadQuality, loadDocs]);

  const exportDoc = async (format: string) => {
    if (!docId) return;
    const res = await exportRequirement(docId, format);
    const current = docs.find((d) => d.id === docId);
    triggerDownload(res.data, `需求_${current?.name || docId}.${format}`);
  };

  const current = docs.find((d) => d.id === docId);

  /** 当前文档章节（与阅读器同一解析实现）：原型绑定用它选章节、比快照、修漂移 */
  const currentDocSections = useMemo(
    () => (current ? parseRequirementSections(String(current.raw_content || '')).sections : []),
    [current?.id, current?.raw_content]
  );

  /* ---------- 覆盖统计与需求点筛选 ---------- */
  const stat = useMemo(() => {
    // 点级覆盖只认专项用例（point_case_count 不含 E2E）；E2E 经过的点单列为链路覆盖
    const covered = points.filter((p) => (p.point_case_count || 0) > 0).length;
    return {
      total: points.length,
      confirmed: points.filter((p) => p.status === 'confirmed').length,
      covered,
      uncovered: points.length - covered,
      linkCovered: points.filter((p) => Number(p.link_covered) > 0).length,
      cases: points.reduce((sum, p) => sum + (p.case_count || 0), 0),
      testPoints: points.reduce((sum, p) => sum + (p.test_point_count || 0), 0),
      comments: points.reduce((sum, p) => sum + (p.comment_count || 0), 0),
    };
  }, [points]);
  const coverageRate = stat.total ? Math.round((stat.covered / stat.total) * 100) : 0;
  const missingTestPoints = useMemo(() => points.filter((p) => !(p.test_point_count || 0)).length, [points]);

  const docsView = useMemo(() => {
    const keyword = docKeyword.trim().toLowerCase();
    const list = keyword ? docs.filter((d) => d.name.toLowerCase().includes(keyword)) : docs.slice();
    if (docSort === 'gap') {
      list.sort((a, b) => ((b.point_count || 0) - (b.covered_count || 0)) - ((a.point_count || 0) - (a.covered_count || 0)));
    }
    return list;
  }, [docs, docKeyword, docSort]);

  const categoryOptions = useMemo(
    () => [...new Set(points.map((p) => p.category).filter(Boolean))].map((c) => ({ value: c, label: c })),
    [points]
  );

  const filteredPoints = useMemo(() => {
    const list = points.filter((p) => {
      if (pointFilter.keyword && !`${p.title} ${p.description}`.toLowerCase().includes(pointFilter.keyword.trim().toLowerCase())) return false;
      if (pointFilter.priorities.length && !pointFilter.priorities.includes(p.priority)) return false;
      if (pointFilter.categories.length && !pointFilter.categories.includes(p.category)) return false;
      if (pointFilter.statuses.length && !pointFilter.statuses.includes(p.status)) return false;
      const covered = (p.point_case_count || 0) > 0;
      if (pointFilter.coverage === 'covered' && !covered) return false;
      if (pointFilter.coverage === 'uncovered' && covered) return false;
      return true;
    });
    // 缺口优先：未覆盖排前，同组内按优先级；其余排序保持后端 sort 顺序
    if (pointSort === 'priority') {
      list.sort((a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9));
    } else if (pointSort === 'gap') {
      list.sort((a, b) => Number((a.point_case_count || 0) > 0) - Number((b.point_case_count || 0) > 0)
        || (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9));
    }
    return list;
  }, [points, pointFilter, pointSort]);

  useEffect(() => setPointPage(1), [pointFilter, pointSort, docId]);

  useEffect(() => {
    setSelectedPointIds([]);
    setExpandedPointIds([]);
    setExpandCache({});
  }, [docId]);

  const setCoverageFilter = useCallback((coverage: PointFilter['coverage']) => {
    setPointFilter((f) => ({ ...f, coverage: f.coverage === coverage ? '' : coverage }));
  }, []);
  const toggleConfirmedFilter = useCallback(() => {
    setPointFilter((f) => ({ ...f, statuses: f.statuses.length === 1 && f.statuses[0] === 'confirmed' ? [] : ['confirmed'] }));
  }, []);

  /* 激活筛选以可移除的 chips 回显，避免"条件藏在控件里看不见" */
  const filterChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; onRemove: () => void }> = [];
    if (pointFilter.keyword) chips.push({ key: 'keyword', label: `关键词：${pointFilter.keyword}`, onRemove: () => setPointFilter((f) => ({ ...f, keyword: '' })) });
    pointFilter.priorities.forEach((v) => chips.push({ key: `p-${v}`, label: `优先级 ${v}`, onRemove: () => setPointFilter((f) => ({ ...f, priorities: f.priorities.filter((x) => x !== v) })) }));
    pointFilter.categories.forEach((v) => chips.push({ key: `c-${v}`, label: `分类 ${v}`, onRemove: () => setPointFilter((f) => ({ ...f, categories: f.categories.filter((x) => x !== v) })) }));
    pointFilter.statuses.forEach((v) => chips.push({ key: `s-${v}`, label: `状态 ${STATUS_MAP[v]?.label || v}`, onRemove: () => setPointFilter((f) => ({ ...f, statuses: f.statuses.filter((x) => x !== v) })) }));
    if (pointFilter.coverage) chips.push({ key: 'coverage', label: pointFilter.coverage === 'uncovered' ? '未覆盖' : '已覆盖', onRemove: () => setPointFilter((f) => ({ ...f, coverage: '' })) });
    return chips;
  }, [pointFilter]);
  const hasActiveFilter = filterChips.length > 0;

  /* ---------- 原文：阅读器统一入口与「无原文」分流（查看原文 / 原文定位 / 在原文中查看共用） ---------- */

  /** 打开需求文档编辑弹窗；focusRaw 供「补充原文」引导使用，直接把光标送到原文输入区。 */
  const openDocEditor = useCallback((doc: RequirementDocument, focusRaw = false) => {
    setEditingDoc(doc);
    docForm.setFieldsValue({
      name: doc.name,
      version: doc.version,
      description: doc.description,
      raw_content: doc.raw_content || '',
    });
    setFocusRawOnOpen(focusRaw);
    setDocOpen(true);
  }, [docForm]);

  /**
   * 从需求点生成原文并就地同步文档状态：docs 是 current 的唯一来源，回填原文后
   * 文档列表、阅读器与门禁三处同时生效，无需整表重拉。失败时异常向上抛出，
   * 由确认弹窗保持打开等待重试；请求失败的全局提示由 api 拦截器负责。
   */
  const generateRawFromPoints = useCallback(async (doc: RequirementDocument) => {
    setRawGenerating(true);
    try {
      const { data } = await generateRawFromPointsRequest(doc.id);
      setDocs((prev: any) => prev.map((item: any) => (item.id === doc.id ? { ...item, raw_content: data.raw_content } : item)));
      message.success(`已从 ${data.section_count} 个需求点生成原文（${data.raw_content.length} 字符），每个需求点一个章节`);
    } finally {
      setRawGenerating(false);
    }
  }, [message]);

  /**
   * 打开原文阅读器的统一入口：有原文直接开并按需定位需求点；无原文时按「有无需求点」分流——
   * 有需求点给「生成原文」主路径（每个需求点一节，生成成功后当场打开），没有才引导手动粘贴。
   */
  const openRawReader = useCallback((focusPointId: number | null) => {
    const doc = current;
    if (!doc) return;
    const open = () => {
      setRawFocusSectionId(null);
      setRawFocusPointId(focusPointId);
      setRawFocusAnnotationId(null);
      setRawOpen(true);
    };
    if (doc.raw_content) {
      open();
      return;
    }
    const pointTotal = doc.point_count || 0;
    if (!pointTotal) {
      modal.confirm({
        title: '该需求文档暂无原文',
        width: 480,
        content: '手动创建的需求文档不含原文，而阅读原文、原文定位与批注都依赖它。补充原文后即可使用原文阅读器：章节目录、全文检索、覆盖联动与批注。',
        okText: '补充原文',
        cancelText: '取消',
        onOk: () => openDocEditor(doc, true),
      });
      return;
    }
    const confirm = modal.confirm({
      title: '该需求文档暂无原文',
      width: 520,
      content: (
        <div className="requirements-raw-impact">
          <p>阅读原文、原文定位与批注都依赖原文。当前文档已有 <b>{pointTotal}</b> 个需求点，可基于它们生成一份可阅读的原文：</p>
          <ul>
            <li>每个需求点一个章节：标题即需求点标题，正文即需求点描述</li>
            <li>生成后与手动粘贴的原文同等可用：章节目录、全文检索、覆盖联动与批注，且可随时在编辑文档中修改</li>
          </ul>
          <p>
            也可以
            <Button type="link" size="small" className="requirements-raw-link-btn" onClick={() => { confirm.destroy(); openDocEditor(doc, true); }}>手动粘贴原文</Button>
            。
          </p>
        </div>
      ),
      okText: '生成原文',
      cancelText: '取消',
      onOk: () => generateRawFromPoints(doc).then(open),
    });
  }, [current, modal, openDocEditor, generateRawFromPoints]);

  /** 阅读器空态里的「补充原文」：引用保持稳定，否则每次父组件渲染都会打断阅读器的 memo */
  const supplyRawFromReader = useCallback(() => {
    if (current) openDocEditor(current, true);
  }, [current, openDocEditor]);

  /** 阅读器空态里的「从需求点生成原文」：空态说明文档已无原文，生成后当前文档就地回填，阅读器当场可读 */
  const generateRawFromReader = useCallback(() => {
    if (!current) return;
    void generateRawFromPoints(current).catch(() => undefined);
  }, [current, generateRawFromPoints]);


  return {
    importPreview, setImportPreview, importing, setImporting, importSaving, setImportSaving, importName, setImportName, structuring, setStructuring, structureApplied, setStructureApplied, structureTaskId, setStructureTaskId, fixPlanOpen, setFixPlanOpen, importTaskHandledRef, deepLinkAppliedRef, sendComment, rulePreviewPoints, structurePollRef, stopStructurePolling, applyStructureResult, settleStructureTask, startStructurePolling, importFile, setImportRow, confirmImport, aiStructureImport, cancelStructureTask, restoreRulePoints, closeFixPlan, openFixPlan, handleFixPlanApplied, exportDoc, current, currentDocSections, stat, coverageRate, missingTestPoints, docsView, categoryOptions, filteredPoints, setCoverageFilter, toggleConfirmedFilter, filterChips, hasActiveFilter, openDocEditor, generateRawFromPoints, openRawReader, supplyRawFromReader, generateRawFromReader,
  };
}
