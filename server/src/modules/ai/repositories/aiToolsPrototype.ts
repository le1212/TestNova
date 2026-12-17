/** AI 原型工具读模型：按项目收口的原型/画板/章节绑定投影。 */
import { findPrototypeById, listLinks, listPrototypeBoards } from '../../prototypes/public.js';
import { findRequirementDetail } from '../../requirements/public.js';

export type PrototypeRow = {
  id: number;
  name: string;
  source_type: string;
  version_label: string;
  note: string;
  link_url: string;
  endpoint_id: number | null;
  endpoint_name: string | null;
  board_count: number;
  link_count: number;
  updated_at: string;
};

export type BoardRow = {
  id: number;
  name: string;
  width: number;
  height: number;
  image_path: string;
  storage_path: string;
  prototype_id: number;
  prototype_name: string;
};

export type LinkRow = {
  requirement_id: number;
  requirement_name: string;
  section_id: string;
  section_title: string;
  board_id: number | null;
  board_name: string;
  drifted: number;
};

export interface SectionRef {
  section_id: string | null;
  section_title: string;
}

export function asPrototypeRow(row: Record<string, any> | undefined): PrototypeRow | null {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: String(row.name || ''),
    source_type: String(row.source_type || ''),
    version_label: String(row.version_label || ''),
    note: String(row.note || ''),
    link_url: String(row.link_url || ''),
    endpoint_id: row.endpoint_id == null ? null : Number(row.endpoint_id),
    endpoint_name: row.endpoint_name == null ? null : String(row.endpoint_name),
    board_count: Number(row.board_count || 0),
    link_count: Number(row.link_count || 0),
    updated_at: String(row.updated_at || ''),
  };
}

export async function loadPrototype(projectIdValue: number, prototypeId: number): Promise<PrototypeRow | null> {
  const row = await findPrototypeById(prototypeId);
  if (!row || Number(row.project_id) !== projectIdValue) return null;
  return asPrototypeRow(row);
}

/** 画板只取本项目的原型；limit+1 用于判断是否被截断。 */
export async function loadBoards(
  projectIdValue: number,
  prototypeId: number,
  boardIds: number[] | null,
  limit: number,
): Promise<BoardRow[]> {
  const prototype = await findPrototypeById(prototypeId);
  if (!prototype || Number(prototype.project_id) !== projectIdValue) return [];
  const rows = await listPrototypeBoards(prototypeId);
  return rows
    .filter((row) => !boardIds?.length || boardIds.includes(Number(row.id)))
    .slice(0, limit + 1)
    .map((row) => ({
      id: Number(row.id),
      name: String(row.name || ''),
      width: Number(row.width || 0),
      height: Number(row.height || 0),
      image_path: String(row.image_path || ''),
      storage_path: String(prototype.storage_path || ''),
      prototype_id: prototypeId,
      prototype_name: String(prototype.name || ''),
    }));
}

export async function loadLinks(projectIdValue: number, prototypeId: number, requirementId?: number): Promise<LinkRow[]> {
  const rows = requirementId
    ? await listLinks({ requirementId })
    : await listLinks({ projectId: projectIdValue });
  return rows
    .filter((row) => Number(row.prototype_id) === prototypeId && Number(row.project_id) === projectIdValue)
    .sort((a, b) => Number(a.requirement_id) - Number(b.requirement_id) || Number(a.id) - Number(b.id))
    .map((row) => ({
      requirement_id: Number(row.requirement_id),
      requirement_name: String(row.requirement_name || ''),
      section_id: String(row.section_id || ''),
      section_title: String(row.section_title || ''),
      board_id: row.board_id == null ? null : Number(row.board_id),
      board_name: String(row.board_name || ''),
      drifted: Number(row.drifted || 0),
    }));
}

export async function loadRequirement(
  projectIdValue: number,
  requirementId: number,
): Promise<{ id: number; name: string; text: string } | null> {
  const row = await findRequirementDetail(requirementId);
  if (!row || Number(row.project_id) !== projectIdValue) return null;
  // Agent 侧没有前端章节解析器，传整篇节选；控制在 4k，避免每个画板分组重复注入超长原文。
  const text = String(row.raw_content || row.description || '').trim().slice(0, 4_000);
  return { id: Number(row.id), name: String(row.name || ''), text };
}

export function sectionMapOf(links: LinkRow[]): Map<number, SectionRef> {
  const map = new Map<number, SectionRef>();
  for (const link of links) {
    if (link.board_id == null || map.has(Number(link.board_id))) continue;
    map.set(Number(link.board_id), {
      section_id: link.section_id || null,
      section_title: link.section_title || '',
    });
  }
  return map;
}

/** 章节绑定可能残留已删除画板：只保留仍存在的 board id，避免一条漂移绑定让整次提取失败。 */
export async function existingBoardIds(projectIdValue: number, prototypeId: number, ids: number[]): Promise<number[]> {
  if (!ids.length) return [];
  return (await loadBoards(projectIdValue, prototypeId, ids, ids.length)).map((row) => Number(row.id));
}
