/** 测试点工作台：类型、常量与纯函数。 */
import type { PersistedTestPoint, RequirementPoint, TestPoint } from '../../../entities/requirement';
import { PRIORITY_OPTIONS, parseRequirementSections } from '../../../entities/requirement';

export const TEST_POINT_CATEGORIES = ['功能', '等价类', '边界值', '决策表', '状态迁移', '场景', '异常', '因果图', '正交组合', '探索性', '兼容', '性能', '安全', '交互', '可用性'];
export const TEST_POINT_TECHNIQUES = ['等价类', '边界值', '决策表', '状态迁移', '场景', '错误推测', '正交组合', '因果图', '探索性', '无'];
export const NONE_POINT = 'none';
/** 折叠行（标题 + 两个下拉 + 操作按钮）的实测高度约 41px；44 仅用于未测量行的占位估算。 */
export const TEST_POINT_ROW_ESTIMATE = 44;
export const CATEGORY_OPTIONS = TEST_POINT_CATEGORIES.map((value: any) => ({ value, label: value }));
export const TECHNIQUE_OPTIONS = TEST_POINT_TECHNIQUES.map((value) => ({ value, label: value }));
export const PRIORITY_SELECT_OPTIONS = PRIORITY_OPTIONS.map((value) => ({ value, label: value }));

/** 与服务端 composeTestPointDetail 同口径：字段变化后 detail 立即同步，AI 评审与列表摘要不会读到旧值。 */
export function composeClientDetail(point: Partial<TestPoint>): string {
  if (!point.method && !point.test_data && !point.expected) return point.detail || '';
  return `方法：${point.method || point.title || ''}；数据/条件：${point.test_data || '按需求给出的有效数据'}；预期：${point.expected || '按需求定义的可观察结果'}`;
}

export type WorkbenchScopeType = 'uncovered' | 'missing' | 'all' | 'selected' | 'point';

export interface WorkbenchScope {
  type: WorkbenchScopeType;
  /** type='point' 时生效 */
  pointId?: number;
  /** type='selected' 时生效 */
  selectedIds?: number[];
}

export type WorkbenchListItem =
  | { kind: 'group'; key: string; label: string; count: number; first: boolean }
  | { kind: 'row'; key: string; row: TestPoint; index: number; firstInGroup: boolean };

export interface TestPointWorkbenchDrawerProps {
  open: boolean;
  docId: number | null;
  docName: string;
  /** 文档端归属（迁移042）：生成用例导入时继承给涉及端 */
  docEndpointId?: number | null;
  docEndpointName?: string | null;
  /** 文档原文：从原型提取测试点时由阅读器同一套解析切章节，与阅读器/批注锚点零漂移 */
  docRawContent?: string;
  points: RequirementPoint[];
  scope: WorkbenchScope;
  /** 通知深链携带的用例生成任务 id：打开后直接恢复该任务的进度/结果 */
  caseTaskId?: number | null;
  /** 深链任务已接管（父组件清除 URL 参数，避免重复触发） */
  onCaseTaskHandled?: () => void;
  onClose: () => void;
  /** 生成用例导入成功后回调（父组件刷新需求点与文档的覆盖统计） */
  onCasesImported: () => void;
}

export function toTestPoint(row: PersistedTestPoint): TestPoint {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    detail: row.detail,
    source: row.source,
    requirement_point_id: row.requirement_point_id ?? null,
    requirement_point_title: row.requirement_point_title ?? null,
    priority: row.priority,
    technique: row.technique,
    precondition: row.precondition,
    method: row.method,
    test_data: row.test_data,
    expected: row.expected,
    source_excerpt: row.source_excerpt,
    source_ref: row.source_ref,
    quality_status: row.quality_status,
    merged_from: row.merged_from ?? null,
    prototype_board_id: row.prototype_board_id ?? null,
  };
}


export function pickRowsByIdentity(sourceList: TestPoint[], wanted: TestPoint[]): TestPoint[] {
  const wantedIds = new Set(wanted.map((row) => row.id).filter((id): id is number => typeof id === 'number'));
  const keyCounts = new Map<string, number>();
  for (const row of wanted) {
    const key = `${row.requirement_point_id ?? 'x'}::${row.title}`;
    keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
  }
  return sourceList.filter((row) => {
    if (row.id != null && wantedIds.has(row.id)) return true;
    const key = `${row.requirement_point_id ?? 'x'}::${row.title}`;
    const remaining = keyCounts.get(key) || 0;
    if (remaining <= 0) return false;
    keyCounts.set(key, remaining - 1);
    return true;
  });
}

