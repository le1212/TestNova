/**
 * 生成结果复核：工作台与需求管理批量生成共用同一套「逐条勾选、编辑、补生成、导入」交互。
 * 默认只勾选非重复项与无事实问题的条目；导入只提交勾选项，避免一次生成 100 条就必须整批落库。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App as AntApp, Button, Checkbox, Input, Modal, Pagination, Select, Space, Tag, Tooltip, TreeSelect } from 'antd';
import { DeleteOutlined, EditOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { GeneratedCase, RequirementPriority } from '../../../entities/requirement';
import { duplicateHint } from '../../../entities/requirement';
import { PRIORITY_OPTIONS } from '../../../entities/requirement';
import { buildModuleTree, type ModuleNode } from '../../../shared/api/client';

const CASE_TYPES = ['功能', '接口', '性能', '兼容', '安全'];
const REVIEW_PAGE_SIZE = 50;

/** 默认勾选：疑似重复与事实待核项默认跳过，其余全部纳入导入范围。
 *  事实待核（数值截断/断言冲突/归属存疑/判定不唯一）必须人工编辑确认后才勾选，避免错误用例静默入库。 */
export function defaultIncludedIndexes(cases: GeneratedCase[]): Set<number> {
  const included = new Set<number>();
  cases.forEach((item, index) => {
    if (!item.duplicate_of && !(item.blocking_issues?.length ?? 0)) included.add(index);
  });
  return included;
}

interface CaseDraft {
  title: string;
  priority: RequirementPriority;
  type: string;
  precondition: string;
  stepsText: string;
  expected: string;
  /** 用户覆写的模块（对标 MeterSphere 同步用例选模块）；null = 沿用 AI 提名 */
  moduleId: number | null;
}

function toDraft(item: GeneratedCase): CaseDraft {
  return {
    title: item.title || '',
    priority: (item.priority || 'P2') as RequirementPriority,
    type: item.type || '功能',
    precondition: String(item.precondition || ''),
    stepsText: (Array.isArray(item.steps) ? item.steps : String(item.steps || '').split(/\r?\n/)).filter(Boolean).join('\n'),
    expected: String(item.expected || ''),
    moduleId: item.module_id ?? null,
  };
}

interface GeneratedCaseReviewProps {
  cases: GeneratedCase[];
  /** 覆盖率统计用的原始生成结果：用户删除/编辑的是导入草稿，不应改变「本次生成了哪些点」的口径 */
  coverageCases?: GeneratedCase[];
  /** 需求点 id → 标题，用于展示归属与覆盖率 */
  pointTitleById: Map<number, string>;
  /** 本次生成覆盖的需求点 id（去重前由调用方传入，组件内去重） */
  scopePointIds: number[];
  selected: Set<number>;
  onSelectedChange: (next: Set<number>) => void;
  onChange: (next: GeneratedCase[]) => void;
  importing: boolean;
  onImport: () => void;
  /** 未覆盖点补生成；不传则不展示入口 */
  onRetryUncovered?: (uncoveredPointIds: number[]) => void;
  retrying?: boolean;
  /** 新一批生成结果的标识：变化时回到第 1 页，避免沿用上一批的分页位置 */
  resetKey?: number | string | null;
  /** 项目模块树（覆写模块归属用）；不传则模块只读 */
  modules?: ModuleNode[];
}

