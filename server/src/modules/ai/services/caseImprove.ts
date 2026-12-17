/**
 * 用例 AI 改进稿的提示词与草稿整形。
 *
 * 把「检查结论 → 可改写字段」收在一处：生成侧按结论范围声明可改字段并要求前置条件只写
 * 「执行者能直接开跑」的最小必要集，写回侧再按同一映射裁剪草稿。缺了这层口径，模型会把前置条件
 * 写成穷举清单（实测从 4 条扩到 9 条），而检查侧问的是「能否直接开始执行」——越改进越难通过。
 *
 * 「越改越远」的第二个根源是口径分裂：改进稿不知道检查按什么标准打分，只能盲改。这里把
 * caseExecutabilityQuestions 的判定标准原文注入提示词，让模型对着评分口径写；数据规则同步放开为
 * 「受控示例值」——旧规则禁止编造数据，模型被逼出「账号A/等级A/B」这类抽象代号，复检时步骤
 * 反而更含糊，形成「改进 → 占位符 → 更差」的死循环。占位符由 draftFromModel 检出并随草稿上报。
 */
import { caseExecutabilityQuestions } from '../../../ai/decisionScenarios.js';

export type ImproveFieldKey = 'precondition' | 'steps' | 'expected';

/** 结论文案名（提示词里告诉模型每条结论管什么） */
const FINDING_FIELD_LABEL: Record<string, string> = {
  precondition_adequate: '前置条件',
  steps_executable: '测试步骤',
  expected_verifiable: '预期结果',
  boundary_covered: '边界覆盖',
};

/**
 * 结论 → 允许改写的字段（唯一事实来源）；边界覆盖没有独立字段，只能通过步骤与预期体现。
 * 未登记的结论一律不放行任何字段（fail-closed）：放行等于把「一次点击顺带改写无关字段」的缺陷原样放回。
 */
export const FINDING_WRITABLE_FIELDS: Record<string, ImproveFieldKey[]> = {
  precondition_adequate: ['precondition'],
  steps_executable: ['steps'],
  expected_verifiable: ['expected'],
  boundary_covered: ['steps', 'expected'],
};

const FIELD_LABEL: Record<ImproveFieldKey, string> = { precondition: '前置条件', steps: '测试步骤', expected: '预期结果' };
/** 步骤条数上限：只为兜底极端输出（max_tokens 1200 实际远小于此），超出即截断 */
const MAX_STEPS = 100;
/** notes 条数上限，与其它 AI 场景（缺陷分析等）保持同一口径 */
const MAX_NOTES = 6;

export interface ImproveDraft {
  precondition: string;
  steps: string[];
  expected: string;
  notes: string[];
}

export interface ImproveFindingInput {
  code: string;
  level: string;
  message: string;
  confidence?: number | null;
}

/** 该结论是否已登记可改写字段；未登记时路由应明确回绝而不是放宽范围。 */
export function isRegisteredFindingCode(code: string): boolean {
  return code in FINDING_WRITABLE_FIELDS;
}

/** 文本字段：接受字符串或字符串数组（模型偶尔用数组给长文本），其余类型视为未提供。 */
function toText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(toText).filter(Boolean).join('\n');
  return '';
}

/** 列表项：只接受字符串本身——步骤里嵌套数组/对象属格式错误，丢弃而不是拼成脏文本。 */
function toStringItem(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 列表字段：逐项只接受字符串，空项丢弃，上限 max 条。 */
function toList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(toStringItem).filter(Boolean).slice(0, max);
}

/** 本次结论允许改写的字段集合；未登记的结论不贡献任何字段。 */
export function writableFieldsFor(findings: ImproveFindingInput[]): Set<ImproveFieldKey> {
  return new Set(findings.flatMap((finding) => FINDING_WRITABLE_FIELDS[finding.code] ?? []));
}

export type DraftPlaceholder = { field: ImproveFieldKey; label: string; samples: string[] };

export interface ImproveDraftResult {
  draft: ImproveDraft;
  /** 模型填了但不在本次结论范围内的字段：界面据此说明「已按结论范围忽略」，不静默丢弃 */
  dropped: ImproveFieldKey[];
  /** 检出的占位数据（如「账号A」「等级A/B」）：应用前必须人工改成真实值，否则复检仍会判含糊 */
  placeholders: DraftPlaceholder[];
}

/** 占位数据特征：域名词 + 单字母代号、通用占位词、「A/B」式代号。只抓高置信模式，避免误伤正常文案。 */
const PLACEHOLDER_PATTERNS: Array<{ re: RegExp; label: string }> = [
  // 负向断言只排除拉丁字母续写（避免命中英文单词），后面跟汉字/标点都算代号（账号A与密码、等级A/B）
  { re: /(?:账号|用户名?|等级|角色|权限|会员|后台|部门|编号|订单号?|手机号|姓名|邮箱)[：:]?\s*[A-E](?![_A-Za-z])/g, label: '「域名词+字母」代号（如：账号A）' },
  { re: /(?:某某|某用户|某账号|xxx|XXX|×××)/g, label: '通用占位词（某某/xxx）' },
  { re: /[A-E]\s*\/\s*[B-E](?![\w一-龥])/g, label: '「A/B」式代号' },
];

/** 按字段检出占位数据；每类最多留 3 个样本供界面提示。 */
function detectPlaceholders(field: ImproveFieldKey, text: string): DraftPlaceholder[] {
  const found: DraftPlaceholder[] = [];
  for (const { re, label } of PLACEHOLDER_PATTERNS) {
    const samples = [...new Set([...text.matchAll(re)].map((match) => match[0].trim()))].slice(0, 3);
    if (samples.length) found.push({ field, label, samples });
  }
  return found;
}

