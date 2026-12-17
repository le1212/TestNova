/** 需求测试点/用例生成：pointsA。 */
/** Requirement test-point extraction, case generation and failure analysis. */
import { getSetting } from '../db.js';

import { AiError, jsonCompletion, salvageJsonArrayByKeys } from './client.js';
import { mapWithConcurrency } from './concurrency.js';
import { skillContext } from './skills.js';
import { assessTestPointDesign, normalizeTestPointDesign, TEST_POINT_TECHNIQUES } from './testPointDesign.js';
import { listPointAnalysisContents } from '../modules/ai/index.js';
import { normalizeForMatch } from '../lib/textNormalize.js';

/** 长文档分块后逐块调用模型（单次十秒级），以小并发池执行；并发再高容易触发服务限流（client 已带 429 退避）。 */
export const DEFAULT_AI_CALL_CONCURRENCY = 3;

/**
 * 单任务的本地并发：与设置页「后台任务并发」同源（全局 AiGate 也按该值限流），
 * 设置调大后分块提取能真正加速，而不是被写死的 3 卡住。
 */
export function aiCallConcurrency(): number {
  const parsed = Number(getSetting('ai.batch_concurrency'));
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(20, Math.round(parsed)) : DEFAULT_AI_CALL_CONCURRENCY;
}

/** 用例生成提示词版本：随生成结果一起落库，便于回溯某批用例由哪版约束产出。 */
export const CASE_GENERATION_PROMPT_VERSION = 'case-generation-v5';

/** 供应商在持续负载下偶发"200 但内容截断"/503 窗口型失败：分块主调用失败后退避重试一次（窗口常达数十秒，退避太短撞不出去） */
export const CHUNK_RETRY_DELAY_MS = 8_000;

/** 自检补漏轮按「本次调用的原文体量」设闸（14k 字符 ≈ 旧「分块数≤2×7000」的覆盖面）。
 *  圈选提取已拆成单点一块，闸门按点自身体量判断，不再因同批点多而整体失去补漏能力；
 *  整篇文档提取仍按整篇总字数判断，避免"全量文档 × 双轮"的持续负载把网关拖垮。 */
export const REFLECT_MAX_INPUT_CHARS = 14_000;

/**
 * 整篇文档提取的分块字符预算：输出规模与输入体量成正比（点数、结构化字段篇幅都随输入增长），
 * 单块越小单次输出越接近预算内必然完整——对标成熟生态共识（Instructor/Vercel AI SDK/n8n 批量实践）：
 * 截断不靠加大 max_tokens 治理，靠限制单次调用的产出规模；额度重试梯子只作兜底。
 * 圈选需求点提取已改为「一个需求点一次调用」，不参与本预算。
 */
export const EXTRACTION_CHUNK_CHARS = 3_000;

export const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 分块调用重试包装：失败退避一次后重试（主动取消时不重试），仍失败则抛出最后一次错误 */
export async function withChunkRetry<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await delay(CHUNK_RETRY_DELAY_MS);
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (signal?.aborted) break;
    }
  }
  throw lastError instanceof Error ? lastError : new AiError('提取失败');
}

/** 可拆批重试的失败：截断/JSON 形状异常/期望数组缺失；纯网络错误交给 withChunkRetry 的同预算重试。 */
export function isSplittableFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /截断|JSON|返回内容中没有|输出可能|finish_reason=length/i.test(message);
}

/** 按最接近中点的空行拆成两段；找不到合适边界时退回字符中点，太短的文本不拆。 */
export function splitTextAtParagraph(text: string): [string, string] | null {
  if (text.length < 400) return null;
  const middle = Math.floor(text.length / 2);
  const paragraph = text.lastIndexOf('\n\n', middle);
  const splitAt = paragraph > 200 ? paragraph : middle;
  const left = text.slice(0, splitAt).trim();
  const right = text.slice(splitAt).trim();
  return left && right ? [left, right] : null;
}

