/** 需求管理页：文档/需求点加载、筛选与编辑弹窗状态。 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { App as AntApp, Checkbox, Form } from 'antd';
import { useSearchParams } from 'react-router-dom';
import { useStore } from '../../../entities/session';
import { readDocSummary, readRequirementAudit, STATUS_MAP } from '../../../entities/requirement';
import { openDangerConfirm } from '../../../shared/ui';
import { createRequirementDocument, deleteRequirementDocument, listDocuments, listRequirementPoints, previewRawOutline, updateRequirementDocument, listRequirementPrototypeLinks, readRequirementDocument, readRequirementDeleteImpact, createRequirementPoint, updateRequirementPoint, deleteRequirementPoint, updateRequirementPointStatus, batchUpdateRequirementPointStatus } from '../api/requirements';
import type { AuditReport, LinkedCase, PersistedTestPoint, RequirementComment, RequirementDocument, RequirementDocumentForm, RequirementOutlinePreview, RequirementPoint, RequirementPointForm, RequirementPointStatus, RequirementDeleteImpact } from '../../../entities/requirement';
import type { WorkbenchScope } from '../../../features/requirement-point-workbench';
import type { Key } from 'react';
import { EMPTY_POINT_FILTER, rawSavedText, type ExpandedDetail, type PointAiAnalysis, type PointPolish, RAW_PREVIEW_DEBOUNCE, RAW_PREVIEW_MAX_CHARS, type PointFilter, type PointSort } from './requirementsShared';

export function useRequirementsCore() {

  const { project } = useStore();
  const [searchParams, setSearchParams] = useSearchParams();
  const { message, modal } = AntApp.useApp();
  const [docs, setDocs] = useState<RequirementDocument[]>([]);
  const [docId, setDocId] = useState<number | null>(null);
  const [docKeyword, setDocKeyword] = useState('');
  /** 从原型生成需求文档弹窗（文档列表空态入口） */
  const [protoDraftOpen, setProtoDraftOpen] = useState(false);
  const [docSort, setDocSort] = useState('recent');
  const [points, setPoints] = useState<RequirementPoint[]>([]);
  const [pointLoading, setPointLoading] = useState(false);
  const pointsTableRef = useRef<HTMLDivElement>(null);
  const detailPaneRef = useRef<HTMLElement>(null);
  const [pointsScrollY, setPointsScrollY] = useState(320);

  // 需求点表体高度跟随详情面板的剩余空间，短列表时分页仍贴底（与用例库同一模式）。
  // 基准取自面板高度与卡片在面板内的偏移，而不是卡片自身高度——否则会把 scroll.y
  // 撑高的表体高度再喂回自己，形成每次 +2px 的持续重渲染。
  // 依赖 docId/points：卡片随文档选中才挂载，首个 commit 拿不到 ref。
  useLayoutEffect(() => {
    const pane = detailPaneRef.current;
    const card = pointsTableRef.current;
    if (!pane || !card) return;
    const update = () => {
      const top = card.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
      const next = Math.max(200, Math.floor(pane.clientHeight - top - 92));
      setPointsScrollY((current) => (current === next ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(pane);
    observer.observe(card);
    return () => observer.disconnect();
  }, [docId, points.length]);

  const [docOpen, setDocOpen] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [editingDoc, setEditingDoc] = useState<RequirementDocument | null>(null);
  const [docForm] = Form.useForm<RequirementDocumentForm>();
  /** 由「补充原文」引导打开编辑弹窗时，自动聚焦原文输入区，省掉一次定位点击 */
  const [focusRawOnOpen, setFocusRawOnOpen] = useState(false);
  /** 原文预览：展示自动整理出的章节结构，让「原文能否支撑章节定位」在保存前就可见 */
  const rawDraft = Form.useWatch('raw_content', docForm) || '';
  const [rawPreview, setRawPreview] = useState<RequirementOutlinePreview | null>(null);
  const [rawPreviewLoading, setRawPreviewLoading] = useState(false);
  /** 预览请求失败：与「识别到 0 章节」区分，把网络异常说成「原文没有结构」会误导用户去改原文 */
  const [rawPreviewFailed, setRawPreviewFailed] = useState(false);
  /** 请求序号：输入变化后到达的过期回包直接丢弃，避免预览与当前原文不一致 */
  const rawPreviewSeq = useRef(0);
  useEffect(() => {
    rawPreviewSeq.current += 1;
    const seq = rawPreviewSeq.current;
    if (!rawDraft.trim() || rawDraft.length > RAW_PREVIEW_MAX_CHARS) {
      setRawPreview(null);
      setRawPreviewFailed(false);
      setRawPreviewLoading(false);
      return;
    }
    setRawPreviewLoading(true);
    setRawPreviewFailed(false);
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await previewRawOutline(rawDraft);
        if (rawPreviewSeq.current !== seq) return;
        setRawPreview(data);
      } catch {
        if (rawPreviewSeq.current !== seq) return;
        setRawPreview(null);
        setRawPreviewFailed(true);
      } finally {
        if (rawPreviewSeq.current === seq) setRawPreviewLoading(false);
      }
    }, RAW_PREVIEW_DEBOUNCE);
    return () => window.clearTimeout(timer);
  }, [rawDraft]);
  /** 原文过长时不做逐键预览：请求体会随原文线性增长 */
  const rawDraftTooLong = rawDraft.length > RAW_PREVIEW_MAX_CHARS;

  const [pointOpen, setPointOpen] = useState(false);
  const [editingPoint, setEditingPoint] = useState<RequirementPoint | null>(null);
  const [pointForm] = Form.useForm<RequirementPointForm>();
  const focusedPointKey = useRef('');

  // 需求点筛选（客户端过滤，列表已整表加载）
  const [pointFilter, setPointFilter] = useState<PointFilter>(EMPTY_POINT_FILTER);
  const [pointPage, setPointPage] = useState(1);
  const [pointSort, setPointSort] = useState<PointSort>('default');
  // 勾选需求点 = AI 提取测试点 / 批量流转的作用域
  const [selectedPointIds, setSelectedPointIds] = useState<Key[]>([]);
  const [expandedPointIds, setExpandedPointIds] = useState<Key[]>([]);
  const [expandCache, setExpandCache] = useState<Record<number, ExpandedDetail>>({});
  const [expandLoading, setExpandLoading] = useState<Record<number, boolean>>({});
  const expandCacheRef = useRef(expandCache);
  expandCacheRef.current = expandCache;

  // 测试点工作台（抽屉）与其作用域
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  /** 通知深链携带的用例生成任务：工作台打开后按任务 id 恢复进度/结果 */
  const [workbenchCaseTaskId, setWorkbenchCaseTaskId] = useState<number | null>(null);
  const [workbenchScope, setWorkbenchScope] = useState<WorkbenchScope>({ type: 'uncovered' });
  // 需求点勾选 → 批量生成用例（多需求点一次发起，结果复核后导入）
  const [batchGenOpen, setBatchGenOpen] = useState(false);
  const [batchGenPointIds, setBatchGenPointIds] = useState<number[]>([]);
  const [batchGenTaskId, setBatchGenTaskId] = useState<number | null>(null);

  // 导入质量体检（第 0 层 lint）
  const [qualityReport, setQualityReport] = useState<AuditReport | null>(null);
  const [qualityCheckedAt, setQualityCheckedAt] = useState('');
  const [qualityLoading, setQualityLoading] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [docSummaryStatus, setDocSummaryStatus] = useState<'none' | 'completed' | 'stale' | 'failed' | null>(null);

  // 文档切换/变更后刷新理解摘要状态（只读缓存，不计费）
  useEffect(() => {
    if (!docId) { setDocSummaryStatus(null); return; }
    let cancelled = false;
    readDocSummary(docId).then(({ data }) => {
      if (cancelled) return;
      setDocSummaryStatus(data?.exists ? data.status : 'none');
    }).catch(() => { if (!cancelled) setDocSummaryStatus(null); });
    return () => { cancelled = true; };
  }, [docId, summaryOpen]);

  // 详情抽屉：关联用例 / 留言 / 该点测试点 / AI 深度分析
  const [commentOpen, setCommentOpen] = useState(false);
  const [commentPoint, setCommentPoint] = useState<RequirementPoint | null>(null);
  const [pointCases, setPointCases] = useState<LinkedCase[]>([]);
  const [comments, setComments] = useState<RequirementComment[]>([]);
  const [commentText, setCommentText] = useState('');
  const [commentSending, setCommentSending] = useState(false);
  const [pointTestPoints, setPointTestPoints] = useState<PersistedTestPoint[]>([]);
  const [pointAnalysis, setPointAnalysis] = useState<PointAiAnalysis | null>(null);
  const [pointAnalysisLoading, setPointAnalysisLoading] = useState(false);
  const [pointPolish, setPointPolish] = useState<PointPolish | null>(null);
  const [pointPolishLoading, setPointPolishLoading] = useState(false);
  const [polishApplying, setPolishApplying] = useState(false);
  // 从用例库关联用例：目标需求点；已关联 id 由抽屉/展开行缓存实时派生
  const [casePickerPoint, setCasePickerPoint] = useState<RequirementPoint | null>(null);

  // 思维导图 / 业务场景 / 原文阅读器 / 原型画板
  const [mapOpen, setMapOpen] = useState(false);
  const [scenarioOpen, setScenarioOpen] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [protoOpen, setProtoOpen] = useState(false);
  /** 打开原型弹窗时按本文档绑定定位的原型 id：主绑定原型（绑定条数最多者），无绑定回落列表默认 */
  const [protoInitialId, setProtoInitialId] = useState<number | null>(null);
  const [rawFocusPointId, setRawFocusPointId] = useState<number | null>(null);
  const [rawFocusSectionId, setRawFocusSectionId] = useState<string | null>(null);
  const [rawFocusAnnotationId, setRawFocusAnnotationId] = useState<number | null>(null);
  /** 「从需求点生成原文」进行中：阅读器空态按钮的加载态 */
  const [rawGenerating, setRawGenerating] = useState(false);

  // docId 经 ref 供 loadDocs 读取：闭包里的 docId 是 memo 时的过期值，会让刷新后选中跳回第一个文档
  const docIdRef = useRef<number | null>(null);
  docIdRef.current = docId;
  const loadDocs = useCallback(async () => {
    if (!project) return;
    // lite 模式：列表只要统计不要原文（raw_content 单份可达数十万字符）；选中文档后原文走 /requirements/:id 按需取
    const { data } = await listDocuments(project.id);
    setDocs(data);
    const requestedId = Number(searchParams.get('requirement_id'));
    if (requestedId && data.some((d) => d.id === requestedId)) setDocId(requestedId);
    else if (data.length && !data.some((d) => d.id === docIdRef.current)) setDocId(data[0].id);
  }, [project?.id, searchParams]);

  useEffect(() => {
    setDocId(null);
    loadDocs();
  }, [project?.id]);

  // 切换项目：批量生成抽屉里的勾选与任务都属于旧项目，直接关闭避免跨项目误生成
  useEffect(() => {
    setBatchGenOpen(false);
    setBatchGenPointIds([]);
    setBatchGenTaskId(null);
  }, [project?.id]);

  /** 打开原型画板：先查本文档的绑定，定位到主绑定原型（绑定条数最多者）再弹窗——
   *  文档绑定的是后台原型就不能默认展示小程序（与原型库卡片入口同口径：所点即所显）。
   *  无绑定/查询失败时不传 initialId，回落查看器默认（列表第一条 + 空绑定引导）。 */
  const openProtoViewer = useCallback(async () => {
    const rid = docIdRef.current;
    if (!rid) {
      setProtoInitialId(null);
      setProtoOpen(true);
      return;
    }
    try {
      const { data } = await listRequirementPrototypeLinks(rid);
      const counts = new Map<number, number>();
      for (const link of data) counts.set(link.prototype_id, (counts.get(link.prototype_id) || 0) + 1);
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      setProtoInitialId(top ? top[0] : null);
    } catch {
      setProtoInitialId(null);
    }
    setProtoOpen(true);
  }, []);

  const loadPoints = useCallback(async (id?: number | null) => {
    const rid = id ?? docId;
    if (!rid) {
      setPoints([]);
      return;
    }
    setPointLoading(true);
    try {
      const { data } = await listRequirementPoints(rid);
      setPoints(data);
      // 详情抽屉开着时同步其点快照（覆盖计数 / 状态 / 标题）：只在服务端重拉落地后覆盖，
      // 不监听列表 state，避免顶掉状态流转的乐观更新
      setCommentPoint((prev) => {
        if (!prev) return prev;
        const latest = data.find((item) => item.id === prev.id);
        return latest && latest !== prev ? latest : prev;
      });
    } finally {
      setPointLoading(false);
    }
  }, [docId]);

  /** 体检是纯内存扫描，切换文档与字段类变更后重跑即可，无需缓存或异步任务。 */
  const loadQuality = useCallback(async (id?: number | null) => {
    const rid = id ?? docId;
    if (!rid) {
      setQualityReport(null);
      setQualityCheckedAt('');
      return;
    }
    setQualityLoading(true);
    try {
      const { data } = await readRequirementAudit(rid);
      setQualityReport(data.report);
      setQualityCheckedAt(data.checked_at || '');
    } catch {
      // 体检失败不阻塞页面，只显示「—」
      setQualityReport(null);
    } finally {
      setQualityLoading(false);
    }
  }, [docId]);

  useEffect(() => {
    loadPoints();
    loadQuality();
    // lite 列表不带原文：选中文档后按需补拉完整详情（阅读器/章节解析/批注依赖 raw_content）
    if (!docId) return;
    let active = true;
    readRequirementDocument(docId)
      .then(({ data }) => {
        if (!active) return;
        setDocs((prev) => prev.map((item) => (item.id === data.id ? { ...item, raw_content: data.raw_content, description: data.description, source_file: data.source_file } : item)));
      })
      .catch(() => { /* 原文补拉失败不阻断页面：阅读器空态自会提示无原文 */ });
    return () => { active = false; };
  }, [docId]);

  useEffect(() => {
    if (searchParams.get('open_create') !== '1') return;
    setEditingDoc(null);
    setFocusRawOnOpen(false);
    docForm.resetFields();
    setDocOpen(true);
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, docForm]);

  /** 落库并收尾：原文按服务端整理结果给出可核对的结果反馈，避免「保存成功但不知道原文是否可用」。 */
  const submitDoc = async (values: RequirementDocumentForm, previousRaw: string) => {
    const rawContent = String(values.raw_content || '');
    if (editingDoc) {
      const { data } = await updateRequirementDocument(editingDoc.id, values);
      if (data.raw_changed) {
        message.success(rawSavedText(previousRaw.trim() ? '需求文档与原文已更新' : '原文已保存', rawContent, data.outline?.section_count ?? 0));
      } else {
        message.success('需求文档已更新');
      }
    } else {
      const { data } = await createRequirementDocument({ ...values, project_id: project?.id });
      message.success(rawSavedText('需求文档已创建', rawContent, data.outline?.section_count ?? 0));
    }
    setDocOpen(false);
    setFocusRawOnOpen(false);
    docForm.resetFields();
    setEditingDoc(null);
    loadDocs();
  };

  /**
   * 保存需求文档。原文是阅读器与批注的锚点：已有原文被改写或清空属于破坏性变更，
   * 必须先声明影响（首次补充原文不弹窗——此时不存在依赖旧原文的批注与章节链接）。
   */
  const saveDoc = async (values: RequirementDocumentForm) => {
    const previousRaw = String(editingDoc?.raw_content || '');
    if (editingDoc && previousRaw.trim() && String(values.raw_content || '').trim() !== previousRaw.trim()) {
      const noteCount = editingDoc.annotation_count || 0;
      modal.confirm({
        title: '原文已被修改，确认保存？',
        width: 520,
        content: (
          <div className="requirements-raw-impact">
            <p>原文是需求阅读器与批注的定位依据，改写或清空后会产生以下影响：</p>
            <ul>
              {noteCount > 0 && <li>已有 {noteCount} 条原文批注按章节与字符位置锚定，修改后可能落到其他章节或无法定位</li>}
              <li>此前分享的章节链接与各人的阅读进度会失效</li>
              <li>AI 结构化纠偏与修复计划会按新原文重新生成</li>
            </ul>
            <p>仅补充说明时建议只改「需求概述」；原文整体换版建议重新导入以保留来源。</p>
          </div>
        ),
        okText: '确认保存',
        cancelText: '取消',
        onOk: () => submitDoc(values, previousRaw),
      });
      return;
    }
    await submitDoc(values, previousRaw);
  };

  const deleteDoc = async (id: number, options: { deleteCases?: boolean } = {}) => {
    const { data } = await deleteRequirementDocument(id, Boolean(options.deleteCases));
    if (docIdRef.current === id) setDocId(null);
    let successText = '已删除';
    if (data.deleted_cases) successText = `已删除需求文档，并软删除 ${data.deleted_cases} 条关联用例`;
    else if (data.case_count) successText = `已删除需求文档，${data.case_count} 条关联用例已保留并解除关联`;
    message.success(successText);
    loadDocs();
  };

  /**
   * 删除前先取影响面：用例默认不随文档删除（独立测试资产），确认框必须把「保留 N 条」
   * 与「同时软删除」的选择摆出来，避免用户以为用例会被一起删掉。预检失败不阻断删除，
   * 按未知数量降级提示，删除结果仍以服务端回包为准。
   */
  const requestDeleteDoc = async (doc: RequirementDocument) => {
    let impact: RequirementDeleteImpact | null = null;
    try {
      const { data } = await readRequirementDeleteImpact(doc.id);
      impact = data;
    } catch {
      // 预检失败不阻断删除：下面的文案按「影响未知」降级
    }
    let deleteCases = false;
    const caseCount = impact?.case_count ?? 0;
    const pointScope = impact ? `（${impact.point_count} 个）` : '';
    const testPointScope = impact ? `（${impact.test_point_count} 个）` : '';
    openDangerConfirm(modal, {
      title: '删除该需求文档及其全部需求点？',
      content: (
        <div className="requirements-delete-impact">
          <p>
            文档、需求点{pointScope}、测试点{testPointScope}与留言将一并删除，且不可恢复。
          </p>
          {caseCount > 0 ? (
            <>
              <p>
                关联用例 <b>{caseCount}</b> 条默认保留，仅解除与需求点的关联；用例内容、执行历史与缺陷关联不受影响。
              </p>
              <Checkbox onChange={(event) => { deleteCases = event.target.checked; }}>
                同时软删除这 {caseCount} 条用例（可在用例回收站恢复）
              </Checkbox>
            </>
          ) : (
            <p>{impact ? '该文档暂无关联用例。' : '关联用例数量暂时无法获取，删除后用例将保留并解除需求点关联。'}</p>
          )}
        </div>
      ),
      onConfirm: () => deleteDoc(doc.id, { deleteCases }),
    });
  };

  const savePoint = async (values: RequirementPointForm) => {
    if (!docId) return;
    if (editingPoint) {
      await updateRequirementPoint(editingPoint.id, values);
      message.success('需求点已更新');
    } else {
      await createRequirementPoint(docId, values);
      message.success('需求点已添加');
    }
    setPointOpen(false);
    pointForm.resetFields();
    setEditingPoint(null);
    loadPoints();
    loadQuality();
    loadDocs();
  };

  const deletePoint = useCallback(async (id: number) => {
    await deleteRequirementPoint(id);
    setExpandCache((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setExpandedPointIds((prev) => prev.filter((key) => key !== id));
    message.success('已删除');
    loadPoints();
    loadQuality();
    loadDocs();
  }, [loadPoints, loadQuality, loadDocs, message]);

  const setPointStatus = useCallback(async (id: number, status: string) => {
    await updateRequirementPointStatus(id, status);
    loadPoints();
  }, [loadPoints]);

  /** 批量流转：AI 拆点后逐个改状态成本过高，澄清阶段按勾选范围一次确认。 */
  const batchSetPointStatus = useCallback(async (status: RequirementPointStatus) => {
    const ids = selectedPointIds.map(Number);
    if (!ids.length) return;
    await batchUpdateRequirementPointStatus(ids, status);
    message.success(`已将 ${ids.length} 个需求点设为「${STATUS_MAP[status].label}」`);
    setSelectedPointIds([]);
    loadPoints();
  }, [selectedPointIds, loadPoints, message]);


  return {
    project, message, modal,
    searchParams, setSearchParams, docs, setDocs, docId, setDocId, docKeyword, setDocKeyword, protoDraftOpen, setProtoDraftOpen, docSort, setDocSort, points, setPoints, pointLoading, setPointLoading, pointsScrollY, setPointsScrollY, docOpen, setDocOpen, aiDrawerOpen, setAiDrawerOpen, editingDoc, setEditingDoc, focusRawOnOpen, setFocusRawOnOpen, rawPreview, setRawPreview, rawPreviewLoading, setRawPreviewLoading, rawPreviewFailed, setRawPreviewFailed, pointOpen, setPointOpen, editingPoint, setEditingPoint, pointFilter, setPointFilter, pointPage, setPointPage, pointSort, setPointSort, selectedPointIds, setSelectedPointIds, expandedPointIds, setExpandedPointIds, expandCache, setExpandCache, expandLoading, setExpandLoading, workbenchOpen, setWorkbenchOpen, workbenchCaseTaskId, setWorkbenchCaseTaskId, workbenchScope, setWorkbenchScope, batchGenOpen, setBatchGenOpen, batchGenPointIds, setBatchGenPointIds, batchGenTaskId, setBatchGenTaskId, qualityReport, setQualityReport, qualityCheckedAt, setQualityCheckedAt, qualityLoading, setQualityLoading, qualityOpen, setQualityOpen, summaryOpen, setSummaryOpen, docSummaryStatus, setDocSummaryStatus, commentOpen, setCommentOpen, commentPoint, setCommentPoint, pointCases, setPointCases, comments, setComments, commentText, setCommentText, commentSending, setCommentSending, pointTestPoints, setPointTestPoints, pointAnalysis, setPointAnalysis, pointAnalysisLoading, setPointAnalysisLoading, pointPolish, setPointPolish, pointPolishLoading, setPointPolishLoading, polishApplying, setPolishApplying, casePickerPoint, setCasePickerPoint, mapOpen, setMapOpen, scenarioOpen, setScenarioOpen, rawOpen, setRawOpen, protoOpen, setProtoOpen, protoInitialId, setProtoInitialId, rawFocusPointId, setRawFocusPointId, rawFocusSectionId, setRawFocusSectionId, rawFocusAnnotationId, setRawFocusAnnotationId, rawGenerating, setRawGenerating, docForm, pointForm, pointsTableRef, detailPaneRef, rawDraft, rawPreviewSeq, rawDraftTooLong, focusedPointKey, expandCacheRef, docIdRef, loadDocs, openProtoViewer, loadPoints, loadQuality, submitDoc, saveDoc, deleteDoc, requestDeleteDoc, savePoint, deletePoint, setPointStatus, batchSetPointStatus,
  };
}
