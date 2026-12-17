/**
 * 原型草稿落库的「草稿 ↔ 目标文档」原型归属判定。
 *
 * 背景（事故根因）：项目存在多份需求文档时，旧弹窗只要发现「项目里有文档」就默认
 * 「追加到最近更新的文档」，与本次生成所用的原型无关。用户为原型 B 生成草稿并确认后，
 * B 的章节会写进原型 A 的文档，两份需求互相混入（docMerge 只能保证章节不重名，
 * 无法判断「这份文档根本不属于这个原型」）。
 *
 * 本模块只做只读归属查询与冲突判定：
 * - 草稿原型：由本次草稿的画板反查 prototype_boards.prototype_id。来源画板是权威事实——
 *   模型逐章标注的 board_ids 可能为空，因此调用方要把任务的画板范围一起传入；
 * - 文档原型：requirement_board_links 里该文档已绑定的原型；
 * - 冲突：草稿原型与文档已有原型没有交集 → 该文档与草稿无关，禁止写入；
 *   草稿自身跨多个原型 → 一次落库只允许一个原型，禁止把两个模块揉进一份文档。
 */
import {
  findDraftTaskScope,
  listCandidateDocumentsForPrototype,
  listPrototypeRefsOfBoards,
  listPrototypeRefsOfDocument,
} from '../repositories/prototypes.js';

export interface PrototypeRef {
  id: number;
  name: string;
}

/** 冲突类型：mixed_draft = 草稿混入多个原型；target_mismatch = 目标文档属于其他原型 */
export type PrototypeConflict = 'mixed_draft' | 'target_mismatch' | null;

export interface PrototypeGuard {
  draft_prototypes: PrototypeRef[];
  target_prototypes: PrototypeRef[];
  prototype_conflict: PrototypeConflict;
  /** 与草稿原型匹配的候选文档（仅用于冲突提示，不自动切换目标） */
  suggested_requirement_id: number | null;
}

/** 画板 id 入参归一化：只保留正整数并去重（非法值静默丢弃，与既有入参处理一致） */
export function normalizeBoardIds(raw: unknown): number[] {
  const list = Array.isArray(raw) ? raw : [];
  return [...new Set(list.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0))];
}

/** 守卫查询上限：草稿最多 60 个画板，500 已远超合法范围，仅用于挡住超长入参 */
const MAX_GUARD_BOARD_IDS = 500;

/**
 * 草稿任务的服务端画板范围：任务由服务端创建、scope_json 由服务端写入，比客户端回传的
 * source_board_ids 更权威。伪造/遗漏 source_board_ids 时仍能按真实任务范围判定原型归属。
 * 只接受当前项目、当前用户创建的 proto_doc 任务；不匹配一律按「无任务」处理（不阻断旧草稿）。
 */
export async function boardIdsOfDraftTask(taskId: unknown, projectId: number, userId: number | null): Promise<number[]> {
  const id = Number(taskId);
  if (!Number.isInteger(id) || id <= 0) return [];
  const row = await findDraftTaskScope(id);
  if (!row || row.kind !== 'proto_doc' || row.project_id !== projectId) return [];
  if ((row.created_by_user_id ?? 0) !== (userId ?? 0)) return [];
  try {
    const scope = JSON.parse(row.scope_json || '{}') as { board_ids?: unknown };
    return normalizeBoardIds(scope?.board_ids);
  } catch {
    return [];
  }
}

/** 画板所属原型：按项目过滤，跨项目/已删除画板天然被排除 */
export async function prototypeRefsOfBoards(projectId: number, boardIds: number[]): Promise<PrototypeRef[]> {
  const ids = normalizeBoardIds(boardIds).slice(0, MAX_GUARD_BOARD_IDS);
  if (!ids.length) return [];
  return listPrototypeRefsOfBoards(projectId, ids);
}

/** 文档已绑定过的原型（章节↔画板绑定是文档归属的事实来源） */
export async function prototypeRefsOfDocument(requirementId: number): Promise<PrototypeRef[]> {
  return listPrototypeRefsOfDocument(requirementId);
}

/**
 * 该原型的候选文档：优先「命名能对上原型」的文档（如「XX-小程序 需求」），
 * 其次只归属该原型的文档，最后按最近更新兜底。只用于冲突后的跳转建议。
 */
export async function suggestedDocumentForPrototype(projectId: number, prototype: PrototypeRef): Promise<number | null> {
  const rows = await listCandidateDocumentsForPrototype(projectId, prototype.id);
  if (!rows.length) return null;
  const nameKey = prototype.name.replace(/\s+/g, '').toLowerCase();
  const named = nameKey ? rows.find((row) => row.name.replace(/\s+/g, '').toLowerCase().includes(nameKey)) : undefined;
  const exclusive = rows.find((row) => Number(row.prototype_count) === 1);
  return Number((named || exclusive || rows[0]).id);
}

/** 落库前守卫：草稿原型与目标文档原型必须相容；跨原型写入一律 409。 */
export async function prototypeGuard(
  projectId: number,
  targetRequirementId: number | null,
  boardIds: number[],
): Promise<PrototypeGuard> {
  const draft = await prototypeRefsOfBoards(projectId, boardIds);
  const target = targetRequirementId ? await prototypeRefsOfDocument(targetRequirementId) : [];
  const targetIds = new Set(target.map((item) => item.id));
  const prototypeConflict: PrototypeConflict = draft.length > 1
    ? 'mixed_draft'
    : draft.length === 1 && target.length > 0 && !targetIds.has(draft[0].id)
      ? 'target_mismatch'
      : null;
  return {
    draft_prototypes: draft,
    target_prototypes: target,
    prototype_conflict: prototypeConflict,
    suggested_requirement_id: draft.length === 1 ? await suggestedDocumentForPrototype(projectId, draft[0]) : null,
  };
}