export interface TestPoint {
  point: string;
  category: string;
  detail?: string;
  /** 提取时 AI 引用的需求点标题，用于服务端受控匹配出 requirement_point_id */
  requirement_point?: string;
  /** 测试设计字段：测试点是「测什么」的设计对象，不再只有一句 detail */
  priority?: string;
  technique?: string;
  precondition?: string;
  method?: string;
  test_data?: string;
  expected?: string;
  /** 需求原文逐字依据与定位：生成用例时用来防止按通用经验编造 */
  source_excerpt?: string;
  source_ref?: string;
  /** complete = 设计字段齐全且无未确认占位；incomplete = 需补齐；unknown = 存量行 */
  quality_status?: 'complete' | 'incomplete' | 'unknown';
  /** 已落库测试点 id：批量生成时随结果回传，导入后写入 case_test_points */
  test_point_id?: number | null;
}

export { normalizeForMatch } from '../lib/textNormalize.js';

/** 标题受控匹配：先按引用精确匹配，再按标题包含关系兜底（短标题不参与，防误命中）。 */
export function matchRequirementPoint(
  testPoint: { point: string; detail?: string; requirement_point?: string },
  points: Array<{ id: number; title: string }>
): number | null {
  const cited = normalizeForMatch(testPoint.requirement_point || '');
  if (cited) {
    const direct = points.find((point) => normalizeForMatch(point.title) === cited);
    if (direct) return direct.id;
  }
  const text = normalizeForMatch(`${testPoint.point} ${testPoint.detail || ''} ${testPoint.requirement_point || ''}`);
  let matched: { id: number } | null = null;
  let matchedLength = 0;
  for (const point of points) {
    const title = normalizeForMatch(point.title);
    if (title.length >= 6 && text.includes(title) && title.length > matchedLength) {
      matched = point;
      matchedLength = title.length;
    }
  }
  return matched?.id ?? null;
}

export interface ScopedRequirementPoint {
  id: number;
  title: string;
  description?: string;
  priority?: string;
  category?: string;
  /** 需求点的权威端（点级优先，缺失时由文档端兜底）；有值时测试点必须按该端形态描述 */
  endpoint_id?: number | null;
  endpoint_name?: string | null;
}

export interface ScopedTestPoint extends TestPoint {
  /** 归属的需求点 id（范围提取时基本确定为输入点，null = AI 未给出且兜底失败） */
  point_id: number | null;
}

/** 测试点去重键：归属点 + 去标点/空白的标题（补漏轮与跨段合并共用同一口径）。 */
export const POINT_TEXT_KEY_RE = /[\s，,。；;：:（）()【】\[\]\-]/g;

export function scopedPointKey(point: { point: string; point_id?: number | null }): string {
  return `${point.point_id ?? 'x'}:${point.point.replace(POINT_TEXT_KEY_RE, '').toLowerCase()}`;
}

/** 测试点结果 → 客户端契约形状：point_id 数字引用翻译为 requirement_point_id + 标题。同步路由与后台任务必须共用本映射，避免两处形状发散。 */
export function toClientTestPoints(points: ScopedTestPoint[], scope: Array<{ id: number; title: string }>) {
  return points.map((point) => {
    const matched = point.point_id ? scope.find((p) => p.id === point.point_id) : null;
    return {
      point: point.point,
      category: point.category,
      detail: point.detail,
      priority: point.priority,
      technique: point.technique,
      precondition: point.precondition,
      method: point.method,
      test_data: point.test_data,
      expected: point.expected,
      source_excerpt: point.source_excerpt,
      source_ref: point.source_ref,
      quality_status: point.quality_status,
      requirement_point_id: point.point_id,
      requirement_point_title: matched?.title || null,
    };
  });
}

export const TEST_POINT_CATEGORIES = [
  '功能', '等价类', '边界值', '决策表', '状态迁移', '场景', '异常',
  '因果图', '正交组合', '探索性', '兼容', '性能', '安全', '交互', '可用性',
] as const;

/** 需要按设计方法展开多个覆盖项的测试点方法：只产出 1 条用例时提示人工复核，而不是自动凑条数。 */
export const TECHNIQUE_HEAVY = new Set(['等价类', '边界值', '决策表', '状态迁移', '正交组合', '因果图']);

