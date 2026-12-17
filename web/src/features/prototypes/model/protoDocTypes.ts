/** 原型需求草稿：类型与常量。 */

export interface PrototypeBoardLite {
  id: number;
  name: string;
}

export interface RawSection {
  title: string;
  content: string;
  /** 业务模块分类（AI 生成时给出，可在预览中修改；落库为需求点分类） */
  category?: string;
  /** 章节优先级 P0-P3（AI 生成时给出，可在预览中修改） */
  priority?: string;
  board_ids: number[];
}

/** 预览中的章节：uid 是弹窗内的稳定标识（计划与动作按 uid 关联，删除/合并后索引变化也不串） */
export interface ProtoDocSection extends RawSection {
  uid: number;
  /** 草稿内同标题章节自动合并的数量（仅展示） */
  mergedCount: number;
}

export interface DraftResult {
  title?: string;
  sections: RawSection[];
  failures?: string[];
}

export interface TaskView {
  id: number;
  kind: string;
  status: 'running' | 'succeeded' | 'failed' | 'canceled';
  error: string | null;
  failures: string[];
  /** proto_doc 任务的结果对象（服务端任务视图统一放在 points 字段） */
  points: DraftResult | null;
  /** proto_doc 任务的画板范围与来源原型：恢复未消费草稿时用于展示来源、定位默认落库文档 */
  scope?: {
    name?: string;
    prototype_id?: number | null;
    prototype_name?: string;
    board_ids?: number[];
    board_names?: string[];
  } | null;
  consumed: boolean;
}

export interface RequirementDocLite {
  id: number;
  name: string;
  /** 该文档已绑定过的原型（来自章节↔画板绑定）：用于把草稿默认落到同一原型的文档 */
  prototype_ids?: number[];
}

export interface PrototypeRef {
  id: number;
  name: string;
}

export type PrototypeConflict = 'mixed_draft' | 'target_mismatch' | null;

export interface PrototypeGuardState {
  draft: PrototypeRef[];
  target: PrototypeRef[];
  conflict: PrototypeConflict;
  suggestedId: number | null;
}

export const EMPTY_GUARD: PrototypeGuardState = { draft: [], target: [], conflict: null, suggestedId: null };

export type SectionAction = 'update' | 'add' | 'skip';
export type MatchReason = 'exact_title' | 'title_similarity' | 'content_similarity';

export interface PlanSection {
  index: number;
  title: string;
  action: SectionAction;
  reason: MatchReason | null;
  matched_section_id: string | null;
  matched_title: string | null;
  matched_level: number | null;
  similarity: number | null;
  unchanged: boolean;
  merged_into_index: number | null;
  merged_count: number;
  merged_indexes: number[];
  similar_to_index: number | null;
  similar_similarity: number | null;
}

export interface MergeGroup {
  keep_index: number;
  merge_indexes: number[];
  content: string;
  board_ids: number[];
}

export interface MergePlanResponse {
  target: { id: number; name: string } | null;
  existing_sections: Array<{ id: string; title: string; level: number }>;
  sections: PlanSection[];
  merged: MergeGroup[];
  conflicts: Array<{ index: number; title: string; existing_section_id: string; existing_title: string }>;
  summary: { update: number; add: number; skip: number; unchanged: number; merged: number };
  draft_prototypes: PrototypeRef[];
  target_prototypes: PrototypeRef[];
  prototype_conflict: PrototypeConflict;
  suggested_requirement_id: number | null;
}

export interface SectionDecision {
  action: SectionAction;
  targetSectionId: string | null;
  /** 目标章节标题快照：并发编辑后服务端据此确认目标仍是同一章节 */
  targetSectionTitle: string | null;
  /** 用户主动改过动作：重新校验时保留，不被服务端建议覆盖 */
  manual: boolean;
}

export interface ConflictView {
  uid: number;
  index: number;
  title: string;
  existingSectionId: string | null;
  existingTitle: string | null;
}

export interface ConfirmResult {
  noop?: boolean;
  id: number | null;
  name: string;
  appended: boolean;
  updated: number;
  added: number;
  skipped: number;
  section_count: number;
  point_count: number;
  points_updated: number;
  linked: number;
  annotations_affected: number;
  unlocated?: Array<{ kind: string; title: string }>;
  raw_chars: number;
}

/** 轮询间隔（毫秒）；单批 3 板 × 若干批的生成时长通常 20~90 秒 */
export const POLL_INTERVAL_MS = 3000;
/** 章节比对防抖：连续输入标题/正文时只发最后一次预检 */
export const PLAN_DEBOUNCE_MS = 350;

/** 章节 uid：模块级自增，弹窗重复打开也不会与上一轮草稿撞号 */

export type { PrototypeRow } from '../types';
