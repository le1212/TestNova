/**
 * 需求原文的章节结构归一化（写入前自动整理）。
 *
 * 背景：原文的章节是「查看原文」目录、章节定位、覆盖联动、批注锚点与 AI 分片的共同依据，
 * 而只有 Markdown 标题（# ~ ######）才算章节。用户从 Word / 知识库 / 聊天记录粘贴的原文
 * 通常只带「一、」「1.1」这类编号，或只有独立成行的短标题，没有 # 号——落库后整篇 0 章节，
 * 目录、定位、批注全部失效。这里在原文写入前按确定性规则把这类标题升级为 Markdown 标题，
 * 用户不需要手工补 # 号。
 *
 * 三条硬约束：
 * 1. 只插入标题标记（`## ` 前缀），不改写、不删除、不重排原文的任何一个字——正文与字符位置
 *    保持不变，因此批注锚点、RAG 索引与「阅读原文」展示的都仍是用户原文。标题行保留原有编号
 *    （「一、登录」仍显示为「一、登录」），阅读器侧按序号归一化后再与需求点比对。
 * 2. 幂等：已含 Markdown 标题的行不再参与判定，整理过的原文重复整理结果逐字节相同。
 *    否则每次保存都会被判定为「原文变更」而触发重新索引与批注漂移。上限截断也按该约束设计
 *    （见 MAX_SECTION_HEADINGS）。
 * 3. 确定性与零成本：纯规则匹配，不依赖 AI（需求点的 AI 结构化在第 1 层 structure.ts，不负责章节）。
 */
export type OutlineRule = 'cn-chapter' | 'cn-item' | 'numbered' | 'numbered-item' | 'standalone';

export interface OutlineHeading {
  /** 章节层级（1-6），与 Markdown 的 # 数量一致 */
  level: number;
  /** 章节标题：原文行去掉首尾空白，自动整理出的标题保留原有编号 */
  title: string;
  /** 是否由本次整理新增（false = 原文自带的 Markdown 标题） */
  created: boolean;
}

export interface RequirementOutline {
  /** 归一化后的原文；未识别到结构时与输入逐字节一致 */
  text: string;
  /** 最终章节数（原文自带标题 + 本次新增） */
  section_count: number;
  /** 本次新增的标题行数 */
  inserted: number;
  /** 章节清单，供保存前核对 */
  headings: OutlineHeading[];
  /** 章节清单达到上报上限，仅清单被截断，整理结果不受影响 */
  headings_truncated: boolean;
  /** 命中的识别规则（按首次命中顺序去重） */
  rules: OutlineRule[];
  /** 命中章节上限，其后内容未整理 */
  truncated: boolean;
}

/** 标题层级上限 */
const MAX_LEVEL = 6;
/** 带编号的标题行字符上限：超过这个长度更可能是正文句子 */
const MAX_TITLE_CHARS = 40;
/** 无编号的独立标题行上限：没有编号佐证时必须更短，避免把正文短句切成章节 */
const MAX_STANDALONE_TITLE_CHARS = 24;
/**
 * 整理后文档的章节上限（原文自带标题 + 本次新增）：兜住「逐行都像标题」的异常文本。
 * 必须按章节总数而非新增数计数——重复整理时上一次的插入已成为「自带标题」，
 * 只有总数口径才能让第二次整理零新增、结果逐字节不变（约束 2）。
 */
const MAX_SECTION_HEADINGS = 400;
/** 章节清单上报条数上限：保存前核对用，避免接口回包随原文无限增长 */
const REPORT_HEADING_LIMIT = 100;
/** 全文同种编号达到该数量即认定该编号是结构而非正文里的数字 */
const RULE_TOTAL_FALLBACK = 3;
/** 独立短标题行没有编号佐证层级，统一按顶层章节处理，避免同一段标题互相嵌套成 2/3/4 级 */
const STANDALONE_LEVEL = 2;