/** 归一化模型给出的测试点分类：别名「边界」映射为边界值，不在白名单的一律兜底为功能（文本与原型视觉两条提取链路共用）。 */
export function normalizePointCategory(rawCategory: string): string {
  if (rawCategory === '边界') return '边界值';
  if (TEST_POINT_CATEGORIES.includes(rawCategory as typeof TEST_POINT_CATEGORIES[number])) return rawCategory;
  return '功能';
}

/** 提取类调用统一保留思考（思考更利于覆盖完备性），预算给足避免思考挤占输出导致截断；低温度压低多次提取的产出波动。
 *  截断时由调用方拆小批次重跑，禁止 client 内部“压缩字段/减少条数”的降级重试，否则详细度会被无声压没。 */
export const EXTRACTION_JSON_OPTS = { max_tokens: 12_000, keepThinking: true, temperature: 0.3, allowCompressRetry: false } as const;

/** 圈选提取的单次输出条数上限（实测依据）：12 条在 900-1200 字单点上稳定不截断；
 *  截断/失败时降到 8 条重试，长点超出的部分由补漏轮（每轮 8 条、最多两轮）续生成。 */
export const SCOPED_POINT_MAX_PER_CALL = 12;
export const SCOPED_POINT_MAX_RETRY = 8;
/** 补漏轮只补遗漏，单轮产出更小，避免再次撞输出上限。 */
export const REFLECT_MAX_OUTPUT = 8;
/** 整篇文档提取的单次条数预算与最后降级档：3000 字/段在 12k 输出预算下，段内需求点多时仍需限制单次产出规模；
 *  先按文本对半拆段承接超量，拆不动时再降预算，最后从截断文本抢救已闭合条目。 */
export const WHOLE_DOC_MAX_PER_CALL = 12;
export const WHOLE_DOC_MAX_RETRY = 8;

/**
 * 提取输出契约：两条提取链路（整篇文档 / 圈定需求点）共用同一份字段规则，避免提示词与归一化各写一套。
 * detail 不再由模型输出，服务端按 method/test_data/expected 确定性拼装，杜绝两套事实互相矛盾。
 */
export const TEST_POINT_DESIGN_RULES = `【设计粒度】同一验证目标下的等价类、边界、状态变体合并为一个测试点；不要把「点击/打开」这类单一操作拆成独立测试点。每个需求点一般 3-12 条，功能块很多时最多 20 条。
【字段要求】每条必须完整给出以下字段；输入内容里找不到依据的测试点不要输出：
- point：对象 + 条件/操作 + 可判定预期，不超过 80 字；
- category：从 ${TEST_POINT_CATEGORIES.join('|')} 中选一个；
- technique：实际使用的设计方法，从 ${TEST_POINT_TECHNIQUES.join('|')} 中选；
- priority：P0/P1/P2/P3；
- precondition：执行前已具备的账号/数据/状态，第一条必须写明入口（已登录对应端并进入被测页面），多条用 \\n 分行；没有则空字符串；
- method：从入口到触发的具体操作路径，必须可执行；
- test_data：具体输入值、数据组合或边界取值，禁止写「有效数据」「合适值」；
- expected：可观察、可判定的结果，多条用 \\n 分行，并与 method 的步骤顺序对应；
- source_excerpt：输入内容中逐字摘录的依据片段，不超过 120 字，不得改写；
- source_ref：需求点编号或章节名。
禁止输出「待确认」「待定」「视情况」等占位；输入内容没有定义的，不要输出该测试点，也不要编造。
输出 JSON：{"points":[{"point":"…","category":"…","technique":"…","priority":"P2","precondition":"…","method":"…","test_data":"…","expected":"…","source_excerpt":"…","source_ref":"…","point_id":12}]}。`;

/** 模型偶发漂移出的外层数组键（实测 testPoints）：识别它们不是纵容，而是避免一次命名漂移废掉整批结果。 */
export const TEST_POINT_ARRAY_KEYS = ['points', 'test_points', 'testPoints'] as const;

