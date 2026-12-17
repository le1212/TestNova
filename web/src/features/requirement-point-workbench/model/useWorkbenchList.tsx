/** 测试点工作台：生成草稿勾选导入、行编辑与虚拟列表渲染。 */
import { useCallback, useMemo } from 'react';
import { consumeGenerationTask, importGeneratedCases } from '../../../entities/requirement';
import { endpointAssignNote, moduleAssignNote } from '../../../entities/requirement';
import type { TestPoint } from '../../../entities/requirement';
import { TestPointRow } from '../ui/TestPointRow';
import { NONE_POINT, composeClientDetail, pipelineStep, type WorkbenchListItem, type WorkbenchScopeType } from './workbenchShared';
import type { useWorkbenchData } from './useWorkbenchData';
import type { useWorkbenchExtraction } from './useWorkbenchExtraction';
import type { useWorkbenchSave } from './useWorkbenchSave';
import type { useWorkbenchGenerate } from './useWorkbenchGenerate';

export function useWorkbenchList(
  data: ReturnType<typeof useWorkbenchData>,
  extraction: ReturnType<typeof useWorkbenchExtraction>,
  save: ReturnType<typeof useWorkbenchSave>,
  generate: ReturnType<typeof useWorkbenchGenerate>,
) {
  const {
    tpList,
    setTpList,
    dirty,
    reviewInfo,
    genCases,
    setGenCases,
    modules,
    genSelected,
    setGenSelected,
    setGenCoveragePointIds,
    setGenTestPointCoverage,
    setGenCoverageCases,
    genStage,
    setGenStage,
    genLoading,
    setGenImporting,
    genTaskResultId,
    setGenTaskResultId,
    setPrecheck,
    selected,
    setSelected,
    expandedRows,
    setExpandedRows,
    scopeType,
    setScopeType,
    listScroller,
    setShowWholeDoc,
    listRef,
    listItemsRef,
    dirtyRef,
    genTaskResultIdRef,
    markDirty,
    scopePoint,
    docBaselineRef,
    showWholeDocRef,
    sliceRowsByScope,
    subsetKeyOf,
    scopeTypeRef,
    pendingConsumeIdsRef,
    consumeTasks,
    protoBoardNames,
    project,
    message,
    modal,
    docEndpointId,
    docEndpointName,
    points,
    scope,
    onCasesImported,
    onClose,
    setExtractionFailures,
    persistTestPoints,
    deleteTestPoint,
    assignPoint,
    toggleSelected,
  } = { ...data, ...extraction, ...save, ...generate };
  const importGenCases = async () => {
    const target = genCases.filter((_, index) => genSelected.has(index));
    if (!target.length) {
      message.warning('请先勾选要导入的用例');
      return;
    }
    const taskIdForImport = genTaskResultId;
    setGenImporting(true);
    try {
      // 文档已标端时继承给导入用例；服务端按「显式 → 同点沿用 → AI 提名 → 端名对齐」归属模块，涉及端参数端优先、空则 AI 提名
      const { data } = await importGeneratedCases({
        project_id: project?.id,
        cases: target,
        endpoint_ids: docEndpointId ? [docEndpointId] : [],
        generation_task_id: taskIdForImport,
      });
      const linked = Number(data.generation_linked) || target.filter((c) => c.requirement_point_id).length;
      const testPointsLinked = Number(data.test_points_linked) || 0;
      const endpointNote = docEndpointId && docEndpointName ? `，并归属端「${docEndpointName}」` : '';
      message.success(`已导入 ${data.inserted} 条用例，其中 ${linked} 条已关联需求点${testPointsLinked ? `、${testPointsLinked} 条已关联测试点` : ''}${endpointNote}${moduleAssignNote(data.modules)}${endpointAssignNote(data.endpoints)}`);
      if (taskIdForImport) {
        try {
          await consumeGenerationTask(taskIdForImport);
        } catch {
          message.warning('任务状态标记失败，重新打开工作台可能再次显示本次草稿');
        }
        genTaskResultIdRef.current = null;
        setGenTaskResultId(null);
      }
      setGenCases([]);
      setGenSelected(new Set());
      setGenCoveragePointIds([]);
      setGenCoverageCases([]);
      setGenTestPointCoverage(undefined);
      setSelected(new Set());
      setGenStage({ phase: 'settled', outcome: { inserted: data.inserted, linked, reused: 0 } });
      onCasesImported();
    } finally {
      setGenImporting(false);
    }
  };

  const setTpRow = useCallback((i: number, patch: Partial<TestPoint>) => {
    setTpList((prev) => prev.map((p, idx) => (idx === i ? { ...p, ...patch } : p)));
    markDirty();
  }, [markDirty]);

  /** 设计字段局部更新：detail 同步拼装，避免保存/评审读到与字段不一致的摘要。 */
  const setTpDesign = useCallback((i: number, patch: Partial<TestPoint>) => {
    setTpList((prev) => prev.map((p, idx) => {
      if (idx !== i) return p;
      const next = { ...p, ...patch };
      return { ...next, detail: composeClientDetail(next) };
    }));
    markDirty();
  }, [markDirty]);

  const toggleRowExpanded = useCallback((i: number) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  }, []);

  const addManualTestPoint = (prefill?: {
    title?: string;
    expected?: string;
    source_excerpt?: string;
    requirement_point_id?: number | null;
    requirement_point_title?: string | null;
  }) => {
    // 手动补充默认归属当前打开的需求点；覆盖对账带入时按片段所属需求点预填，避免用户再找一遍
    const manualPointId = prefill?.requirement_point_id ?? (scopeType === 'point' ? scope.pointId ?? null : null);
    const manualPointTitle = prefill?.requirement_point_title
      ?? (manualPointId != null ? points.find((point) => point.id === manualPointId)?.title ?? scopePoint?.title ?? null : null);
    setTpList((prev) => [...prev, {
      title: prefill?.title ?? '',
      category: '功能',
      detail: '',
      source: 'user',
      requirement_point_id: manualPointId,
      requirement_point_title: manualPointTitle,
      expected: prefill?.expected,
      source_excerpt: prefill?.source_excerpt,
    }]);
    // 归属点不在当前「指定需求点」作用域时，放开整份文档视图，保证新行可见可编辑
    if (prefill?.requirement_point_id != null && scopeType === 'point' && scope.pointId !== prefill.requirement_point_id) {
      setShowWholeDoc(true);
      showWholeDocRef.current = true;
    }
    markDirty();
    // 新行追加在列表尾部：滚动到可见并聚焦标题，避免用户点了「补测试点」却看不到落点
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const lastIndex = listItemsRef.current.length - 1;
      if (lastIndex < 0) return;
      listRef.current?.scrollToIndex(lastIndex, 'center');
      requestAnimationFrame(() => {
        const input = listScroller?.querySelector(`[data-index="${lastIndex}"] .requirements-wb-title`) as HTMLInputElement | null;
        input?.focus();
      });
    }));
  };

  const changeScopeType = (value: WorkbenchScopeType) => {
    const subsetChanged = subsetKeyOf(value) !== subsetKeyOf(scopeType);
    // 范围切换会改变可见行集合（指定点 ↔ 文档范围、勾选 ↔ 全部等）；有未保存修改时拦下，避免编辑被静默丢弃
    if (dirtyRef.current && subsetChanged) {
      message.warning('测试点有未保存的修改，请先保存后再切换提取范围');
      return;
    }
    if (!subsetChanged) {
      setScopeType(value);
      return;
    }
    setShowWholeDoc(false);
    showWholeDocRef.current = false;
    setScopeType(value);
    // 告警对应上一次提取的范围，换范围后不再适用，避免误导
    setExtractionFailures([]);
    // 范围变了：之前按旧范围生成的草稿不再对应当前范围，清掉本地草稿（任务保留在后台，可在原范围恢复）
    setGenCases([]);
    setPrecheck(null);
    setGenTestPointCoverage(undefined);
    setGenStage((prev) => (prev.phase === 'running' ? prev : { phase: 'idle' }));
    genTaskResultIdRef.current = null;
    setGenTaskResultId(null);
    // 子集换血：直接从文档基线按新范围重切（未保存已拦截，基线与列表一致），避免旧范围的行残留
    setTpList(sliceRowsByScope(docBaselineRef.current, value));
    listRef.current?.scrollToTop();
    setExpandedRows(new Set());
    setSelected(new Set());
  };

  /** 「显示整份文档」开关：临时放开范围裁剪看全部行；有未保存修改时拦下防换血丢编辑 */
  const toggleWholeDoc = (checked: boolean) => {
    if (checked === showWholeDocRef.current) return;
    if (dirtyRef.current) {
      message.warning('测试点有未保存的修改，请先保存后再切换显示范围');
      return;
    }
    showWholeDocRef.current = checked;
    setShowWholeDoc(checked);
    setTpList(sliceRowsByScope(docBaselineRef.current, scopeTypeRef.current));
    listRef.current?.scrollToTop();
    setExpandedRows(new Set());
    setSelected(new Set());
  };

  const handleClose = () => {
    if (dirtyRef.current) {
      modal.confirm({
        title: '测试点有未保存的修改',
        content: '关闭会丢失刚才的编辑，是否先保存？',
        okText: '保存并关闭',
        cancelText: '直接关闭',
        onOk: async () => { await persistTestPoints(true); onClose(); },
        onCancel: () => {
          // 显式丢弃：把已合并未保存的提取结果消费掉，避免下次打开又合并回来
          if (pendingConsumeIdsRef.current.size) {
            consumeTasks([...pendingConsumeIdsRef.current]);
            pendingConsumeIdsRef.current.clear();
          }
          onClose();
        },
      });
      return;
    }
    onClose();
  };

  const validCount = tpList.filter((p) => p.title?.trim()).length;
  const groups = useMemo(() => {
    const byId = new Map(points.map((p) => [p.id, p]));
    const map = new Map<string, { key: string; label: string; pointId: number | null; items: Array<{ row: TestPoint; index: number }> }>();
    tpList.forEach((row, index) => {
      const key = row.requirement_point_id ? `p${row.requirement_point_id}` : NONE_POINT;
      if (!map.has(key)) {
        map.set(key, {
          key,
          label: row.requirement_point_id ? byId.get(row.requirement_point_id)?.title || row.requirement_point_title || '未知需求点' : '未归类',
          pointId: row.requirement_point_id ?? null,
          items: [],
        });
      }
      map.get(key)!.items.push({ row, index });
    });
    // 未归类组排到最后，促使补全归属
    return [...map.values()].sort((a, b) => (a.pointId === null ? 1 : 0) - (b.pointId === null ? 1 : 0));
  }, [tpList, points]);

  /** 分组标题与行拍平成一个虚拟列表：上千个测试点只挂载视口附近的行。 */
  const listItems = useMemo(() => {
    const items: WorkbenchListItem[] = [];
    groups.forEach((group: any, groupIndex: number) => {
      items.push({ kind: 'group', key: `g:${group.key}`, label: group.label, count: group.items.length, first: groupIndex === 0 });
      group.items.forEach(({ row, index }: any, rowIndex: number) => {
        items.push({
          kind: 'row',
          key: `r:${row.id ?? `new-${index}`}`,
          row,
          index,
          firstInGroup: rowIndex === 0,
        });
      });
    });
    return items;
  }, [groups]);
  listItemsRef.current = listItems;
  const pointOptions = useMemo(() => points.map((point) => ({ value: point.id, label: point.title })), [points]);
  const listItemKey = useCallback((item: WorkbenchListItem) => item.key, []);

  const renderListItem = useCallback((item: WorkbenchListItem) => {
    if (item.kind === 'group') {
      return (
        <div className={`requirements-wb-group-head${item.first ? ' is-first' : ''}`}>
          <span className="requirements-wb-group-name">{item.label}</span>
          <span className="requirements-wb-group-count">{item.count} 个测试点</span>
        </div>
      );
    }
    return (
      <TestPointRow
        row={item.row}
        index={item.index}
        expanded={expandedRows.has(item.index)}
        selected={selected.has(item.index)}
        firstInGroup={item.firstInGroup}
        pointOptions={pointOptions}
        protoBoardNames={protoBoardNames}
        onToggleSelected={toggleSelected}
        onSetRow={setTpRow}
        onSetDesign={setTpDesign}
        onAssign={assignPoint}
        onToggleExpanded={toggleRowExpanded}
        onDelete={deleteTestPoint}
      />
    );
  }, [assignPoint, deleteTestPoint, expandedRows, pointOptions, protoBoardNames, selected, setTpDesign, setTpRow, toggleRowExpanded, toggleSelected]);

  const unlinkedCount = tpList.filter((p) => p.title?.trim() && !p.requirement_point_id).length;
  const pointTitleById = useMemo(() => new Map(points.map((p) => [p.id, p.title])), [points]);
  const review = reviewInfo?.review;

  const step = pipelineStep({
    hasPoints: tpList.length > 0,
    dirty,
    reviewed: Boolean(review) && !reviewInfo?.stale,
    genPhase: genStage.phase,
    genLoading,
  });

  return {
    importGenCases, setTpRow, setTpDesign, toggleRowExpanded, addManualTestPoint, changeScopeType, toggleWholeDoc, handleClose, validCount, groups, listItems, pointOptions, listItemKey, renderListItem, unlinkedCount, pointTitleById, review, step,
  };
}