const HEADING_RE = /^(#{1,6})\s+\S/;
const FENCE_RE = /^\s*(?:```|~~~)/;
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_ROW_RE = /^\s*\|/;
const BULLET_RE = /^\s*[-*+]\s+/;
/** 以 # / > 开头的行按作者原意保留：误写的标题与引用块不参与判定 */
const RESERVED_PREFIX_RE = /^\s*[#>]/;
/** 中文序号章节：一、登录 / 二．订单 / 第 3 章登录 / 第 2 步账号验证 */
const CN_CHAPTER_RE = /^(?:[一二三四五六七八九十]{1,3}\s*[、.．]|第\s*[一二三四五六七八九十百\d]+\s*[章节篇部分][、.．:：]?)\s*\S/;
/** 括号序号：（一）登录 / (1) 手机号 */
const CN_ITEM_RE = /^[（(]\s*(?:[一二三四五六七八九十]{1,3}|\d{1,2})\s*[）)]\s*\S/;
/** 多级编号：1.1 登录 / 1.1.1 验证码（首段限两位，排除 2024.10 这类日期与版本号） */
const MULTI_NUM_RE = /^(\d{1,2}(?:\.\d{1,3})+)\s*[、.．:：]?\s*\S/;
/** 单级编号：1. 登录 / 1、订单 / 1) 支付 */
const SINGLE_NUM_RE = /^\d{1,3}\s*[、.．)）]\s*\S/;

type LineDraft =
  | { kind: 'existing'; level: number }
  | { kind: 'candidate'; rule: OutlineRule; level: number; family: string; member: FamilyMember | null; hasBody: boolean; accepted: boolean }
  | { kind: 'plain' };

/** 编号家族成员：单级编号是否成立由家族成员的正文比例共同决定 */
interface FamilyMember {
  rule: OutlineRule;
  hasBody: boolean;
}

/**
 * 标题像不像标题：句读是正文句子的标志。
 * 逗号也不放行——真标题极少带逗号，而「1. 打开登录页，输入手机号」这类正文碎片很多。
 */
function isTitleLike(probe: string, maxLength: number): boolean {
  if (!probe || probe.length > maxLength) return false;
  if (probe.includes('|')) return false;
  if (/[。；！？!?]/.test(probe)) return false;
  if (/[，,]/.test(probe)) return false;
  if (/[，,、:：]$/.test(probe)) return false;
  return true;
}

/** 识别行内编号；level 为 0 表示层级取决于上下文（由整理时的前一个标题决定） */
function detectRule(probe: string): { rule: OutlineRule; level: number; family: string } | null {
  if (CN_CHAPTER_RE.test(probe)) return { rule: 'cn-chapter', level: 2, family: '' };
  const multi = probe.match(MULTI_NUM_RE);
  if (multi) return { rule: 'numbered', level: Math.min(2 + (multi[1].match(/\./g)?.length ?? 0), MAX_LEVEL), family: `numbered:${multi[1].split('.')[0]}` };
  if (CN_ITEM_RE.test(probe)) return { rule: 'cn-item', level: 3, family: '' };
  if (SINGLE_NUM_RE.test(probe)) return { rule: 'numbered-item', level: 0, family: '' };
  return null;
}

/** 标题下方到下一个标题行之前是否有正文：有正文才说明这是「标题 + 内容」，而不是清单里的一行 */
function hasBodyLine(lines: string[], drafts: LineDraft[], index: number): boolean {
  for (let i = index + 1; i < drafts.length; i++) {
    if (drafts[i].kind !== 'plain') return false;
    if (lines[i].trim()) return true;
  }
  return false;
}

/**
 * 编号候选成组判定：编号会被正文里的数字误伤（3.5 秒、1. 打开登录页），
 * 所以编号候选必须成组出现才认定是章节——同族 ≥ 2 个，或全文该编号达到 RULE_TOTAL_FALLBACK
 * （允许「某章节只有一个子项」）。单级编号还要求过半成员带正文，
 * 把「1. 打开登录页 / 2. 输入手机号 / 3. 点击登录」这类步骤清单排除在外。
 */
function acceptByFamily(families: Map<string, FamilyMember[]>, totals: Map<OutlineRule, number>): Set<string> {
  const accepted = new Set<string>();
  for (const [family, members] of families) {
    const rule = members[0].rule;
    if (members.length < 2 && (totals.get(rule) ?? 0) < RULE_TOTAL_FALLBACK) continue;
    const withBody = members.filter((member) => member.hasBody).length;
    if (rule === 'numbered-item' && withBody < Math.ceil(members.length / 2)) continue;
    accepted.add(family);
  }
  return accepted;
}

export function applyRequirementOutline(rawContent: string): RequirementOutline {
  const source = String(rawContent ?? '');
  if (!source.trim()) {
    return { text: source, section_count: 0, inserted: 0, headings: [], headings_truncated: false, rules: [], truncated: false };
  }

  const lines = source.split('\n');
  const drafts: LineDraft[] = [];
  const families = new Map<string, FamilyMember[]>();
  const totals = new Map<OutlineRule, number>();
  let inFence = false;
  /** 最近一个结构行（既有标题或章节级候选）的行号：单级编号按它分组，避免跨章节互相拉平 */
  let anchorIndex = -1;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const probe = line.replace(/\r$/, '').trim();
    if (FENCE_RE.test(probe)) {
      inFence = !inFence;
      drafts.push({ kind: 'plain' });
      continue;
    }
    if (inFence) {
      drafts.push({ kind: 'plain' });
      continue;
    }
    const heading = probe.match(HEADING_RE);
    if (heading) {
      drafts.push({ kind: 'existing', level: heading[1].length });
      anchorIndex = index;
      continue;
    }
    if (!probe
      || RESERVED_PREFIX_RE.test(line)
      || TABLE_ROW_RE.test(probe)
      || BULLET_RE.test(line)
      || HR_RE.test(probe)) {
      drafts.push({ kind: 'plain' });
      continue;
    }
    const detected = detectRule(probe);
    // 独立短标题行：由空行框住、不含冒号（「注意：xxx」更像正文提示），长度在上限内
    const standalone = !detected
      && (index === 0 || !lines[index - 1].trim())
      && probe.length >= 2
      && !probe.includes('：')
      && !probe.includes(':');
    const rule = detected?.rule ?? 'standalone';
    if (!standalone && !detected) {
      drafts.push({ kind: 'plain' });
      continue;
    }
    if (!isTitleLike(probe, rule === 'standalone' ? MAX_STANDALONE_TITLE_CHARS : MAX_TITLE_CHARS)) {
      drafts.push({ kind: 'plain' });
      continue;
    }
    // 只有编号类需要成组佐证（见 acceptByFamily）；单级编号按所属结构行分组，避免跨章节互相拉平
    const family = rule === 'numbered'
      ? detected!.family
      : rule === 'numbered-item' ? `numbered-item#${anchorIndex}` : '';
    const member = family ? { rule, hasBody: false } : null;
    if (member) {
      const siblings = families.get(family);
      if (siblings) siblings.push(member);
      else families.set(family, [member]);
      totals.set(rule, (totals.get(rule) ?? 0) + 1);
    }
    drafts.push({ kind: 'candidate', rule, level: detected?.level ?? 0, family, member, hasBody: false, accepted: false });
    // 单级编号不更新锚点：同一编号块内的成员必须落在同一个家族里
    if (rule !== 'numbered-item') anchorIndex = index;
  }

  // 正文归属要看「下一个标题行是谁」，只能在扫描之后统一判定；成组判定又依赖正文判定结果
  for (let index = 0; index < drafts.length; index++) {
    const draft = drafts[index];
    if (draft.kind !== 'candidate') continue;
    draft.hasBody = hasBodyLine(lines, drafts, index);
    if (draft.member) draft.member.hasBody = draft.hasBody;
  }
  const familyAccepted = acceptByFamily(families, totals);
  for (const draft of drafts) {
    if (draft.kind !== 'candidate') continue;
    draft.accepted = draft.rule === 'standalone' ? draft.hasBody : !draft.family || familyAccepted.has(draft.family);
  }

  const output: string[] = [];
  const headings: OutlineHeading[] = [];
  const rules: OutlineRule[] = [];
  const familyLevel = new Map<string, number>();
  let sectionCount = 0;
  let inserted = 0;
  let headingsTruncated = false;
  let truncated = false;
  let lastLevel = 0;

  const record = (level: number, title: string, created: boolean) => {
    sectionCount += 1;
    if (headings.length >= REPORT_HEADING_LIMIT) {
      headingsTruncated = true;
      return;
    }
    headings.push({ level, title, created });
  };

  /**
   * 无固定层级的候选：单级编号跟随所属编号家族（同一块内同级，否则第 2 项会嵌进第 1 项），
   * 独立短标题行按顶层章节处理。
   */
  const contextLevel = (draft: Extract<LineDraft, { kind: 'candidate' }>): number => {
    if (draft.rule === 'standalone') return STANDALONE_LEVEL;
    const cached = familyLevel.get(draft.family);
    if (cached !== undefined) return cached;
    const level = Math.min((lastLevel || 1) + 1, MAX_LEVEL);
    familyLevel.set(draft.family, level);
    return level;
  };

  for (let index = 0; index < drafts.length; index++) {
    const draft = drafts[index];
    const line = lines[index];
    if (draft.kind === 'plain') {
      // 代码块里的「# 注释」不作为可整理候选（不能在代码里插标题），但阅读器、导入解析与 AI 分片
      // 都按「以 # 开头的行」切章节，它仍会显示为一个章节：计数与清单以阅读器看到的为准，
      // 否则保存前预览的章节数与打开阅读器时不一致。普通正文行不会匹配标题正则（扫描时先判标题）。
      const fencedHeading = line.replace(/\r$/, '').trim().match(HEADING_RE);
      if (fencedHeading) record(fencedHeading[1].length, line.replace(/\r$/, '').trim(), false);
      output.push(line);
      continue;
    }
    if (draft.kind === 'existing') {
      lastLevel = draft.level;
      record(draft.level, line.replace(/\r$/, '').trim(), false);
      output.push(line);
      continue;
    }
    if (!draft.accepted) {
      output.push(line);
      continue;
    }
    if (sectionCount >= MAX_SECTION_HEADINGS) {
      truncated = true;
      output.push(line);
      continue;
    }
    const level = draft.level || contextLevel(draft);
    inserted += 1;
    lastLevel = level;
    record(level, line.replace(/\r$/, '').trim(), true);
    if (!rules.includes(draft.rule)) rules.push(draft.rule);
    output.push(`${'#'.repeat(level)} ${line}`);
  }

  return {
    text: output.join('\n'),
    section_count: sectionCount,
    inserted,
    headings,
    headings_truncated: headingsTruncated,
    rules,
    truncated,
  };
}
