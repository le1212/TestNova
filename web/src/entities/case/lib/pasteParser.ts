/** 用例文本粘贴解析：把复制来的结构化用例文本识别为表单字段，供新建/编辑用例页回填。 */
import { stripStepIndex } from './caseText';

export interface PastedCaseFields {
  title?: string;
  external_id?: string;
  priority?: string;
  type?: string;
  tags?: string[];
  modulePath?: string;
  precondition?: string;
  testData?: string;
  steps?: string;
  expected?: string;
  remark?: string;
  author?: string;
  endpoints?: string[];
}

export interface ParsedCaseText {
  fields: PastedCaseFields;
  /** 命中的字段标签名，用于提示与结构判断。 */
  matched: string[];
  /** 是否出现「### 用例 …」或「### 编号 标题」形式的标题行。 */
  heading: boolean;
}

const TYPE_RULES: Array<{ type: string; keywords: string[] }> = [
  { type: '接口', keywords: ['接口', 'api'] },
  { type: '性能', keywords: ['性能', '压测', '负载'] },
  { type: '兼容', keywords: ['兼容'] },
  { type: '安全', keywords: ['安全', '渗透'] },
  { type: '功能', keywords: ['功能', 'ui', '界面'] },
];

const LABEL_FIELDS: Array<{ label: string; aliases: string[]; field: keyof PastedCaseFields; block?: boolean }> = [
  { label: '所属模块', aliases: ['模块路径', '模块'], field: 'modulePath' },
  { label: '用例编号', aliases: ['编号'], field: 'external_id' },
  { label: '用例标题', aliases: ['标题'], field: 'title' },
  { label: '优先级', aliases: ['级别'], field: 'priority' },
  { label: '用例类型', aliases: ['测试类型', '类型'], field: 'type' },
  { label: '标签', aliases: [], field: 'tags' },
  { label: '前置条件', aliases: ['前置'], field: 'precondition', block: true },
  { label: '测试数据', aliases: ['数据准备'], field: 'testData', block: true },
  { label: '操作步骤', aliases: ['测试步骤', '步骤'], field: 'steps', block: true },
  { label: '预期结果', aliases: ['预期'], field: 'expected', block: true },
  { label: '备注', aliases: ['说明'], field: 'remark', block: true },
  { label: '负责人', aliases: ['作者', '执行人'], field: 'author' },
  { label: '涉及端', aliases: ['适用端'], field: 'endpoints' },
];

/** 长别名在前，避免「模块」抢走「所属模块」的匹配。 */
const LABEL_RE = new RegExp(
  `^\\s*(?:#{1,6}\\s*)?(?:\\*\\*\\s*)?(${LABEL_FIELDS.flatMap((item) => [item.label, ...item.aliases]).sort((a, b) => b.length - a.length).join('|')})(?:\\s*\\*\\*)?\\s*([:：])\\s*(.*)$`,
);
/** 块字段允许整行只有标签（冒号可省略），如「前置条件」单独成行。 */
const LABEL_LINE_RE = new RegExp(
  `^\\s*(?:#{1,6}\\s*)?(?:\\*\\*\\s*)?(${LABEL_FIELDS.flatMap((item) => [item.label, ...item.aliases]).sort((a, b) => b.length - a.length).join('|')})(?:\\s*\\*\\*)?\\s*[:：]?\\s*$`,
);
const HEADING_RE = /^\s*#{1,6}\s*用例(?:编号)?\s*[:：]?\s*(.*)$/;
const CASE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]*\d$/;
/** 任意 Markdown 标题行；须在字段标签判断之后匹配，避免抢走「### 标题：x」「### 前置条件」这类行。 */
const BARE_HEADING_RE = /^\s*#{1,6}\s*(\S.*)$/;

function fieldOfLabel(label: string) {
  return LABEL_FIELDS.find((item) => item.label === label || item.aliases.includes(label));
}

/** 按关键词包含匹配用例类型，声明顺序即优先级。 */
function matchType(text: string) {
  const lower = text.toLowerCase();
  const hit = TYPE_RULES.find((rule) => rule.keywords.some((keyword) => lower.includes(keyword)));
  return hit?.type;
}