/** 检查草稿三个可写字段里的占位数据；可执行性检查与执行证据改稿共用同一套特征。 */
export function detectDraftPlaceholders(input: { precondition: string; steps: string[]; expected: string }): DraftPlaceholder[] {
  return [
    ...detectPlaceholders('precondition', input.precondition),
    ...detectPlaceholders('steps', input.steps.join('\n')),
    ...detectPlaceholders('expected', input.expected),
  ];
}

/** 判定标准的三种形态（分数档 / 布尔二选一 / 键值枚举）统一压成一行可读文本。 */
function formatCriteria(criteria: NonNullable<ReturnType<typeof caseExecutabilityQuestions>[string]['criteria']>): string {
  if (Array.isArray(criteria)) return criteria.map((text, index) => `${index}分=${text}`).join('；');
  if ('true' in criteria) return `通过=${criteria.true}；不通过=${criteria.false}`;
  return Object.entries(criteria).map(([key, text]) => `${key}=${text}`).join('；');
}

/**
 * 模型输出 → 可用草稿：规范化 → 按结论范围裁剪 → 校验是否还有内容。
 * 顺序固定在这一处，调用方不再自行组合（此前把顺序契约暴露给路由，先判空后裁剪就会漏判越界）。
 */
export function draftFromModel(output: Record<string, unknown> | null | undefined, findings: ImproveFindingInput[]): ImproveDraftResult | null {
  const normalized: ImproveDraft = {
    precondition: toText(output?.precondition),
    steps: toList(output?.steps, MAX_STEPS),
    expected: toText(output?.expected),
    notes: toList(output?.notes, MAX_NOTES),
  };
  const allowed = writableFieldsFor(findings);
  const dropped = (['precondition', 'steps', 'expected'] as ImproveFieldKey[])
    .filter((key) => !allowed.has(key) && (key === 'steps' ? normalized.steps.length > 0 : normalized[key] !== ''));
  const draft: ImproveDraft = {
    precondition: allowed.has('precondition') ? normalized.precondition : '',
    steps: allowed.has('steps') ? normalized.steps : [],
    expected: allowed.has('expected') ? normalized.expected : '',
    notes: normalized.notes,
  };
  if (!draft.precondition && !draft.steps.length && !draft.expected) return null;
  const placeholders = detectDraftPlaceholders(draft);
  return { draft, dropped, placeholders };
}

/** 组装改进稿提示词：只声明本次可改字段，并按选中的结论给出对应写法要求。 */
export function buildImprovePrompt(input: { current: { title: string; precondition: string; steps: string; expected: string }; findings: ImproveFindingInput[] }): string {
  const allowedSet = writableFieldsFor(input.findings);
  const allowed = (['precondition', 'steps', 'expected'] as ImproveFieldKey[]).filter((key) => allowedSet.has(key));
  const writable = allowed.map((key) => FIELD_LABEL[key]).join('、');
  const untouched = (['precondition', 'steps', 'expected'] as ImproveFieldKey[])
    .filter((key) => !allowedSet.has(key))
    .map((key) => FIELD_LABEL[key]);
  const codes = new Set(input.findings.map((finding) => finding.code));
  const lines = [
    '请针对下面的检查结论改进这条测试用例，只返回 JSON：{"precondition":"改进后的前置条件","steps":["步骤1","步骤2"],"expected":"改进后的预期结果","notes":["改动说明"]}',
    `本次只允许改写：${writable}；${untouched.length ? `${untouched.join('、')}必须返回空字符串或空数组；` : ''}notes 仍需如实填写改动说明（1-3 条）。`,
    '硬性要求：全文中文；不得编造业务规则与接口；保留原有可执行步骤，只补充或修正结论指出的部分，不要用新场景顶掉主流程；步骤每条只含一个可操作动作；预期结果必须可观察、可判定。',
    '测试数据规则：可以写具体的通用示例值（如 13800138000、admin、2026-12-31）或用例与项目中已出现的信息；严禁使用「账号A」「等级A/B」「某某」「xxx」这类抽象代号——没有把握的真实数据，改用可执行的描述（如「使用后台已配置的一星会员账号」），并把需要执行者确认的点写进 notes。',
  ];
  // 评分口径同源注入：改进稿直接对齐检查的判定标准，消除「盲改 → 复检更差」的口径分裂
  const questions = caseExecutabilityQuestions();
  for (const finding of input.findings) {
    const question = questions[finding.code];
    const criteria = question?.criteria;
    if (!question || !criteria) continue;
    const criteriaText = formatCriteria(criteria);
    lines.push(`结论「${FINDING_FIELD_LABEL[finding.code] ?? finding.code}」的判定标准（改进必须对齐这个口径）：${question.instructions}。${criteriaText}`);
  }
  if (codes.has('precondition_adequate')) {
    lines.push('前置条件只保留执行者可直接开始执行所必需的条件（最小必要集）：不得为了让描述看起来完整而扩充或新增要求；「确认 / 核对 / 记录基准值」这类动作属于测试步骤，不要写进前置条件。');
  }
  if (codes.has('boundary_covered')) {
    lines.push('「边界覆盖」没有独立字段，请在保留原主流程步骤的前提下补充边界/异常步骤，或把边界判定写进预期结果。');
  }
  lines.push(`当前用例：${JSON.stringify(input.current)}`);
  lines.push(`检查结论：${JSON.stringify(input.findings.map((finding) => ({ code: finding.code, field: FINDING_FIELD_LABEL[finding.code], level: finding.level, message: finding.message, confidence: finding.confidence ?? null })))}`);
  return lines.join('\n');
}
