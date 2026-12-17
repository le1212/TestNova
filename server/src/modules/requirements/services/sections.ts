/**
 * 需求原文章节解析（服务端权威实现）。
 *
 * 与阅读器（web/src/features/requirements/sections.ts）同口径：只有 Markdown 标题行
 * （`#` ~ `######` + 空格）算章节，章节正文到下一个标题行为止（不区分层级）。
 * 服务端需要这份解析来做三件阅读器不需要的事：
 * - 原型草稿追加/更新时的章节定位（s-N 绝对序号）；
 * - 内容替换时的行区间（只替换本节正文，保留下级小节与其余原文逐字节不变）；
 * - 章节标题归一化后的去重比对（标题序号、标点、空白不参与比较）。
 */

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

/** 标题序号：与阅读器 RequirementReader 的 LEADING_ORDINAL_RE 保持一致（两侧都去序号后才可对齐）。
 *  序号必须带分隔符或量词，避免「7 天无理由退货」被截断；量词按整词匹配。 */
const LEADING_ORDINAL_RE = /^(?:第\s*[一二三四五六七八九十百\d]+\s*(?:部分|阶段|章节|步|篇|章|节|部)[、.．:：]?|[（(]\s*(?:[一二三四五六七八九十]{1,3}|\d+)\s*[）)]|[一二三四五六七八九十]{1,3}\s*[、.．)）]\s*|\d+(?:\.\d+)+\s*|\d+\s*[、.．)）]\s*)/;

export interface ParsedRequirementSection {
  /** 阅读器口径的章节 id：按标题出现顺序 s-1、s-2…… */
  id: string;
  level: number;
  title: string;
  /** 本节直接正文（不含下级小节）：标题行之后到下一个标题行之前 */
  body: string;
  /** 标题行在原始行数组中的下标 */
  headingLine: number;
  /** 正文起始行（标题行 + 1） */
  bodyStartLine: number;
  /** 正文结束行（不含）：下一个标题行或全文行数 */
  bodyEndLine: number;
}

/**
 * 章节标题清洗：去掉首尾井号并限长。阅读器把 `## 标题 ##` 解析为「标题」，
 * 草稿标题若自带井号（模型或用户输入）也按同一口径清洗，保证写回后能被准确定位。
 */
export function sanitizeSectionTitle(title: string): string {
  return String(title || '')
    .trim()
    .replace(/^#+\s*/, '')
    .replace(/\s*#+$/, '')
    .slice(0, 100);
}

/**
 * 章节标题归一化：去掉首尾井号、序号、空白与常见标点后转小写。
 * 「第 5 章 商品详情页」「5. 商品详情页」「商品详情页」归一到同一个键，
 * 用于章节去重与需求点对齐；键为空（纯标点标题）时返回空串，调用方不得据此匹配。
 */
export function normalizeSectionTitle(title: string): string {
  return String(title || '')
    .replace(/^#+\s*/, '')
    .replace(/\s*#+$/, '')
    .replace(LEADING_ORDINAL_RE, '')
    .replace(/[\s，,。；;：:（）()【】\[\]\-—·、""'']/g, '')
    .toLowerCase();
}

/** 按阅读器口径把原文切成章节；行尾 \r 不参与标题判定，正文保留原始内容（去行尾 \r）。 */
export function parseRequirementSections(rawContent: string): { lead: string; sections: ParsedRequirementSection[] } {
  const lines = String(rawContent ?? '').split('\n').map((line) => line.replace(/\r$/, ''));
  const headings: Array<{ line: number; level: number; title: string; id: string }> = [];
  for (let index = 0; index < lines.length; index += 1) {
    const matched = HEADING_RE.exec(lines[index]);
    if (!matched) continue;
    headings.push({ line: index, level: matched[1].length, title: matched[2].trim(), id: `s-${headings.length + 1}` });
  }
  const sections = headings.map((heading, index) => {
    const bodyEndLine = index + 1 < headings.length ? headings[index + 1].line : lines.length;
    return {
      id: heading.id,
      level: heading.level,
      title: heading.title,
      body: lines.slice(heading.line + 1, bodyEndLine).join('\n').trim(),
      headingLine: heading.line,
      bodyStartLine: heading.line + 1,
      bodyEndLine,
    };
  });
  const lead = headings.length ? lines.slice(0, headings[0].line).join('\n').trim() : lines.join('\n').trim();
  return { lead, sections };
}

export interface SectionLocator {
  title: string;
  /** 省略时按二级标题定位（原型草稿的组装口径） */
  level?: number;
}

/**
 * 章节内容清洗：剥掉模型可能违规律输出的标题行（保文字丢井号），维持「一节一标题」不变量。
 * 只剥「# + 空格」形态（与阅读器 HEADING_RE 同口径）：`###无空格` 既不是阅读器章节、
 * outline 也会按保留前缀跳过，留着无害；剥成纯文本反而可能被 outline 判成独立短标题再插回标题。
 */
export function sanitizeSectionContent(content: string): string {
  return String(content ?? '')
    .split('\n')
    .map((line) => line.replace(/^\s*#{1,6}\s+/, ''))
    .join('\n')
    .trim();
}

/**
 * 在（已整理的）原文里按顺序定位各章节的 s-N。
 * - 按「标题行全文匹配」顺序消费光标，不假设第 k 章 = 第 k 个标题：整理规则可能在正文里
 *   插入额外标题，硬编码序号会让绑定漂移；
 * - level 指定时要求标题层级一致（更新章节保留原层级）；
 * - 找不到返回 null，由调用方跳过该章绑定并向用户明示。
 */
export function locateSectionIds(rawText: string, entries: Array<string | SectionLocator>): Array<string | null> {
  const lines = String(rawText ?? '').split('\n');
  const result: Array<string | null> = [];
  let lineIndex = 0;
  let headingCount = 0;
  for (const entry of entries) {
    const title = (typeof entry === 'string' ? entry : entry.title).trim();
    const level = typeof entry === 'string' ? 2 : entry.level ?? 2;
    let found: string | null = null;
    while (lineIndex < lines.length) {
      const matched = HEADING_RE.exec(lines[lineIndex]);
      lineIndex += 1;
      if (!matched) continue;
      headingCount += 1;
      // 按解析后的标题与层级比较：兼容 `## 标题 ##` 这类带收尾井号的原文写法
      if (matched[1].length === level && matched[2].trim() === title) {
        found = `s-${headingCount}`;
        break;
      }
    }
    result.push(found);
  }
  return result;
}
