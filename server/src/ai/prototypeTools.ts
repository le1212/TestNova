/**
 * Agent 原型库能力（只读）：
 * - 原型清单 / 原型详情：让 Agent 先知道项目里有什么，不靠猜；
 * - 画板识别：复用既有 protoVision 视觉服务，把画板转成结构化 UI 清单（字段/控件/状态/文案/测试关注点）；
 * - 测试点草稿 / 一致性走查：复用既有 visual 提取与走查服务，结果只返回草稿，不落库。
 *
 * 当前原型库以 XDpacks / 散图 / 目录同步为主，不依赖 Figma；所有查询按 ToolContext.projectId 收口，
 * 显式传入的原型/画板/需求 ID 都会二次校验归属，避免跨项目读取。
 */

import { boardAiImageDataUrl, listPrototypes } from '../modules/prototypes/public.js';
import type { AgentTool, JsonObject, ToolContext, ToolResult } from './types.js';
import {
  analyzeProtoBoards, extractTestPointsFromProto, visionNotReadyMessage, visionReady, walkProtoConsistency,
  type ProtoSectionGroup,
} from './protoVision.js';
import { asPrototypeRow, existingBoardIds, loadBoards, loadLinks, loadPrototype, loadRequirement, sectionMapOf, type BoardRow, type PrototypeRow, type SectionRef } from '../modules/ai/index.js';

const SOURCE_TYPE_LABELS: Record<string, string> = {
  xdpacks: 'XD 设计包',
  images: '散图',
  link: '在线链接',
  source: '设计源文件',
};

