/**
 * 原型画板的视觉 AI 服务：测试点提取（批次三）与原文-原型一致性走查（批次二）。
 *
 * 共同约束（与既有文本提取链路同源）：
 * - 语义以章节原文为准，图片只是界面参考；图片与原文冲突时单独产出 conflicts，不当成需求。
 * - 每个章节分组一次调用：同一章节下的多张画板 = 同一流程的状态变体，聚合喂给模型避免逐图重复出点。
 * - AI 结果一律是草稿：落库前必须经人工确认（工作台保存 / 走查结论确认），不自动写入业务表。
 * - 模型不支持视觉（400）时错误信息带明确指引，绝不静默降级为纯文本（那会产生大量臆造点）。
 */
import { AiError, jsonCompletionVision, salvageJsonArray, salvageJsonArrayByKeys } from './client.js';
import { mapWithConcurrency } from './concurrency.js';
import { getSetting } from '../db.js';
import { normalizePointCategory, pickTestPointArray, TEST_POINT_CATEGORIES } from './caseDesign.js';

export function visionReady(): boolean {
  return getSetting('ai.vision_enabled') !== '0';
}

export function visionNotReadyMessage(): string {
  return '当前已关闭图片理解：请在「设置 → AI 配置 → 安全与能力」开启后再使用原型视觉功能';
}

/** 一个提取/走查分组：绑定到同一章节的画板集合（section_id=null = 文档级绑定，无原文对照） */
export interface ProtoSectionGroup {
  section_id: string | null;
  section_title: string;
  /** 章节原文（前端用阅读器同一套解析得到）；文档级绑定为空串 */
  text: string;
  boards: Array<{ id: number; name: string }>;
  /** 与 boards 一一对应的 data URL；读取失败的画板不进请求 */
  imageDataUrls: string[];
}

/** 请求上限：一次任务最多处理的分组数与图片数（成本与时长护栏；前端不设限，超限由服务端归一化截断） */
export const MAX_GROUPS_PER_REQUEST = 30;
export const MAX_BOARDS_PER_GROUP = 6;

/** 归一化分组：文本与画板数截断；只收合法画板 id——图片一律由服务端从自身存储补齐
 *（buildVisionGroups），客户端传图不再是输入的一部分（信任边界：图片来源=服务端存储）。
 * 返回 null 表示该分组没有任何可用画板。 */
export function normalizeSectionGroup(raw: any): ProtoSectionGroup | null {
  const boards = (Array.isArray(raw?.boards) ? raw.boards : [])
    .map((b: any, index: number) => ({ id: Number(b?.id), name: String(b?.name || `画板 ${index + 1}`) }))
    .filter((b: any) => Number.isInteger(b.id) && b.id > 0)
    .slice(0, MAX_BOARDS_PER_GROUP);
  if (!boards.length) return null;
  return {
    section_id: raw?.section_id ? String(raw.section_id) : null,
    section_title: String(raw?.section_title || '').trim().slice(0, 200),
    text: String(raw?.text || '').trim().slice(0, 8000),
    boards: boards.map((b: any) => ({ id: b.id, name: b.name })),
    imageDataUrls: [],
  };
}

export function normalizeSectionGroups(raw: unknown): ProtoSectionGroup[] {
  return (Array.isArray(raw) ? raw : []).map(normalizeSectionGroup).filter((g): g is ProtoSectionGroup => g !== null).slice(0, MAX_GROUPS_PER_REQUEST);
}

const CONCURRENCY = 3;

/* ---------------- 批次三：测试点提取 ---------------- */

export interface ProtoPointDraft {
  point: string;
  category: string;
  detail: string;
  /** 溯源章节（s-N 快照 id；文档级绑定 = null） */
  section_id: string | null;
  section_title: string;
  /** 溯源画板；模型无法判断归属时为 null（章节级溯源兜底） */
  board_id: number | null;
}

export interface ProtoExtractOutcome {
  points: ProtoPointDraft[];
  /** 原文与画板不一致的待确认差异（不进测试点，单独提示） */
  warnings: string[];
  failures: string[];
}