export default function GeneratedCaseReview({
  cases,
  coverageCases,
  pointTitleById,
  scopePointIds,
  selected,
  onSelectedChange,
  onChange,
  importing,
  onImport,
  onRetryUncovered,
  retrying = false,
  resetKey = null,
  modules,
}: GeneratedCaseReviewProps) {
  const { message } = AntApp.useApp();
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [draft, setDraft] = useState<CaseDraft | null>(null);
  /** 一次生成可能有上千条：分页挂载，避免复核页一打开就渲染整批受控组件。 */
  const [page, setPage] = useState(1);
  const listRef = useRef<HTMLDivElement>(null);

  const pointCoverage = useMemo(() => {
    const counts = new Map<number, number>();
    for (const item of coverageCases ?? cases) {
      const pointId = Number(item.requirement_point_id);
      if (Number.isInteger(pointId) && pointId > 0) counts.set(pointId, (counts.get(pointId) || 0) + 1);
    }
    return [...new Set(scopePointIds)]
      .filter((id) => Number.isInteger(id) && id > 0)
      .map((id) => ({ id, title: pointTitleById.get(id) || `需求点 #${id}`, count: counts.get(id) || 0 }));
  }, [cases, coverageCases, pointTitleById, scopePointIds]);
  const uncovered = pointCoverage.filter((item) => item.count === 0);
  const selectedCount = cases.filter((_, index) => selected.has(index)).length;
  const blockingCount = cases.filter((item) => (item.blocking_issues?.length ?? 0) > 0).length;
  const linkedCount = cases.filter((item, index) => selected.has(index) && item.requirement_point_id).length;
  const pageCount = Math.max(1, Math.ceil(cases.length / REVIEW_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageStart = (currentPage - 1) * REVIEW_PAGE_SIZE;
  const pageCases = cases.slice(pageStart, pageStart + REVIEW_PAGE_SIZE);
  useEffect(() => {
    if (page !== currentPage) setPage(currentPage);
  }, [page, currentPage]);
  useEffect(() => {
    setPage(1);
  }, [resetKey]);

  const goPage = (next: number) => {
    setPage(next);
    requestAnimationFrame(() => listRef.current?.scrollIntoView({ block: 'nearest' }));
  };

  const toggle = (index: number) => {
    const next = new Set(selected);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    onSelectedChange(next);
  };

  const openEditor = (index: number) => {
    setEditingIndex(index);
    setDraft(toDraft(cases[index]));
  };

  const closeEditor = () => {
    setEditingIndex(null);
    setDraft(null);
  };

  const saveEditor = () => {
    if (editingIndex == null || !draft) return;
    const title = draft.title.trim();
    if (!title) {
      message.warning('用例标题不能为空');
      return;
    }
    const steps = draft.stepsText.split(/\r?\n/).map((step) => step.trim()).filter(Boolean);
    const moduleNameById = new Map((modules ?? []).map((m) => [m.id, m.name] as [number, string]));
    const overridden = draft.moduleId != null && moduleNameById.has(draft.moduleId);
    onChange(cases.map((item, index) => (index === editingIndex ? {
      ...item,
      title,
      priority: draft.priority,
      type: draft.type,
      precondition: draft.precondition.trim(),
      steps,
      expected: draft.expected.trim(),
      // 用户覆写模块：同时写展示名与覆写标记（服务端 override 层：覆写最高且带动同点）
      ...(overridden && draft.moduleId != null ? { module_id: draft.moduleId, module_name: moduleNameById.get(draft.moduleId) || item.module_name, module_override_id: draft.moduleId } : {}),
      ...(draft.moduleId == null && item.module_override_id ? { module_override_id: null } : {}),
      // 用户逐条编辑保存即视为人工确认：清除事实问题标记并纳入导入范围
      blocking_issues: [],
    } : item)));
    onSelectedChange(new Set([...selected, editingIndex]));
    message.success('已保存修改并标记为人工确认，该条纳入导入范围');
    closeEditor();
  };

  const remove = (index: number) => {
    const nextSelected = new Set<number>();
    selected.forEach((value) => {
      if (value < index) nextSelected.add(value);
      else if (value > index) nextSelected.add(value - 1);
    });
    onChange(cases.filter((_, itemIndex) => itemIndex !== index));
    onSelectedChange(nextSelected);
  };

  return (
    <div className="requirements-wb-gencases">
      <Alert
        type={blockingCount ? 'warning' : 'success'}
        showIcon
        message={`AI 已生成 ${cases.length} 条用例，已选 ${selectedCount} 条${linkedCount ? `（${linkedCount} 条将自动关联需求点）` : ''}${blockingCount ? `；${blockingCount} 条事实待核，已默认跳过，请逐条核对后手动勾选` : ''}`}
        description={pointCoverage.length ? (
          <div className="requirements-wb-gen-coverage">
            <span>需求点覆盖 {pointCoverage.length - uncovered.length}/{pointCoverage.length}</span>
            {uncovered.length > 0 && (
              <span className="requirements-wb-gen-uncovered">
                未覆盖：{uncovered.slice(0, 3).map((item) => item.title).join('、')}
                {uncovered.length > 3 ? ` 等 ${uncovered.length} 个需求点` : ''}
              </span>
            )}
          </div>
        ) : undefined}
      />
      <div className="requirements-wb-gen-toolbar">
        <Button size="small" onClick={() => onSelectedChange(defaultIncludedIndexes(cases))}>全选可用项</Button>
        <Button size="small" onClick={() => onSelectedChange(new Set())}>取消全选</Button>
        <span className="requirements-wb-gen-count">已选 {selectedCount} / {cases.length}</span>
        <span className="requirements-wb-gen-spacer" />
        {uncovered.length > 0 && onRetryUncovered && (
          <Tooltip title="只把没有任何生成用例的需求点重新送进生成管线；当前未导入草稿会被替换">
            <Button
              size="small"
              icon={<ThunderboltOutlined />}
              loading={retrying}
              onClick={() => onRetryUncovered(uncovered.map((item) => item.id))}
            >
              补生成未覆盖点（{uncovered.length}）
            </Button>
          </Tooltip>
        )}
      </div>
      <div className="requirements-wb-gen-list" ref={listRef}>
        {pageCases.map((item, offset) => {
          const index = pageStart + offset;
          const included = selected.has(index);
          return (
            <div className={`requirements-wb-gen-row${included ? '' : ' is-unselected'}`} key={`${item.title}-${index}`}>
              <Checkbox checked={included} onChange={() => toggle(index)} aria-label="选择导入" />
              <span className="requirements-wb-gen-title" title={item.title}>{item.title}</span>
              {item.duplicate_of && (
                <Tooltip title={duplicateHint(item)}>
                  <Tag color="orange">疑似重复</Tag>
                </Tooltip>
              )}
              <Tag className={`requirements-priority-tag requirements-priority-${(item.priority || 'P2').toLowerCase()}`}>{item.priority || 'P2'}</Tag>
              {item.blocking_issues && item.blocking_issues.length > 0 && (
                <Tooltip title={`事实待核（默认不导入）：${item.blocking_issues.join('；')}。请点编辑修正后保存，或跳过该条。`}>
                  <Tag color="red">事实待核</Tag>
                </Tooltip>
              )}
              {item.quality_issues && item.quality_issues.length > 0 && (
                <Tooltip title={`详细度提示：${item.quality_issues.join('；')}。可编辑补齐，或跳过该条后补生成。`}>
                  <Tag color="orange">待补全</Tag>
                </Tooltip>
              )}
              {item.module_name && (
                <Tooltip title="AI 从项目模块清单提名，导入时服务端校验归属">
                  <Tag className="requirements-wb-gen-module">{item.module_name}</Tag>
                </Tooltip>
              )}
              {item.endpoint_names && item.endpoint_names.length > 0 && (
                <Tooltip title="AI 提名的涉及端，导入时服务端校验">
                  <Tag className="requirements-wb-gen-endpoints">{item.endpoint_names.join('/')}</Tag>
                </Tooltip>
              )}
              <span className="requirements-wb-gen-point">{item.requirement_point_id ? pointTitleById.get(item.requirement_point_id) || '关联需求点' : '未关联'}</span>
              <Space size={4} className="requirements-wb-gen-row-actions">
                <Tooltip title="编辑用例">
                  <Button size="small" type="text" icon={<EditOutlined />} aria-label="编辑用例" onClick={() => openEditor(index)} />
                </Tooltip>
                <Tooltip title="跳过这条，不导入">
                  <Button size="small" type="text" icon={<DeleteOutlined />} aria-label="跳过这条" onClick={() => remove(index)} />
                </Tooltip>
              </Space>
            </div>
          );
        })}
        {pageCount > 1 && (
          <div className="requirements-wb-gen-pager">
            <span>第 {currentPage} / {pageCount} 页 · 本页 {pageCases.length} 条</span>
            <Pagination
              size="small"
              current={currentPage}
              pageSize={REVIEW_PAGE_SIZE}
              total={cases.length}
              showSizeChanger={false}
              onChange={goPage}
            />
          </div>
        )}
      </div>
      <Button
        className="requirements-wb-gen-import"
        type="primary"
        size="small"
        loading={importing}
        disabled={!selectedCount}
        onClick={onImport}
      >
        导入用例库（{selectedCount} 条）
      </Button>

      <Modal
        title="编辑生成用例"
        open={editingIndex != null}
        onCancel={closeEditor}
        onOk={saveEditor}
        okText="保存"
        cancelText="取消"
        destroyOnClose
      >
        {draft && (
          <div className="requirements-wb-gen-editor">
            <label>
              <span>标题</span>
              <Input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
            </label>
            <div className="requirements-wb-gen-editor-row">
              <label>
                <span>优先级</span>
                <Select
                  value={draft.priority}
                  options={PRIORITY_OPTIONS.map((value) => ({ value, label: value }))}
                  onChange={(value) => setDraft({ ...draft, priority: value })}
                />
              </label>
              <label>
                <span>类型</span>
                <Select
                  value={draft.type}
                  options={CASE_TYPES.map((value) => ({ value, label: value }))}
                  onChange={(value) => setDraft({ ...draft, type: value })}
                />
              </label>
            </div>
            {modules && modules.length > 0 && (
              <label>
                <span>归属模块</span>
                <TreeSelect
                  value={draft.moduleId ?? undefined}
                  allowClear
                  placeholder="AI 提名或未分类"
                  treeData={buildModuleTree(modules)}
                  onChange={(value) => setDraft({ ...draft, moduleId: typeof value === 'number' ? value : null })}
                />
              </label>
            )}
            <label>
              <span>前置条件</span>
              <Input.TextArea value={draft.precondition} autoSize={{ minRows: 2, maxRows: 4 }} onChange={(event) => setDraft({ ...draft, precondition: event.target.value })} />
            </label>
            <label>
              <span>步骤（一行一步）</span>
              <Input.TextArea value={draft.stepsText} autoSize={{ minRows: 4, maxRows: 10 }} onChange={(event) => setDraft({ ...draft, stepsText: event.target.value })} />
            </label>
            <label>
              <span>预期结果</span>
              <Input.TextArea value={draft.expected} autoSize={{ minRows: 2, maxRows: 6 }} onChange={(event) => setDraft({ ...draft, expected: event.target.value })} />
            </label>
          </div>
        )}
      </Modal>
    </div>
  );
}