function projectId(ctx: ToolContext): number {
  const id = Number(ctx.projectId);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

function fail(error: string): ToolResult {
  return { success: false, error };
}

function positiveId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function positiveIdList(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const ids = [...new Set(value.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  return ids.length ? ids : null;
}

/** 画板ID 输入校验：未传 = null（全部）；传了但全是非法值必须报错，不能静默退化成“全部画板”。 */
function boardIdsOf(input: any): { ids: number[] | null; error?: string } {
  if (input['画板ID'] == null) return { ids: null };
  if (!Array.isArray(input['画板ID'])) return { ids: null, error: '画板ID 必须是正整数数组' };
  const ids = positiveIdList(input['画板ID']);
  if (!ids) return { ids: null, error: '画板ID 必须是正整数数组' };
  return { ids };
}

function endpointOf(prototype: PrototypeRow): { id: number; name: string } | undefined {
  return prototype.endpoint_id && prototype.endpoint_name
    ? { id: Number(prototype.endpoint_id), name: prototype.endpoint_name }
    : undefined;
}

function clipText(value: unknown, max = 400): string {
  const text = String(value ?? '').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

interface BuiltGroups {
  groups: ProtoSectionGroup[];
  usedBoards: BoardRow[];
  droppedBoards: string[];
}

/**
 * 分组策略：有章节绑定时按章节聚合（同章节多画板 = 状态变体）；无绑定时按 groupSize 切片。
 * 图片读取失败的画板剔除，并显式返回，避免 Agent 把“没读到图”当成“画板为空”。
 */
async function buildGroups(
  boards: BoardRow[],
  opts: { text: string; sectionByBoard: Map<number, SectionRef>; groupSize: number; fallbackTitle: string }
): Promise<BuiltGroups> {
  const buckets: Array<{ section_id: string | null; section_title: string; boards: BoardRow[] }> = [];
  const sectionBuckets = new Map<string, { section_id: string | null; section_title: string; boards: BoardRow[] }>();
  const unsectioned: BoardRow[] = [];
  for (const board of boards) {
    const section = opts.sectionByBoard.get(board.id);
    if (!section) {
      unsectioned.push(board);
      continue;
    }
    const key = `${section.section_id || ''}::${section.section_title}`;
    const bucket = sectionBuckets.get(key) || { section_id: section.section_id, section_title: section.section_title, boards: [] };
    bucket.boards.push(board);
    sectionBuckets.set(key, bucket);
  }
  buckets.push(...sectionBuckets.values());
  for (let index = 0; index < unsectioned.length; index += opts.groupSize) {
    buckets.push({
      section_id: null,
      section_title: opts.fallbackTitle,
      boards: unsectioned.slice(index, index + opts.groupSize),
    });
  }

  const groups: ProtoSectionGroup[] = [];
  const usedBoards: BoardRow[] = [];
  const droppedBoards: string[] = [];
  for (const bucket of buckets) {
    for (let index = 0; index < bucket.boards.length; index += opts.groupSize) {
      const chunk = bucket.boards.slice(index, index + opts.groupSize);
      const usable: BoardRow[] = [];
      const imageDataUrls: string[] = [];
      for (const board of chunk) {
        const dataUrl = await boardAiImageDataUrl(board.storage_path, board.image_path, board.id);
        if (!dataUrl) {
          droppedBoards.push(`${board.prototype_name} / ${board.name}（图片不可读取）`);
          continue;
        }
        usable.push(board);
        imageDataUrls.push(dataUrl);
      }
      if (!usable.length) continue;
      groups.push({
        section_id: bucket.section_id,
        section_title: bucket.section_title,
        text: opts.text,
        boards: usable.map((board) => ({ id: board.id, name: board.name })),
        imageDataUrls,
      });
      usedBoards.push(...usable);
    }
  }
  return { groups, usedBoards, droppedBoards };
}

async function resolveBoards(
  projectIdValue: number,
  prototypeId: number,
  boardIds: number[] | null,
  limit: number
): Promise<{ boards: BoardRow[]; truncated: boolean; error?: string }> {
  if (boardIds && boardIds.length > limit) {
    return { boards: [], truncated: false, error: `一次最多分析 ${limit} 张画板，请减少 画板ID` };
  }
  const rows = await loadBoards(projectIdValue, prototypeId, boardIds, limit);
  if (boardIds?.length) {
    const found = new Set(rows.map((row) => Number(row.id)));
    const missing = boardIds.filter((id) => !found.has(id));
    if (missing.length) return { boards: [], truncated: false, error: `画板 ${missing.join('、')} 不属于该原型或已被删除` };
  }
  if (!rows.length) return { boards: [], truncated: false, error: '该原型没有可用画板' };
  const truncated = rows.length > limit;
  return { boards: rows.slice(0, limit), truncated };
}

function analysisView(item: Awaited<ReturnType<typeof analyzeProtoBoards>>['boards'][number]): JsonObject {
  return {
    画板ID: item.board_id,
    画板名称: item.board_name,
    章节: item.section_title || null,
    页面: item.page || null,
    可见字段: item.fields,
    控件: item.controls,
    状态: item.states,
    关键文案: item.texts,
    跳转关系: item.navigation,
    测试关注点: item.test_focus,
    不确定项: item.uncertainties,
  };
}

const DIFF_LABELS: Record<string, string> = {
  field_missing: '字段缺失/多出',
  state_missing: '状态缺失',
  flow_gap: '流程断链',
  copy_mismatch: '文案不一致',
};

const listPrototypesTool: AgentTool = {
  name: 'list_prototypes',
  description: '列出当前项目原型库中的原型（名称、来源类型、版本、适用端、画板数、章节绑定数）。用户问“原型库/设计稿/画板”时先用本工具定位，不要凭空猜原型名称或 ID。',
  inputSchema: {
    type: 'object',
    properties: {
      关键词: { type: 'string', description: '按原型名称模糊过滤，可省略' },
      条数上限: { type: 'integer', description: '返回条数，默认 50，最大 100' },
    },
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const keyword = String(input['关键词'] || '').trim();
    const limit = Math.min(100, Math.max(1, Number(input['条数上限']) || 50));
    const rows = (await listPrototypes(pid))
      .filter((row) => !keyword || String(row.name || '').includes(keyword))
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')) || Number(b.id) - Number(a.id))
      .slice(0, limit)
      .map(asPrototypeRow)
      .filter((row): row is PrototypeRow => row !== null);
    return {
      success: true,
      data: {
        原型数量: rows.length,
        原型: rows.map((row) => ({
          原型ID: row.id,
          名称: row.name,
          来源类型: SOURCE_TYPE_LABELS[row.source_type] || row.source_type,
          版本: row.version_label || null,
          适用端: row.endpoint_name || null,
          画板数: Number(row.board_count || 0),
          章节绑定数: Number(row.link_count || 0),
          备注: clipText(row.note, 200) || null,
          更新时间: row.updated_at,
        })),
        提示: rows.length ? '查看画板清单用 get_prototype；识别画板内容用 analyze_prototype_boards。' : '当前项目暂无原型库记录。',
      },
    };
  },
};

const getPrototypeTool: AgentTool = {
  name: 'get_prototype',
  description: '查看单个原型的元数据：画板清单（ID/名称/尺寸/所属章节）、需求章节绑定、适用端与版本。只看画板图片内容请改用 analyze_prototype_boards。',
  inputSchema: {
    type: 'object',
    properties: {
      原型ID: { type: 'integer', description: '原型 ID，必填' },
      画板上限: { type: 'integer', description: '返回画板数，默认 80，最大 200' },
      绑定上限: { type: 'integer', description: '返回章节绑定数，默认 40，最大 100' },
    },
    required: ['原型ID'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const prototypeId = positiveId(input['原型ID']);
    if (!prototypeId) return fail('原型ID 不合法');
    const prototype = await loadPrototype(pid, prototypeId);
    if (!prototype) return fail('原型不存在或不属于当前项目');
    const boardLimit = Math.min(200, Math.max(1, Number(input['画板上限']) || 80));
    const linkLimit = Math.min(100, Math.max(1, Number(input['绑定上限']) || 40));
    const boards = await loadBoards(pid, prototypeId, null, boardLimit);
    const allLinks = await loadLinks(pid, prototypeId);
    const links = allLinks.slice(0, linkLimit);
    const sectionByBoard = sectionMapOf(allLinks);
    return {
      success: true,
      data: {
        原型: {
          原型ID: prototype.id,
          名称: prototype.name,
          来源类型: SOURCE_TYPE_LABELS[prototype.source_type] || prototype.source_type,
          版本: prototype.version_label || null,
          适用端: prototype.endpoint_name || null,
          在线链接: prototype.link_url || null,
          备注: clipText(prototype.note, 500) || null,
          画板数: Number(prototype.board_count || 0),
          章节绑定数: Number(prototype.link_count || 0),
          更新时间: prototype.updated_at,
        },
        画板: boards.slice(0, boardLimit).map((board) => {
          const section = sectionByBoard.get(Number(board.id));
          return {
            画板ID: board.id,
            名称: board.name,
            尺寸: board.width && board.height ? `${board.width}×${board.height}` : null,
            所属章节: section?.section_title || null,
          };
        }),
        画板已截断: Number(prototype.board_count || 0) > boardLimit,
        章节绑定: links.map((link) => ({
          需求文档ID: link.requirement_id,
          需求文档: link.requirement_name,
          章节ID: link.section_id || null,
          章节标题: link.section_title || null,
          画板ID: link.board_id,
          画板名称: link.board_name || null,
          绑定漂移: Boolean(link.drifted),
        })),
        绑定已截断: Number(prototype.link_count || 0) > links.length,
        提示: '本工具只返回元数据；识别画板上的字段/控件/状态/文案，请调用 analyze_prototype_boards。',
      },
    };
  },
};

const analyzePrototypeBoardsTool: AgentTool = {
  name: 'analyze_prototype_boards',
  description: '识别原型画板的界面内容：页面、可见字段、控件、状态变体、关键文案、跳转关系和测试关注点。适合回答“这个原型页面有什么/怎么交互/和需求是否一致的前置判断”。需要图片理解能力；返回结构化文字，不返回图片。',
  inputSchema: {
    type: 'object',
    properties: {
      原型ID: { type: 'integer', description: '原型 ID，必填' },
      画板ID: { type: 'array', items: { type: 'integer' }, description: '只分析指定画板；省略 = 前 12 张画板' },
      需求ID: { type: 'integer', description: '可选：关联需求文档，用于对照原文' },
      分析重点: { type: 'string', description: '可选：本次重点关注的问题，如“登录校验状态”“下单流程跳转”' },
    },
    required: ['原型ID'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const prototypeId = positiveId(input['原型ID']);
    if (!prototypeId) return fail('原型ID 不合法');
    if (!visionReady()) return fail(visionNotReadyMessage());
    const prototype = await loadPrototype(pid, prototypeId);
    if (!prototype) return fail('原型不存在或不属于当前项目');
    const requirementId = positiveId(input['需求ID']);
    const requirement = requirementId ? await loadRequirement(pid, requirementId) : null;
    if (requirementId && !requirement) return fail('需求文档不存在或不属于当前项目');
    const boardIds = boardIdsOf(input);
    if (boardIds.error) return fail(boardIds.error);
    const links = await loadLinks(pid, prototypeId, requirement?.id);
    const sectionByBoard = sectionMapOf(links);
    const resolved = await resolveBoards(pid, prototypeId, boardIds.ids, 12);
    if (resolved.error) return fail(resolved.error);
    const built = await buildGroups(resolved.boards, {
      text: requirement?.text || '',
      sectionByBoard,
      groupSize: 3,
      fallbackTitle: prototype.name,
    });
    if (!built.groups.length) {
      return fail(`画板图片均不可读取，无法识别。${built.droppedBoards.slice(0, 3).join('；')}`);
    }
    const endpoint = endpointOf(prototype);
    const outcome = await analyzeProtoBoards(pid, built.groups, {
      focus: String(input['分析重点'] || '').trim() || undefined,
      requirementText: requirement?.text || undefined,
      endpoint,
      signal: ctx.signal,
    });
    if (!outcome.boards.length) {
      return fail(`未能识别画板内容。${outcome.failures[0] || '模型未返回有效结果'}`);
    }
    return {
      success: true,
      data: {
        原型ID: prototype.id,
        原型名称: prototype.name,
        需求文档: requirement?.name || null,
        已分析画板数: outcome.boards.length,
        画板分析: outcome.boards.map(analysisView),
        未分析画板: built.droppedBoards.slice(0, 10),
        画板已截断: resolved.truncated,
        警告: outcome.warnings.slice(0, 10),
        失败: outcome.failures.slice(0, 5),
        提示: '识别结果只依据画板与给定原文；不确定项已单列，不要当成需求事实。',
      },
    };
  },
};

const extractPrototypeTestPointsTool: AgentTool = {
  name: 'extract_prototype_test_points',
  description: '基于原型画板（可叠加需求原文）提取测试点草稿。返回草稿，不落库；需要人工确认后再保存。没有需求原文时只按图片提取，业务规则可能不完整。',
  inputSchema: {
    type: 'object',
    properties: {
      原型ID: { type: 'integer', description: '原型 ID，必填' },
      画板ID: { type: 'array', items: { type: 'integer' }, description: '只提取指定画板；省略 = 前 24 张' },
      需求ID: { type: 'integer', description: '可选：关联需求文档；若提供，画板必须已绑定到该需求' },
      条数上限: { type: 'integer', description: '返回测试点数，默认 40，最大 80' },
    },
    required: ['原型ID'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const prototypeId = positiveId(input['原型ID']);
    if (!prototypeId) return fail('原型ID 不合法');
    if (!visionReady()) return fail(visionNotReadyMessage());
    const prototype = await loadPrototype(pid, prototypeId);
    if (!prototype) return fail('原型不存在或不属于当前项目');
    const requirementId = positiveId(input['需求ID']);
    const requirement = requirementId ? await loadRequirement(pid, requirementId) : null;
    if (requirementId && !requirement) return fail('需求文档不存在或不属于当前项目');
    const links = await loadLinks(pid, prototypeId, requirement?.id);
    if (requirement && !links.some((link) => link.board_id != null)) {
      return fail('该需求没有绑定这个原型的画板；请先在需求文档「原型」面板完成章节↔画板绑定，或省略 需求ID 仅按图片提取。');
    }
    const linkedIds = requirement
      ? await existingBoardIds(pid, prototypeId, [...new Set(links.map((link) => Number(link.board_id)).filter((id) => Number.isInteger(id) && id > 0))])
      : null;
    if (linkedIds && !linkedIds.length) {
      return fail('该需求绑定的画板已被删除或版本更替后未迁移，请重新绑定章节后再提取。');
    }
    const boardIds = boardIdsOf(input);
    if (boardIds.error) return fail(boardIds.error);
    const requestedIds = boardIds.ids;
    const effectiveIds = linkedIds
      ? (requestedIds ? requestedIds.filter((id) => linkedIds.includes(id)) : linkedIds)
      : requestedIds;
    if (effectiveIds && !effectiveIds.length) {
      return fail('指定的画板没有绑定到该需求，无法按需求原文提取；请调整画板ID或省略 需求ID。');
    }
    const resolved = await resolveBoards(pid, prototypeId, effectiveIds, 24);
    if (resolved.error) return fail(resolved.error);
    const built = await buildGroups(resolved.boards, {
      text: requirement?.text || '',
      sectionByBoard: sectionMapOf(links),
      groupSize: 4,
      fallbackTitle: prototype.name,
    });
    if (!built.groups.length) {
      return fail(`画板图片均不可读取，无法提取。${built.droppedBoards.slice(0, 3).join('；')}`);
    }
    const endpoint = endpointOf(prototype);
    let outcome;
    try {
      outcome = await extractTestPointsFromProto(pid, built.groups, { signal: ctx.signal, endpoint });
    } catch (error) {
      return fail(error instanceof Error ? error.message : '提取失败');
    }
    const limit = Math.min(80, Math.max(1, Number(input['条数上限']) || 40));
    return {
      success: true,
      data: {
        原型ID: prototype.id,
        原型名称: prototype.name,
        需求文档: requirement?.name || null,
        测试点草稿: outcome.points.slice(0, limit).map((point) => ({
          测试点: point.point,
          分类: point.category,
          明细: clipText(point.detail, 500),
          画板ID: point.board_id,
          章节: point.section_title || null,
        })),
        返回数量: Math.min(outcome.points.length, limit),
        总数: outcome.points.length,
        画板已截断: resolved.truncated,
        警告: outcome.warnings.slice(0, 10),
        失败: outcome.failures.slice(0, 5),
        提示: requirement
          ? '测试点草稿未落库；请回测试点工作台确认后保存。'
          : '未提供需求原文，测试点只依据图片，业务规则可能不完整；建议绑定需求后再提取。草稿未落库。',
      },
    };
  },
};

const walkPrototypeConsistencyTool: AgentTool = {
  name: 'walk_prototype_consistency',
  description: '对已绑定到需求文档的原型画板做「需求原文 ↔ 原型」一致性走查，返回字段缺失、状态缺失、流程断链、文案不一致等差异。只返回结论，不修改数据。',
  inputSchema: {
    type: 'object',
    properties: {
      原型ID: { type: 'integer', description: '原型 ID，必填' },
      需求ID: { type: 'integer', description: '需求文档 ID，必填' },
      画板ID: { type: 'array', items: { type: 'integer' }, description: '只走查指定画板；省略 = 该需求绑定的全部画板（前 24 张）' },
    },
    required: ['原型ID', '需求ID'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const prototypeId = positiveId(input['原型ID']);
    const requirementId = positiveId(input['需求ID']);
    if (!prototypeId || !requirementId) return fail('原型ID 与需求ID 均为必填');
    if (!visionReady()) return fail(visionNotReadyMessage());
    const prototype = await loadPrototype(pid, prototypeId);
    if (!prototype) return fail('原型不存在或不属于当前项目');
    const requirement = await loadRequirement(pid, requirementId);
    if (!requirement) return fail('需求文档不存在或不属于当前项目');
    const links = await loadLinks(pid, prototypeId, requirement.id);
    const linkedIds = await existingBoardIds(pid, prototypeId, [
      ...new Set(links.map((link) => Number(link.board_id)).filter((id) => Number.isInteger(id) && id > 0)),
    ]);
    if (!linkedIds.length) {
      return fail('该需求没有绑定这个原型的画板（或绑定画板已被删除），无法做一致性走查；请先在需求文档「原型」面板完成章节↔画板绑定。');
    }
    const requestedIds = boardIdsOf(input);
    if (requestedIds.error) return fail(requestedIds.error);
    const effectiveIds = requestedIds.ids ? requestedIds.ids.filter((id) => linkedIds.includes(id)) : linkedIds;
    if (!effectiveIds.length) return fail('指定的画板没有绑定到该需求');
    const resolved = await resolveBoards(pid, prototypeId, effectiveIds, 24);
    if (resolved.error) return fail(resolved.error);
    const built = await buildGroups(resolved.boards, {
      text: requirement.text,
      sectionByBoard: sectionMapOf(links),
      groupSize: 4,
      fallbackTitle: prototype.name,
    });
    if (!built.groups.length) {
      return fail(`画板图片均不可读取，无法走查。${built.droppedBoards.slice(0, 3).join('；')}`);
    }
    const endpoint = endpointOf(prototype);
    const outcome = await walkProtoConsistency(pid, built.groups, { signal: ctx.signal, endpoint });
    const boardNameById = new Map(built.usedBoards.map((board) => [Number(board.id), board.name]));
    return {
      success: true,
      data: {
        原型ID: prototype.id,
        原型名称: prototype.name,
        需求文档: requirement.name,
        差异数量: outcome.diffs.length,
        差异: outcome.diffs.slice(0, 40).map((diff) => ({
          类型: DIFF_LABELS[diff.kind] || diff.kind,
          严重度: diff.severity,
          说明: clipText(diff.message, 500),
          画板ID: diff.board_id,
          画板名称: diff.board_id == null ? null : boardNameById.get(Number(diff.board_id)) || null,
          章节: diff.section_id || null,
        })),
        画板已截断: resolved.truncated,
        警告: outcome.warnings.slice(0, 10),
        失败: outcome.failures.slice(0, 5),
        提示: '差异为 AI 草稿结论，需人工复核后再决定改需求或改原型。',
      },
    };
  },
};

export function getPrototypeTools(): AgentTool[] {
  return [
    listPrototypesTool,
    getPrototypeTool,
    analyzePrototypeBoardsTool,
    extractPrototypeTestPointsTool,
    walkPrototypeConsistencyTool,
  ];
}