function assign(fields: PastedCaseFields, field: keyof PastedCaseFields, rawValue: string) {
  const value = rawValue.trim();
  if (!value) return;
  if (field === 'priority') {
    // 直接提取 P0-P3 标记，兼容 "P1（高）"、"p1" 等带说明或小写写法。
    const hit = value.toUpperCase().match(/P[0-3]/);
    if (hit) fields.priority = hit[0];
    return;
  }
  if (field === 'type') {
    // 值常带修饰（"接口测试"、"API 自动化"、"UI"），按关键词包含识别。
    const hit = matchType(value);
    if (hit) fields.type = hit;
    return;
  }
  if (field === 'tags') {
    fields.tags = value.split(/[、,，;；]/).map((item) => item.trim().replace(/^[#*]+/, '')).filter(Boolean);
    return;
  }
  if (field === 'endpoints') {
    fields.endpoints = value.split(/[、,，/|;；]/).map((item) => item.trim()).filter(Boolean);
    return;
  }
  if (field === 'external_id' && fields.external_id) return;
  (fields as any)[field] = value;
}

/** 解析粘贴的用例文本；识别不到字段时 matched 为空数组。 */
export function parseCaseText(text: string): ParsedCaseText {
  const fields: PastedCaseFields = {};
  const matched: string[] = [];
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  let heading = false;
  let bareTitle: string | null = null;
  let block: { field: keyof PastedCaseFields; label: string; lines: string[] } | null = null;

  const flushBlock = () => {
    if (!block) return;
    const value = block.lines.map((line) => line.trim()).filter(Boolean).join('\n');
    if (value) {
      if (block.field === 'steps') {
        (fields as any).steps = value.split('\n').map((line) => stripStepIndex(line)).filter(Boolean).join('\n');
      } else {
        (fields as any)[block.field] = value;
      }
      matched.push(block.label);
    }
    block = null;
  };

  const applyHeadingRest = (rest: string) => {
    if (!rest) return;
    const idHit = rest.match(/^(\S+)\s+(.+)$/);
    if (idHit && CASE_ID_RE.test(idHit[1])) {
      fields.external_id = idHit[1];
      fields.title = idHit[2].trim();
    } else {
      fields.title = rest;
    }
    matched.push('用例标题');
  };

  for (const line of lines) {
    const headingHit = line.match(HEADING_RE);
    if (headingHit) {
      flushBlock();
      heading = true;
      applyHeadingRest(headingHit[1].trim());
      continue;
    }
    const inlineHit = line.match(LABEL_RE);
    const inlineDef = inlineHit ? fieldOfLabel(inlineHit[1]) : null;
    const inlineValue = inlineHit ? inlineHit[3].trim() : '';
    if (inlineDef && inlineValue) {
      flushBlock();
      assign(fields, inlineDef.field, inlineValue);
      matched.push(inlineDef.label);
      continue;
    }
    // 带冒号但值为空（「前置条件：」）或整行只有标签的，都按块开始处理。
    const lineOnlyHit = line.match(LABEL_LINE_RE);
    if (lineOnlyHit) {
      const def = fieldOfLabel(lineOnlyHit[1]);
      if (def?.block) {
        flushBlock();
        block = { field: def.field, label: def.label, lines: [] };
        continue;
      }
    }
    const bareHit = line.match(BARE_HEADING_RE);
    if (bareHit && !block) {
      const rest = bareHit[1].trim();
      const idHit = rest.match(/^(\S+)\s+(.+)$/);
      if (idHit && CASE_ID_RE.test(idHit[1])) {
        // 编号打头的标题行（无「用例」前缀）：编号格式区分度高，直接识别。
        flushBlock();
        heading = true;
        applyHeadingRest(rest);
        continue;
      }
      // 裸标题只记候选且取首个：正文命中 ≥2 个字段佐证后才采信，防止普通文档标题误回填。
      if (!bareTitle && !fields.title && matched.length === 0) bareTitle = rest;
      continue;
    }
    if (block) block.lines.push(line);
  }
  flushBlock();
  if (!fields.title && bareTitle && matched.length >= 2) {
    fields.title = bareTitle;
    matched.push('用例标题');
  }
  // 无显式类型标签时的兜底：只看标题与模块路径这两个强信号（步骤/预期常提到「接口」易误报），
  // 不记入 matched，避免影响拦截门槛与裸标题佐证计数。
  if (!fields.type) {
    const hit = matchType([fields.title, fields.modulePath].filter(Boolean).join(' '));
    if (hit) fields.type = hit;
  }
  return { fields, matched: [...new Set(matched)], heading };
}

/** 是否为值得拦截回填的结构化用例文本（标题行或至少命中 2 个字段）。 */
export function looksLikeStructuredCase(text: string): boolean {
  const parsed = parseCaseText(text);
  return parsed.heading || parsed.matched.length >= 2;
}

export interface EndpointOptionLike {
  id: number;
  name: string;
}

/** 端名归一化：去空白、转小写；拆出括号备注（如「用户端 (App)」→ app）与括号前缀作为额外别名。 */
function endpointAliases(name: string): string[] {
  const base = name.replace(/\s+/g, '').toLowerCase();
  const aliases = new Set<string>([base]);
  const inner = base.match(/[(（]([^)）]+)[)）]/)?.[1];
  if (inner) aliases.add(inner);
  const paren = base.match(/^[^(（]+/)?.[0];
  if (paren && paren !== base) aliases.add(paren);
  return [...aliases];
}

/** 去掉「端」字尾的核心词，用于「运营端 → 运营管理端」这类省略写法的包含比较。 */
function endpointCore(value: string): string {
  return value.replace(/端$/, '');
}

/** 把解析出的端名模糊匹配到项目端选项（归一化精确 > 互相包含），返回去重后的 id 列表。 */
export function matchEndpointIds(names: string[], options: EndpointOptionLike[]): number[] {
  const ids: number[] = [];
  for (const raw of names) {
    const token = raw.replace(/\s+/g, '').toLowerCase();
    if (!token) continue;
    const hit = options.find((option) => endpointAliases(option.name).some((alias) => {
      if (alias === token) return true;
      if (alias.length < 2 || token.length < 2) return false;
      if (alias.includes(token) || token.includes(alias)) return true;
      const aliasCore = endpointCore(alias);
      const tokenCore = endpointCore(token);
      return aliasCore.length >= 2 && tokenCore.length >= 2 && (aliasCore.includes(tokenCore) || tokenCore.includes(aliasCore));
    }));
    if (hit && !ids.includes(hit.id)) ids.push(hit.id);
  }
  return ids;
}

/** 纯 ASCII 别名按词边界匹配，避免 "app" 误命中 "apple" 这类英文单词片段。 */
function containsAsciiAlias(text: string, alias: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(text);
}

/** 端名反向推断：文本（标题+模块等强信号）里出现了哪个端选项的名称/括号别名，就命中哪个端。
 *  只做「选项名 → 文本」的包含判断，不做去「端」尾的核心词比较——「用户」出现在「用户登录」里不应推断出用户端。 */
export function inferEndpointIds(text: string, options: EndpointOptionLike[]): number[] {
  const tight = text.replace(/\s+/g, '').toLowerCase();
  const spaced = text.replace(/\s+/g, ' ').toLowerCase();
  if (!tight) return [];
  const ids: number[] = [];
  for (const option of options) {
    const hit = endpointAliases(option.name).some((alias) => {
      if (alias.length < 2) return false;
      return /^[\x20-\x7e]+$/.test(alias) ? containsAsciiAlias(spaced, alias) : tight.includes(alias);
    });
    if (hit) ids.push(option.id);
  }
  return ids;
}

/** 从 AI 回复里提取用例字段 JSON（支持 ```json 围栏或裸对象）。 */
export function extractCaseJson(reply: string): PastedCaseFields | null {
  if (!reply) return null;
  const fenced = reply.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1], reply.match(/\{[\s\S]*\}/)?.[0]];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const raw = JSON.parse(candidate.trim());
      const fields: PastedCaseFields = {};
      const pick = (key: string) => (typeof raw[key] === 'string' ? raw[key].trim() : '');
      if (pick('title')) fields.title = pick('title');
      if (pick('external_id')) fields.external_id = pick('external_id');
      if (pick('priority')) assign(fields, 'priority', pick('priority'));
      if (pick('type')) assign(fields, 'type', pick('type'));
      if (Array.isArray(raw.tags)) assign(fields, 'tags', (raw.tags as unknown[]).map(String).join('、'));
      if (Array.isArray(raw.endpoints)) assign(fields, 'endpoints', (raw.endpoints as unknown[]).map(String).join('、'));
      const modulePath = pick('module_path') || pick('modulePath');
      if (modulePath) fields.modulePath = modulePath;
      if (pick('precondition')) fields.precondition = pick('precondition');
      const testData = pick('test_data') || pick('testData');
      if (testData) fields.testData = testData;
      const steps = Array.isArray(raw.steps) ? (raw.steps as unknown[]).map(String) : [];
      if (steps.length) fields.steps = steps.map((item) => stripStepIndex(item)).filter(Boolean).join('\n');
      if (pick('expected')) fields.expected = pick('expected');
      if (pick('remark')) fields.remark = pick('remark');
      if (pick('author')) fields.author = pick('author');
      if (Object.keys(fields).length) return fields;
    } catch {}
  }
  return null;
}