/** 绑定行（GET /prototypes/links）的抽屉侧最小字段集 */
export interface WorkbenchProtoLink {
  id: number;
  prototype_id: number;
  board_id: number | null;
  board_name: string;
  section_id: string | null;
  section_title: string | null;
  drifted: number;
  image_url?: string;
}

/** 原型提取的任务结果行：带章节/画板溯源 */
export interface ProtoTaskPoint {
  point: string;
  category?: string;
  detail?: string;
  section_id?: string | null;
  board_id?: number | null;
}

/** 从绑定行 + 原文构建提取分组：同一章节下的多张画板聚合为状态变体组（服务端逐组一次视觉调用）。
 *  章节文本用阅读器同一套 parseRequirementSections 解析——解析器只有前端一套，服务端不做第二份。 */
export function buildProtoGroups(rawContent: string, links: WorkbenchProtoLink[]): Array<{ section_id: string | null; section_title: string; text: string; boards: Array<{ id: number; name: string }> }> {
  const model = parseRequirementSections(rawContent || '');
  const sectionById = new Map(model.sections.map((s: any) => [s.id, s]));
  const groupMap = new Map<string, { section_id: string | null; section_title: string; text: string; boards: Array<{ id: number; name: string }> }>();
  for (const link of links) {
    if (!link.board_id || link.drifted) continue; // 漂移绑定指向不存在的画板，无法取图
    const section = link.section_id ? sectionById.get(link.section_id) : undefined;
    const key = link.section_id || '__doc__';
    if (!groupMap.has(key)) {
      const text = section ? `${section.title}\n${section.body}`.trim().slice(0, 8000) : '';
      groupMap.set(key, {
        section_id: link.section_id,
        section_title: link.section_title || section?.title || '文档级绑定',
        text,
        boards: [],
      });
    }
    const group = groupMap.get(key)!;
    if (group.boards.length < 6) group.boards.push({ id: link.board_id, name: link.board_name });
  }
  return [...groupMap.values()];
}

/** 测试点去重身份键：归一化标题 + 归属需求点，与服务端提取合并的口径一致。 */
export function testPointKey(title: string, requirementPointId: number | null | undefined): string {
  return `${String(title || '').replace(/[\s，,。；;：:（）()【】\[\]\-—·、]/g, '').toLowerCase()}|${requirementPointId ?? ''}`;
}

/** 生成环节的收尾结果：用例导入成功、或用户明确沿用已有用例后写入。 */
export interface GenOutcome {
  /** 本次导入的用例条数 */
  inserted: number;
  /** 其中已关联需求点的条数 */
  linked: number;
  /** 沿用已有用例时该需求点既有的关联用例数（本次不导入新用例） */
  reused: number;
}

/** 生成用例环节的状态：idle 未进入 / running 已进入未收尾（生成中、待预检决策、待导入）/ settled 已收尾。
    阶段与收尾结果同属一个值，settled 必然带结果，不会出现「显示已完成却没有说明」的半截状态。 */
export type GenStage =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'failed'; reason: string }
  | { phase: 'settled'; outcome: GenOutcome };

/** 流水线步骤：步骤条展示与「是否已走完」判定共用同一份定义，避免两处各写一遍。 */
export const PIPELINE_STEPS = [
  { title: '提取测试点' },
  { title: '核对归属并保存' },
  { title: 'AI 评审' },
  { title: '生成用例并导入' },
];

/** 流水线当前步骤（Steps 的 current）：0 提取 → 1 核对归属并保存 → 2 AI 评审 → 3 生成用例并导入；
    返回 PIPELINE_STEPS.length 即越出步骤数，四步全部判为 finish。
    收尾不能由待导入草稿（genCases）反推：草稿导入成功即被清空、「沿用已有用例」路径更是从未产生过草稿，
    反推会让步骤条退回「AI 评审」，故生成环节阶段单独记。 */
export function pipelineStep(input: {
  hasPoints: boolean;
  dirty: boolean;
  reviewed: boolean;
  genPhase: GenStage['phase'];
  /** 生成请求进行中也算已进入生成环节，否则等待结果的这段时间步骤条会停在「AI 评审」 */
  genLoading: boolean;
}): number {
  if (!input.hasPoints) return 0;
  if (input.dirty) return 1;
  if (input.genLoading || input.genPhase === 'running') return 3;
  if (input.genPhase === 'settled') return PIPELINE_STEPS.length;
  return input.reviewed ? 3 : 2;
}