function groupPrompt(group: ProtoSectionGroup, mode: 'points' | 'consistency', endpoint?: { id: number; name: string }): string {
  const boardList = group.boards.map((b, i) => `${i + 1}. ${b.name}`).join('\n');
  const textBlock = group.text ? `【章节原文（唯一语义事实源）】\n${group.text}` : '【章节原文】（本章为文档级绑定，无独立原文；只依据图片中明确可见的界面元素与通用 UI 常识，禁止臆造业务规则）';
  const endpointBlock = endpoint
    ? mode === 'points'
      ? `【本组画板所属端（唯一权威）】${endpoint.name}。所有测试点只能描述该端的真实操作形态与页面结构；禁止把其他端的操作写进来（例如管理端测试点不得出现小程序/App 的导航栈、微信授权、拨号盘、端内存储等操作，小程序/App 端测试点也不得出现浏览器、多标签页、localStorage 等 Web 专属验证）。原文若出现与其他端混写的描述，以所属端为准收敛，不得据此生成其他端的测试点。`
      : `【本组画板所属端（唯一权威）】${endpoint.name}。只按该端的真实形态判断差异；原文或画板里混入的其他端操作不作为本端的差异依据。`
    : '';
  const common = `你将看到同一界面的多张设计稿（状态变体，如初始态/校验态/成功态），请把它们当作同一流程的不同状态一起分析，不要逐图重复出结论。
图片只是界面参考；字段、规则、数量、文案要求一律以章节原文为准。图片与原文冲突的地方单独列入 conflicts（例如图片画了 5 个输入框而原文只写 3 个字段——这正是需求评审缺陷的证据），不要把冲突项当需求写进主结论。
${endpointBlock}`;
  if (mode === 'points') {
    return `${common}
${textBlock}

【本组画板（board_index 从 1 开始）】
${boardList}

请以资深黑盒与 UI 测试专家视角提取高价值测试点：
- 每条必须是「对象 + 条件/操作 + 可验证预期」；detail 写「方法：…；数据/条件：…；预期：…」。
- 有输入规则才用等价类/边界值；有状态变化才用状态迁移（多张状态变体画板正是状态迁移的直接依据）；有业务链路才覆盖正常/异常/备选场景。
- 非功能维度（性能/安全/兼容）有原文依据才提，无据禁出；把控件名称或"验证页面适配"当测试点一律禁止。
- 每条标注 board_index（该点针对的画板序号）；跨画板的流程类测试点填主流程起始画板；无法判断才填 0。
输出 JSON：{"points":[{"point":"…","category":"${TEST_POINT_CATEGORIES.join('|')}","detail":"…","board_index":1}],"conflicts":[{"message":"原文…与画板…不一致","board_index":1}]}`;
  }
  return `${common}
${textBlock}

【本组画板（board_index 从 1 开始）】
${boardList}

请以需求评审专家视角做「原文 ↔ 原型」一致性走查，只报告有实际证据的差异，逐类检查：
- field_missing：字段缺失/多出（原文写了图片没有的字段，或图片画了原文没有的字段）；
- state_missing：状态缺失（原文提到的状态在画板中无对应呈现，或画板状态在原文无依据）；
- flow_gap：流程断链（画板链路缺少原文步骤的出口，或原文流程在画板中无法走通）；
- copy_mismatch：文案不一致（按钮/提示/标签文字与原文不同）。
没有差异的维度不要凑数；每条给出具体证据。输出 JSON：{"diffs":[{"kind":"field_missing|state_missing|flow_gap|copy_mismatch","severity":"high|medium|low","message":"具体差异与证据","board_index":1}],"conflicts":[]}；
`;
}

/** 校验模型给出的 board_index 并映射回画板 id；非法一律 null（章节级溯源兜底，不臆造） */
function boardIdOfIndex(raw: unknown, group: ProtoSectionGroup): number | null {
  const index = Number(raw);
  if (!Number.isInteger(index) || index < 1 || index > group.boards.length) return null;
  return group.boards[index - 1].id;
}

function protoText(value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean).join('；');
  return String(value ?? '').trim();
}

