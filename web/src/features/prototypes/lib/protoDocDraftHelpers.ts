/** 原型需求草稿：章节/原型/文档纯函数。 */
import type { MergeGroup, ProtoDocSection, PrototypeRef, RawSection, RequirementDocLite, PrototypeRow } from '../model/protoDocTypes';

let sectionUidSeed = 0;

export function toSections(raw: RawSection[]): ProtoDocSection[] {
  return (raw || []).map((section) => ({ ...section, uid: ++sectionUidSeed, mergedCount: 0 }));
}

export function planSignature(
  sections: ProtoDocSection[],
  mode: 'append' | 'create',
  targetId: number | null,
  sourceBoardIds: number[]
): string {
  return JSON.stringify([
    mode,
    targetId,
    [...sourceBoardIds].sort((a, b) => a - b),
    sections.map((section) => [section.title, section.content, section.board_ids]),
  ]);
}

export function formatSimilarity(score: number | null | undefined): string {
  return `${Math.round(Number(score || 0) * 100)}%`;
}

export function prototypeNames(refs: PrototypeRef[]): string {
  return refs.map((item) => item.name).join('、') || '未知原型';
}

export function normalizeDocName(name: string): string {
  return String(name || '').replace(/\s+/g, '').toLowerCase();
}

/**
 * 默认落库目标：只在该原型生成的文档里选，选不到就默认新建。
 *
 * 绝不能默认追加到「最近更新的文档」——项目里存在多份需求文档时，那份文档很可能属于另一个
 * 原型，确认后会把两个模块的章节混进同一份文档（事故根因）。优先级：
 * 1. 只归属该原型的文档（章节↔画板绑定没有混入其他原型）；
 * 2. 命名能对上原型的文档（存量已混写文档的兜底：如「XX-小程序 需求」）。
 */
export function defaultTargetFor(
  docs: RequirementDocLite[],
  prototype: PrototypeRow | undefined
): { mode: 'append' | 'create'; targetId: number | null } {
  if (!prototype) return { mode: 'create', targetId: null };
  const bound = docs.filter((doc) => (doc.prototype_ids || []).includes(prototype.id));
  if (!bound.length) return { mode: 'create', targetId: null };
  const exclusive = bound.find((doc) => (doc.prototype_ids || []).length === 1);
  const nameKey = prototype.name.replace(/\s+/g, '').toLowerCase();
  const named = nameKey
    ? bound.find((doc) => doc.name.replace(/\s+/g, '').toLowerCase().includes(nameKey))
    : undefined;
  return { mode: 'append', targetId: (exclusive || named || bound[0]).id };
}

/** 请求失败的可读归因：服务端 error 字段优先，缺失时带上 HTTP 状态码；无响应按网络失败处理，不留无信息量的纯兜底文案 */
export function describeRequestError(error: unknown, fallback: string): string {
  const response = (error as { response?: { status?: number; data?: { error?: string } } })?.response;
  if (!response) return `${fallback}：无法连接服务器，请检查服务是否可用`;
  return response.data?.error || `${fallback}（HTTP ${response.status}）`;
}

/** 草稿内同标题合并：内容与画板并入保留章节，被合并项从预览中移除（内容已在保留项里可见可编辑） */
export function applyMergeGroups(sections: ProtoDocSection[], groups: MergeGroup[]): ProtoDocSection[] {
  if (!groups.length) return sections;
  const groupByKeep = new Map(groups.map((group) => [group.keep_index, group]));
  const mergedAway = new Set(groups.flatMap((group) => group.merge_indexes));
  const next: ProtoDocSection[] = [];
  sections.forEach((section, index) => {
    if (mergedAway.has(index)) return;
    const group = groupByKeep.get(index);
    next.push(group
      ? { ...section, content: group.content, board_ids: group.board_ids, mergedCount: section.mergedCount + group.merge_indexes.length }
      : section);
  });
  return next.length === sections.length ? sections : next;
}

export interface ProtoDocDraftModalProps {
  open: boolean;
  projectId: number;
  /** 从原型查看器进入时预选该原型，避免默认落到别的原型/画板上 */
  initialPrototypeId?: number | null;
  onClose: () => void;
  /** 落库成功回调：新建或追加后的目标文档 id 与名称，需求页用于刷新并选中文档 */
  onCreated?: (_requirementId: number, name: string, _appended: boolean) => void;
}
