/**
 * 基于原型画板撰写需求文档草稿（批次四）：项目有原型图但没有需求文档时的冷启动入口。
 *
 * 纪律（与 protoVision 提取/走查同源）：
 * - AI 只产出草稿：逐批画板生成结构化章节，落库必须经人工预览编辑走「人工写入通道」；
 * - 事实以图片明确可见的界面元素与通用 UI 常识为限，臆造业务规则/数量一律禁止；
 *   不确定的内容收进每章「待确认」小节，评审时逐条核对；
 * - 章节内容不得携带 Markdown 标题行（组装时统一生成 `## 标题`），保证「一个章节 = 一个标题」，
 *   落库后阅读器解析出的 s-N 顺序与生成顺序一致，章节↔画板绑定不漂移。
 */
import { AiError, jsonCompletionVision } from './client.js';
import { mapWithConcurrency } from './concurrency.js';
import { sanitizeSectionContent, sanitizeSectionTitle } from '../modules/requirements/index.js';

/** 每批喂给模型的画板数：小批多次，单次调用图片过多会掉细节 */
export const BOARDS_PER_BATCH = 3;
/** 单次任务画板总数上限（成本与时长护栏；前端不设限，超限由 draft-requirement/async 入参校验 400 提示）。60 板 = 20 批后台分批跑，异步任务可承载 */
export const MAX_BOARDS_PER_DOC_TASK = 60;
const CONCURRENCY = 3;

export interface ProtoDocSection {
  title: string;
  content: string;
  /** 该章节所属业务模块（如「首页」「点单」「订单」），落库为需求点分类；模型未给出时为空串 */
  category: string;
  /** 章节优先级 P0-P3：按业务关键性判断；模型未给出或非法时默认 P2 */
  priority: string;
  /** 该章节依据的画板 id（生成批次内标注的来源画板） */
  board_ids: number[];
}

export interface ProtoDocDraft {
  /** 建议的文档名（用户可改） */
  title: string;
  sections: ProtoDocSection[];
  /** 单批失败汇总；草稿仍包含成功批次的结果 */
  failures: string[];
}

export interface ProtoBoardInput {
  id: number;
  name: string;
  imageDataUrl: string;
}

function batchPrompt(batch: ProtoBoardInput[], index: number, total: number, endpoint?: { id: number; name: string }): string {
  const boardList = batch.map((b, i) => `${i + 1}. ${b.name}`).join('\n');
  const endpointBlock = endpoint
    ? `【本批画板所属端（唯一权威）】${endpoint.name}。章节只能描述该端的界面与操作形态，禁止写成其他端（管理端不要写小程序/App 的导航栈、微信授权、拨号盘；小程序/App 端不要写浏览器、多标签页、localStorage）。`
    : '';
  return `你将看到第 ${index + 1}/${total} 批设计稿画板（每张是一个页面或界面的状态）。请以资深需求分析师视角，从这些界面 reverse 出一份可评审的功能需求草稿章节。
${endpointBlock}

【本批画板（board_index 从 1 开始）】
${boardList}

对每个画板产出「一个」章节，要求：
- title：界面/功能的中文短标题（不带编号、不带「#」）；
- content：Markdown 正文，依次覆盖：功能描述、字段与规则（只写界面明确可见的输入项/按钮/列表列及其可见约束）、页面状态（本批画板间的状态差异，如初始态/校验态/成功态）、操作流程（用户步骤）、边界与异常。信息不足的部分写进「待确认」小节逐条列出，绝不臆造业务规则、数量与文案细节；
- content 中禁止出现任何 Markdown 标题行（不要以 # 开头的行），小节用「**加粗小节名**：」引导；
- category：该章节所属的业务模块（2-6 个字，例如「首页」「点单」「订单」「会员」「设置」）；同一业务模块下的页面必须使用同一个分类名；不要带编号，不要等同于章节标题，不要写成页面名；
- priority：从 P0/P1/P2/P3 中按业务关键性判断——核心交易/支付/资金/登录鉴权等主流程 P0；重要业务功能（下单、订单状态、会员权益）P1；一般展示与配置 P2；辅助或极少使用的页面 P3；
- 每个章节标注 board_index 数组（该章节依据的画板序号，通常就是本批对应画板）。
输出 JSON：{"sections":[{"title":"…","content":"…","board_index":[1],"category":"…","priority":"P2"}]}`;
}

/** 页面名特征：分类写成页面名没有筛选价值，与标题同名的页面名直接置空（「首页」是模块名，单独放行） */
const PAGE_NAME_RE = /页|弹窗|列表|详情|新增|编辑|查看|选择|管理|记录|页签/;

function isModuleName(value: string): boolean {
  return value.length <= 6 && (value === '首页' || !PAGE_NAME_RE.test(value));
}