/** 模型输出 → 原型测试点草稿：兼容 point/title、detail/steps+expected/coverage 两种字段风格。 */
function normalizeProtoPoints(rawPoints: unknown, group: ProtoSectionGroup): ProtoPointDraft[] {
  if (!Array.isArray(rawPoints)) return [];
  return rawPoints
    .map((raw: any) => {
      const title = protoText(raw?.point || raw?.title || raw?.name);
      if (!title) return null;
      const method = protoText(raw?.steps ?? raw?.method);
      const expected = protoText(raw?.expected);
      const coverage = protoText(raw?.coverage);
      const detail = [
        protoText(raw?.detail) || (method ? `方法：${method}` : ''),
        expected ? `预期：${expected}` : '',
        coverage ? `覆盖：${coverage}` : '',
      ].filter(Boolean).join('；');
      return {
        point: title.slice(0, 300),
        category: normalizePointCategory(protoText(raw?.category || raw?.dimension)),
        detail: detail.slice(0, 1000),
        section_id: group.section_id,
        section_title: group.section_title,
        board_id: boardIdOfIndex(raw?.board_index, group),
      } as ProtoPointDraft;
    })
    .filter((point: ProtoPointDraft | null): point is ProtoPointDraft => point !== null);
}

export async function extractTestPointsFromProto(
  projectId: number,
  groups: ProtoSectionGroup[],
  opts?: { signal?: AbortSignal; endpoint?: { id: number; name: string } }
): Promise<ProtoExtractOutcome> {
  const system = `你是资深黑盒与 UI 测试专家，正在基于需求原文与设计稿画板为「${projectId}」号项目的需求文档提取测试点。只输出合法 JSON。${opts?.endpoint ? `本批画板全部属于「${opts.endpoint.name}」，测试点必须与该端形态一致。` : ''}`;
  const outcomes = await mapWithConcurrency(groups, CONCURRENCY, async (group, index) => {
    try {
      const result = await jsonCompletionVision(groupPrompt(group, 'points', opts?.endpoint), {
        system,
        imageDataUrls: group.imageDataUrls,
        max_tokens: 8000,
        signal: opts?.signal,
      });
      const rawPoints = pickTestPointArray(result);
      // 键缺失不能静默当 0 点：否则模型结构漂移会伪装成“本组没有测试点”，工作台空结果显示成功。
      if (!rawPoints) throw new AiError('AI 返回内容中没有测试点数组（输出可能被截断或结构不符）');
      const points = normalizeProtoPoints(rawPoints, group);
      const warnings = (Array.isArray(result?.conflicts) ? result.conflicts : [])
        .map((c: any) => String(c?.message || '').trim())
        .filter(Boolean)
        .map((m: string) => `[${group.section_title || '文档级绑定'}] ${m}`.slice(0, 400));
      return { points, warnings, failure: '' };
    } catch (error) {
      // 视觉模型同样可能撞到输出上限：从截断文本抢救已闭合的测试点，避免整组作废。
      const raw = error instanceof AiError ? error.raw : undefined;
      const rescued = raw ? normalizeProtoPoints(salvageJsonArrayByKeys(raw, ['points', 'testPoints']), group) : [];
      if (rescued.length) {
        return { points: rescued, warnings: [], failure: `第 ${index + 1}/${groups.length} 组（${group.section_title || '文档级'}）：输出被截断，已保留 ${rescued.length} 条` };
      }
      return { points: [], warnings: [], failure: `第 ${index + 1}/${groups.length} 组（${group.section_title || '文档级'}）：${error instanceof Error ? error.message : '提取失败'}` };
    }
  });
  const merged: ProtoPointDraft[] = [];
  const seen = new Set<string>();
  const warnings: string[] = [];
  const failures: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.failure) failures.push(outcome.failure);
    warnings.push(...outcome.warnings);
    for (const point of outcome.points) {
      const key = `${point.section_id ?? ''}:${point.point.replace(/[\s，,。；;：:（）()【】\[\]\-]/g, '').toLowerCase()}`;
      if (key && !seen.has(key)) {
        seen.add(key);
        merged.push(point);
      }
    }
  }
  if (!merged.length) throw new AiError(`未能从画板提取出测试点。${failures[0] || '模型未返回有效测试点，请重试'}`);
  return { points: merged, warnings, failures };
}

/* ---------------- 批次二：原文-原型一致性走查 ---------------- */

export type ConsistencyDiffKind = 'field_missing' | 'state_missing' | 'flow_gap' | 'copy_mismatch';
const DIFF_KINDS: readonly string[] = ['field_missing', 'state_missing', 'flow_gap', 'copy_mismatch'];

export interface ConsistencyDiff {
  kind: ConsistencyDiffKind;
  severity: 'high' | 'medium' | 'low';
  message: string;
  section_id: string | null;
  board_id: number | null;
}