/** 输出契约放在 system 末尾与 user 末尾双保险：Skill 包很长时，只写在 system 中段容易被模型忽略。 */
export const TEST_POINT_OUTPUT_CONTRACT = `【输出契约（最高优先级）】本次调用由系统程序直接解析，不是文档、表格或文件交付：只输出一个 JSON 对象，顶层只能有 points 键；禁止任何外层包装、markdown 代码块、解释或前后缀。Skill 中描述的交付物格式一律不适用于本次调用。数组元素必须使用 point/category/technique/priority/precondition/method/test_data/expected/source_excerpt/source_ref 字段；method/expected 用字符串（多条用 \\n 分行），不要用数组。`;

/** 模型给出的需求点引用可能是纯数字、也可能写成「需求点#3853」；只接受能解析成 id 的字符串，避免把章节号误当归属。 */
export function parseCitedPointId(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) && value > 0 ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const exact = text.match(/^(?:需求点|requirement[\s_-]*point)?\s*#?\s*(\d{1,9})$/i);
  if (exact) return Number(exact[1]);
  // 允许「需求点#3853（会员列表）」这类带后缀的写法；但不把「第3章」「3.2.1」里的数字当归属
  const prefixed = text.match(/^(?:需求点|requirement[\s_-]*point)\s*#?\s*(\d{1,9})(?![\d.])/i);
  return prefixed ? Number(prefixed[1]) : null;
}

/**
 * 测试点→需求点的归属兜底：受控数字引用 → 单点块直读 → 标题匹配。
 * 实测模型会把编号写进 source_ref（如「需求点#3853」）而漏填 point_id，只读 point_id 会让整批结果掉进「未归类」，
 * 因此所有可能携带编号的字段都参与解析；最终仍以本次调用候选点为白名单，不信任模型给出的任意 id。
 * 导出供单测覆盖归属兜底（提取链路内部函数）。
 */
export function attributeScopedPoint(raw: any, chunk: ScopedRequirementPoint[]): ScopedTestPoint | null {
  const point = normalizeTestPoint(raw);
  if (!point) return null;
  const candidates = [
    raw?.point_id,
    raw?.pointId,
    raw?.requirement_point_id,
    raw?.requirementPointId,
    raw?.source_ref,
    raw?.source,
  ];
  let pointId: number | null = null;
  for (const candidate of candidates) {
    const citedId = parseCitedPointId(candidate);
    if (citedId !== null && chunk.some((item) => item.id === citedId)) {
      pointId = citedId;
      break;
    }
  }
  if (pointId === null && chunk.length === 1) pointId = chunk[0].id;
  if (pointId === null) pointId = matchRequirementPoint(point, chunk);
  return { ...point, point_id: pointId };
}

/**
 * 自检补漏轮：把首轮清单与需求原文一并回喂，只回收遗漏的测试点（schema 与首轮一致）。
 * 属可选增强：调用方须吞掉本函数的失败并保留首轮结果，不让补漏失败拖垮整次提取。
 */
export async function reflectMissingPoints(
  chunkText: string,
  extracted: Array<{ category: string; point: string }>,
  system: string,
  signal?: AbortSignal,
  maxPerCall?: number
): Promise<any[]> {
  const listText = extracted.map((p, i) => `${i + 1}. [${p.category}] ${p.point}`).join('\n');
  const budget = maxPerCall ? `本次最多输出 ${maxPerCall} 条遗漏测试点。\n` : '';
  const prompt =
    `【需求原文】\n${chunkText}\n\n【已提取的测试点清单】\n${listText}\n\n` +
    `请逐句对照需求原文，只找出上述清单遗漏的高价值测试点：与清单已有条目含义重复的不要输出（换一种措辞也算重复），需求原文没有依据的不要编造，不要为凑数硬凑。` +
    `特别注意检查清单是否遗漏了需求原文有依据的兼容/响应式、性能、安全、并发维度（同样遵循“有据必提、无据禁出”）。` +
    `新增条目必须给出完整字段（method/test_data/expected/source_excerpt 等），找不到原文依据的不要输出。` +
    `${TEST_POINT_DESIGN_RULES}\n${budget}确认没有遗漏时输出 {"points":[]}。\n\n${TEST_POINT_OUTPUT_CONTRACT}`;
  const result = await jsonCompletion(prompt, { system, signal, ...EXTRACTION_JSON_OPTS, expectedKeys: [...TEST_POINT_ARRAY_KEYS] });
  return pickTestPointArray(result) ?? [];
}

/** 按空行边界聚合分块（超长块硬切片，导出仅为便于测试分块不变量）。 */
export function splitRequirementForExtraction(input: string): string[] {
  const blocks = input.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  const append = (part: string) => {
    if (current && current.length + part.length + 2 > EXTRACTION_CHUNK_CHARS) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current}\n\n${part}` : part;
  };
  for (const block of blocks) {
    if (block.length <= EXTRACTION_CHUNK_CHARS) {
      append(block);
      continue;
    }
    for (let start = 0; start < block.length; start += EXTRACTION_CHUNK_CHARS) {
      append(block.slice(start, start + EXTRACTION_CHUNK_CHARS));
    }
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [input];
}

export function normalizeTestPoint(point: any): TestPoint | null {
  const design = normalizeTestPointDesign(point);
  if (!design) return null;
  const quality = assessTestPointDesign(design);
  return {
    point: design.title,
    category: normalizePointCategory(design.category),
    detail: design.detail,
    requirement_point: point?.requirement_point ? String(point.requirement_point).trim() : undefined,
    priority: design.priority,
    technique: design.technique,
    precondition: design.precondition,
    method: design.method,
    test_data: design.test_data,
    expected: design.expected,
    source_excerpt: design.source_excerpt,
    source_ref: design.source_ref,
    quality_status: quality.status,
  };
}

/** 取模型返回的测试点数组：兼容 points/test_points/testPoints 三种外层键；优先非空数组。 */
export function pickTestPointArray(result: unknown): any[] | null {
  if (!result || typeof result !== 'object') return null;
  let empty: any[] | null = null;
  for (const key of TEST_POINT_ARRAY_KEYS) {
    const value = (result as Record<string, unknown>)[key];
    if (!Array.isArray(value)) continue;
    if (value.length) return value;
    empty ??= value;
  }
  return empty;
}

/** 批量归一化 + 丢弃非法条目；提取/补漏/抢救共用，避免三处各自实现导致行为漂移。 */
export function normalizeTestPointCollection(rawPoints: unknown): TestPoint[] {
  if (!Array.isArray(rawPoints)) return [];
  return rawPoints.map(normalizeTestPoint).filter((point): point is TestPoint => !!point);
}

export async function extractTestPoints(projectId: number, input: string): Promise<{ points: TestPoint[]; failures: string[] }> {
  const system =
    (await skillContext(projectId, input, [], { inlineFiles: true })) +
    `\n你是资深黑盒与 UI 测试专家。严格按下方注入的测试设计规范（Skill 及其附属文件，若无则按你自身的测试设计方法论）提取高价值测试点。当前需求文本就是唯一事实来源，不需要检索其他知识库。
${TEST_POINT_DESIGN_RULES}
本文档没有需求点编号清单，point_id 一律留空。
不要把控件名称或“验证页面适配”当作测试点。
有输入规则才用等价类/边界值；有多条件结果才用决策表/因果图；有状态、次数限制或锁定才用状态迁移；有业务链路才覆盖正常/异常/备选场景。
非功能维度按“有据必提、无据禁出”双闸处理，且每条 point 都要能指回需求原文依据：
- 兼容/响应式/可用性：需求涉及 Web/UI（页面、弹窗、浏览器、移动端或分辨率适配）时必须覆盖；测试点必须按端形态描述，小程序端没有浏览器、多标签页与 localStorage，浏览器专属验证（如多浏览器兼容、bfcache、标签页同步）不得写成小程序端的测试点；
- 性能/安全/并发：需求有明确依据（SLA 或容量指标、高频/大批量场景、鉴权/敏感数据/越权入口、并发竞争）时必须覆盖；没有任何依据时一条不许出，禁止为凑分类编造。\n${TEST_POINT_OUTPUT_CONTRACT}`;
  const chunks = splitRequirementForExtraction(input);
  const budgetedPrompt = (text: string, maxPerCall: number) =>
    `【输出预算】本次调用最多输出 ${maxPerCall} 条测试点；优先保留价值最高、维度互不重复的条目，其余由拆段或补漏承接。\n\n${text}\n\n${TEST_POINT_OUTPUT_CONTRACT}`;
  const extractOnce = async (text: string, maxPerCall: number): Promise<TestPoint[]> => {
    const result = await jsonCompletion(budgetedPrompt(text, maxPerCall), { system, ...EXTRACTION_JSON_OPTS, expectedKeys: [...TEST_POINT_ARRAY_KEYS] });
    // 键在但值不是数组（形状重试后仍跑偏）视为该段失败，不能静默当 0 点成功；键全缺时 jsonCompletion 已带期望键重试并抛出带原始返回的详细错误
    const rawPoints = pickTestPointArray(result);
    if (!rawPoints) throw new AiError('AI 返回内容中没有测试点数组（输出可能被截断）');
    return normalizeTestPointCollection(rawPoints);
  };
  /** 截断/JSON 失败时对半拆开重跑：比“压缩输出”更能保住详细度，也避免整段失败拖垮批量任务。 */
  const extractChunk = async (text: string, depth = 0): Promise<{ points: TestPoint[]; error: string }> => {
    try {
      return { points: await withChunkRetry(() => extractOnce(text, WHOLE_DOC_MAX_PER_CALL)), error: '' };
    } catch (initialError) {
      let error = initialError;
      const halves = depth < 2 && isSplittableFailure(error) ? splitTextAtParagraph(text) : null;
      if (halves) {
        const [left, right] = await Promise.all([extractChunk(halves[0], depth + 1), extractChunk(halves[1], depth + 1)]);
        return { points: [...left.points, ...right.points], error: [left.error, right.error].filter(Boolean).join('；') };
      }
      // 已拆到最短仍截断：先降一档预算重跑，再抢救已闭合条目，避免整段作废
      if (isSplittableFailure(error)) {
        try {
          return { points: await withChunkRetry(() => extractOnce(text, WHOLE_DOC_MAX_RETRY)), error: '' };
        } catch (retryError) {
          error = retryError;
        }
      }
      const raw = error instanceof AiError ? error.raw : undefined;
      const rescued = raw ? normalizeTestPointCollection(salvageJsonArrayByKeys(raw, TEST_POINT_ARRAY_KEYS)) : [];
      if (rescued.length) return { points: rescued, error: `输出被截断，已保留 ${rescued.length} 条，建议重新提取补齐` };
      return { points: [], error: error instanceof Error ? error.message : '提取失败' };
    }
  };
  const outcomes = await mapWithConcurrency(chunks, aiCallConcurrency(), async (chunk, index) => {
    const outcome = await extractChunk(chunk);
    const points = outcome.points;
    const chunkError = outcome.error ? `第 ${index + 1}/${chunks.length} 段：${outcome.error}` : '';
    // 拆批后一半成功、一半失败：保留成功部分，同时把失败段上报，不能整段丢弃
    if (!points.length && chunkError) return { points: [], error: chunkError };
    // 自检补漏：仅小体量文档开启（按原文总字数设闸），对照原文回收首轮遗漏（失败只告警，不影响首轮结果；重复项由合并去重兜住）
    if (input.length <= REFLECT_MAX_INPUT_CHARS) {
      try {
        const missingRaw = await reflectMissingPoints(chunk, points, system, undefined, REFLECT_MAX_OUTPUT);
        for (const raw of missingRaw) {
          const point = normalizeTestPoint(raw);
          if (point) points.push(point);
        }
      } catch (error: any) {
        console.warn(`[ai] 第 ${index + 1}/${chunks.length} 段自检补漏失败（保留首轮结果）：${error?.message || error}`);
      }
    }
    return { points, error: chunkError };
  });
  const merged: TestPoint[] = [];
  const seen = new Set<string>();
  const failures: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.error) failures.push(outcome.error);
    for (const point of outcome.points) {
      const key = point.point.replace(POINT_TEXT_KEY_RE, '').toLowerCase();
      if (key && !seen.has(key)) {
        seen.add(key);
        merged.push(point);
      }
    }
  }
  if (!merged.length) throw new AiError(`未能提取出测试点。${failures[0] || '模型未返回有效测试点，请重试'}`);
  if (failures.length) console.warn(`[ai] 提取测试点部分分块失败（已跳过 ${failures.length} 段）：${failures.join('；')}`);
  return { points: merged, failures };
}

/** 单点描述预算：宁多勿漏（结构化字段需要完整规则支撑）；超长描述显式截断由调用方在文本尾部标注。 */
export const POINT_DESCRIPTION_CHARS = 4_000;

export function scopedPointText(point: ScopedRequirementPoint): string {
  const endpoint = point.endpoint_name ? `【端：${point.endpoint_name}】` : '';
  const description = point.description || '';
  const truncated = description.length > POINT_DESCRIPTION_CHARS ? '\n（描述超出单点预算，后文已截断）' : '';
  return `需求点#${point.id}${point.priority ? `[${point.priority}]` : ''}${endpoint} ${point.title}${point.category ? `（分类：${point.category}）` : ''}\n${description.slice(0, POINT_DESCRIPTION_CHARS)}${truncated}`;
}

/**
 * 点级深度分析（迁移 073 的 understanding/acceptance_criteria/risks/test_scenarios）：
 * 只在已生成且未失效时注入，把“需求理解”直接带进测试设计，避免只看到压缩后的需求点描述。
 */
export async function loadPointAnalysisByIds(ids: number[]): Promise<Map<number, string>> {
  const unique = [...new Set(ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!unique.length) return new Map();
  const rows = await listPointAnalysisContents(unique);
  const out = new Map<number, string>();
  for (const row of rows) {
    let content: any;
    try {
      content = JSON.parse(row.content_json || '{}');
    } catch {
      continue;
    }
    const parts: string[] = [];
    const push = (label: string, value: unknown) => {
      if (!Array.isArray(value)) return;
      const items = value.map((item) => String(item).trim()).filter(Boolean).slice(0, 3);
      if (items.length) parts.push(`${label}：${items.join('；')}`);
    };
    push('理解', content.understanding);
    push('验收关注', content.acceptance_criteria);
    push('风险', content.risks);
    push('建议场景', content.test_scenarios);
    if (parts.length) out.set(Number(row.requirement_point_id), parts.join('\n').slice(0, 900));
  }
  return out;
}

export async function loadPointAnalysisContext(points: ScopedRequirementPoint[]): Promise<Map<number, string>> {
  return loadPointAnalysisByIds(points.map((point) => Number(point.id)));
}

export function scopedPointPromptText(point: ScopedRequirementPoint, analysisById: Map<number, string>): string {
  const analysis = analysisById.get(Number(point.id));
  return analysis ? `${scopedPointText(point)}\n【点级分析】${analysis}` : scopedPointText(point);
}

/**
 * 圈选提取分块：每个需求点独立成块。
 *
 * 历史实现按「2 个需求点共用一次调用、共享 12 条输出预算」聚合，实测两点同批时模型会把预算倾斜给
 * 内容更长的第一个点（真实任务分布 19/4、8/4），并因跨点引用导致归属错乱；单点提取则稳定 12-17 条。
 * 单点一块让每个需求点都获得与「单独提取」完全一致的预算、补漏轮与确定性归属，
 * 批量质量不再随同批点数衰减；吞吐由并发池承担，不再靠合并调用省请求。
 */
export function chunkScopedPoints(points: ScopedRequirementPoint[]): ScopedRequirementPoint[][] {
  return points.map((point) => [point]);
}

/**
 * 为圈定的需求点范围提取测试点：每个需求点独立调用模型，归属由本次候选点白名单兜底
 * （point_id / source_ref 中的需求点编号 → 单点块直读 → 标题匹配）。
 * opts.signal：后台任务取消用——中止在途请求、跳过剩余分块与补漏轮。
 * opts.onProgress：后台任务进度（已完成需求点数 / 总数），供工作台展示提取进度。
 */