/** 业务模块分类归一化：去编号/引号/空白，超长截断；
 *  与章节标题同名时，只有短模块名（如「首页」「设置」）保留，页面名（如「订单管理」）置空。 */
export function sanitizeProtoCategory(raw: unknown, title: string): string {
  const value = String(raw ?? '')
    .replace(/^[\s#*\-—]+/, '')
    .replace(/^[一二三四五六七八九十]+[、.．]\s*/, '')
    .replace(/^[（(]\d+[)）]\s*/, '')
    .replace(/[「」【】\[\]]/g, '')
    .trim()
    .slice(0, 20);
  if (!value) return '';
  if (value !== title.trim()) return value;
  return isModuleName(value) ? value : '';
}

/** 分类兜底：标题本身就是短模块名（如「首页」「设置」）时直接作为分类；
 *  模型对「分类不能等于标题/页面名」的约束会拒绝这类章节，导致归类缺口。 */
export function fallbackProtoCategory(title: string): string {
  const value = String(title || '').trim();
  return value && isModuleName(value) ? value : '';
}

/** 优先级归一化：只认 P0-P3，其余（含模型漏填）默认 P2。 */
export function sanitizeProtoPriority(raw: unknown): string {
  const value = String(raw ?? '').trim().toUpperCase();
  return ['P0', 'P1', 'P2', 'P3'].includes(value) ? value : 'P2';
}

/** 单批结果校验：标题必填、内容剥标题行、board_index 映射回画板 id（非法序号回退为整批画板） */
function normalizeSection(raw: any, batch: ProtoBoardInput[]): ProtoDocSection | null {
  const title = sanitizeSectionTitle(raw?.title);
  const content = sanitizeSectionContent(String(raw?.content || ''));
  if (!title || !content.trim()) return null;
  const indexList: unknown[] = Array.isArray(raw?.board_index) ? raw.board_index : [];
  const boardIds = indexList
    .map((idx: unknown) => {
      const n = Number(idx);
      return Number.isInteger(n) && n >= 1 && n <= batch.length ? batch[n - 1].id : null;
    })
    .filter((id: number | null): id is number => id !== null);
  return {
    title,
    content,
    category: sanitizeProtoCategory(raw?.category, title) || fallbackProtoCategory(title),
    priority: sanitizeProtoPriority(raw?.priority),
    board_ids: [...new Set(boardIds)],
  };
}

/**
 * 组装落库原文：`## 标题` + 清洗后正文，每章一个标题、零杂散标题行。导出供测试锁定该不变量。
 */
export function assembleDocRaw(sections: Array<{ title: string; content: string }>): string {
  return sections.map((s) => `## ${s.title.trim()}\n\n${sanitizeSectionContent(s.content)}`).join('\n\n') + '\n';
}


export async function draftRequirementFromBoards(
  projectId: number,
  boards: ProtoBoardInput[],
  opts?: { signal?: AbortSignal; endpoint?: { id: number; name: string } }
): Promise<ProtoDocDraft> {
  if (!boards.length) throw new AiError('没有可用的画板：请确认所选画板图片可读取');
  const batches: ProtoBoardInput[][] = [];
  for (let i = 0; i < boards.length; i += BOARDS_PER_BATCH) batches.push(boards.slice(i, i + BOARDS_PER_BATCH));
  const system = `你是资深需求分析师，正在依据「${projectId}」号项目的设计稿画板撰写功能需求文档草稿。只输出合法 JSON。${opts?.endpoint ? `本批画板全部属于「${opts.endpoint.name}」，章节内容必须与该端形态一致。` : ''}`;
  const outcomes = await mapWithConcurrency(batches, CONCURRENCY, async (batch, index) => {
    try {
      const result = await jsonCompletionVision(batchPrompt(batch, index, batches.length, opts?.endpoint), {
        system,
        imageDataUrls: batch.map((b) => b.imageDataUrl),
        max_tokens: 8000,
        signal: opts?.signal,
      });
      const sections = (Array.isArray(result?.sections) ? result.sections : [])
        .map((raw: any) => normalizeSection(raw, batch))
        .filter((s: ProtoDocSection | null): s is ProtoDocSection => s !== null);
      return { sections, failure: sections.length ? '' : `第 ${index + 1}/${batches.length} 批（${batch.map((b) => b.name).join('、')}）：模型未返回有效章节` };
    } catch (error) {
      return { sections: [] as ProtoDocSection[], failure: `第 ${index + 1}/${batches.length} 批（${batch.map((b) => b.name).join('、')}）：${error instanceof Error ? error.message : '生成失败'}` };
    }
  });
  const sections: ProtoDocSection[] = [];
  const failures: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.failure) failures.push(outcome.failure);
    sections.push(...outcome.sections);
  }
  if (!sections.length) throw new AiError(`未能从画板生成需求草稿。${failures[0] || '模型未返回有效内容，请重试'}`);
  return { title: '', sections, failures };
}