export interface ConsistencyOutcome {
  diffs: ConsistencyDiff[];
  warnings: string[];
  failures: string[];
}

/* ---------------- 批次五：Agent 画板理解 ---------------- */

export interface ProtoBoardInsight {
  board_id: number | null;
  board_name: string;
  section_id: string | null;
  section_title: string;
  page: string;
  fields: string[];
  controls: string[];
  states: string[];
  texts: string[];
  navigation: string[];
  test_focus: string[];
  uncertainties: string[];
}

export interface ProtoAnalyzeOutcome {
  boards: ProtoBoardInsight[];
  warnings: string[];
  failures: string[];
}

function textList(value: unknown, limit = 10): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item ?? '').trim()).filter(Boolean).slice(0, limit).map((item) => item.slice(0, 160));
}

/** 结构化理解画板：字段/控件/状态/文案/跳转/测试关注点；只依据图片与给定原文，不产出业务规则。 */
export async function analyzeProtoBoards(
  projectId: number,
  groups: ProtoSectionGroup[],
  opts?: { focus?: string; requirementText?: string; endpoint?: { id: number; name: string }; signal?: AbortSignal }
): Promise<ProtoAnalyzeOutcome> {
  const system = `你是资深产品与测试分析师，正在为「${projectId}」号项目识别设计稿画板。只输出合法 JSON。${opts?.endpoint ? `本批画板全部属于「${opts.endpoint.name}」，只按该端形态描述。` : ''}`;
  const outcomes = await mapWithConcurrency(groups, CONCURRENCY, async (group, index) => {
    try {
      const boardList = group.boards.map((b, i) => `${i + 1}. ${b.name}`).join('\n');
      const requirementBlock = opts?.requirementText
        ? `【需求原文（节选，可能不完整）】\n${opts.requirementText}`
        : '【需求原文】（未提供；只依据图片中明确可见的界面元素与通用 UI 常识，禁止臆造业务规则）';
      const focus = opts?.focus ? `【本次分析重点】${opts.focus}` : '';
      const prompt = `同组画板是同一界面的状态变体，请把它们当作同一流程的不同状态一起分析，不要逐图重复。
${requirementBlock}
${focus}
【本组画板（board_index 从 1 开始）】
${boardList}

请逐张画板输出结构化 UI 清单：
- page：页面/模块名称；
- fields：可见字段与展示项；
- controls：按钮、输入框、开关、下拉等可操作控件；
- states：画板中呈现的状态（初始/校验/成功/空态等）；
- texts：影响理解的关键文案；
- navigation：可判断的跳转/返回关系；
- test_focus：值得测试的交互、规则或风险点；
- uncertainties：图片无法确认、需要人确认的内容。
只写图片或原文中有依据的内容；不确定的放进 uncertainties，不要编造。
输出 JSON：{"boards":[{"board_index":1,"page":"…","fields":["…"],"controls":["…"],"states":["…"],"texts":["…"],"navigation":["…"],"test_focus":["…"],"uncertainties":["…"]}],"conflicts":["原文与图片不一致之处"]}`;
      const result = await jsonCompletionVision(prompt, {
        system,
        imageDataUrls: group.imageDataUrls,
        max_tokens: 5000,
        signal: opts?.signal,
      });
      const boards: ProtoBoardInsight[] = (Array.isArray(result?.boards) ? result.boards : [])
        .map((raw: any) => {
          const boardIndex = Number(raw?.board_index);
          const board = Number.isInteger(boardIndex) && boardIndex >= 1 && boardIndex <= group.boards.length
            ? group.boards[boardIndex - 1]
            : null;
          return {
            board_id: board?.id ?? null,
            board_name: board?.name || (group.section_title || '未命名画板'),
            section_id: group.section_id,
            section_title: group.section_title,
            page: String(raw?.page || '').trim().slice(0, 160),
            fields: textList(raw?.fields),
            controls: textList(raw?.controls),
            states: textList(raw?.states),
            texts: textList(raw?.texts),
            navigation: textList(raw?.navigation),
            test_focus: textList(raw?.test_focus),
            uncertainties: textList(raw?.uncertainties),
          };
        })
        .filter((item: ProtoBoardInsight) => item.board_id !== null || item.page || item.fields.length);
      const warnings = (Array.isArray(result?.conflicts) ? result.conflicts : [])
        .map((item: any) => String(item ?? '').trim())
        .filter(Boolean)
        .slice(0, 10)
        .map((item: string) => `[${group.section_title || '文档级绑定'}] ${item}`.slice(0, 400));
      return { boards, warnings, failure: '' };
    } catch (error) {
      return { boards: [], warnings: [], failure: `第 ${index + 1}/${groups.length} 组（${group.section_title || '文档级'}）：${error instanceof Error ? error.message : '识别失败'}` };
    }
  });
  const boards: ProtoBoardInsight[] = [];
  const warnings: string[] = [];
  const failures: string[] = [];
  for (const outcome of outcomes) {
    boards.push(...outcome.boards);
    warnings.push(...outcome.warnings);
    if (outcome.failure) failures.push(outcome.failure);
  }
  return { boards, warnings, failures };
}

/** 模型输出 → 走查差异：kind/severity 受控，无法归属画板时落到章节级。 */
function toConsistencyDiffs(rawDiffs: unknown, group: ProtoSectionGroup): ConsistencyDiff[] {
  if (!Array.isArray(rawDiffs)) return [];
  return rawDiffs
    .map((raw: any) => {
      const message = String(raw?.message || '').trim();
      const kind = String(raw?.kind || '');
      if (!message || !DIFF_KINDS.includes(kind)) return null;
      const severity = ['high', 'medium', 'low'].includes(String(raw?.severity)) ? (String(raw.severity) as ConsistencyDiff['severity']) : 'medium';
      return { kind: kind as ConsistencyDiffKind, severity, message: message.slice(0, 500), section_id: group.section_id, board_id: boardIdOfIndex(raw?.board_index, group) };
    })
    .filter((d: ConsistencyDiff | null): d is ConsistencyDiff => d !== null);
}

export async function walkProtoConsistency(
  projectId: number,
  groups: ProtoSectionGroup[],
  opts?: { signal?: AbortSignal; endpoint?: { id: number; name: string } }
): Promise<ConsistencyOutcome> {
  const system = `你是资深需求评审专家，正在做需求原文与设计稿的一致性走查。只输出合法 JSON。${opts?.endpoint ? `本批画板属于「${opts.endpoint.name}」，只按该端形态判断差异。` : ''}`;
  const outcomes = await mapWithConcurrency(groups, CONCURRENCY, async (group, index) => {
    try {
      const result = await jsonCompletionVision(groupPrompt(group, 'consistency', opts?.endpoint), {
        system,
        imageDataUrls: group.imageDataUrls,
        max_tokens: 4000,
        signal: opts?.signal,
      });
      // diffs 缺失不能静默当「无差异」：那会把结构漂移伪装成走查通过（假阴性）。
      if (!Array.isArray(result?.diffs)) throw new AiError('AI 返回内容中没有 diffs 差异数组（输出可能被截断或结构不符）');
      const diffs = toConsistencyDiffs(result.diffs, group);
      const warnings = (Array.isArray(result?.conflicts) ? result.conflicts : [])
        .map((c: any) => String(c?.message || '').trim())
        .filter(Boolean)
        .map((m: string) => `[${group.section_title || '文档级绑定'}] ${m}`.slice(0, 400));
      return { diffs, warnings, failure: '' };
    } catch (error) {
      // 视觉模型同样可能撞输出上限：从截断文本抢救已闭合的差异条目，避免整组作废。
      const raw = error instanceof AiError ? error.raw : undefined;
      const salvaged = raw ? toConsistencyDiffs(salvageJsonArray(raw, 'diffs'), group) : [];
      if (salvaged.length) {
        return { diffs: salvaged, warnings: [], failure: `第 ${index + 1}/${groups.length} 组（${group.section_title || '文档级'}）：输出被截断，已保留 ${salvaged.length} 条差异` };
      }
      return { diffs: [], warnings: [], failure: `第 ${index + 1}/${groups.length} 组（${group.section_title || '文档级'}）：${error instanceof Error ? error.message : '走查失败'}` };
    }
  });
  const diffs: ConsistencyDiff[] = [];
  const warnings: string[] = [];
  const failures: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.failure) failures.push(outcome.failure);
    warnings.push(...outcome.warnings);
    diffs.push(...outcome.diffs);
  }
  return { diffs, warnings, failures };
}
