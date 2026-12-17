/** 用例文本展示工具：把行内序号列表拆成多行，并去掉步骤文本自带的序号（列表序号由 UI 提供）。 */

const INLINE_MARK_RE = /(?:^|(?<=[\s。；;，,！？!?：:]))[ \t]*(?=\d{1,2}[.、)）](?!\d))|(?:(?<=[\s。；;，,！？!?：:]))(?=[①②③④⑤⑥⑦⑧⑨⑩])/g;
const STEP_INDEX_RE = /^\s*(?:\d{1,2}[.、)）]|[（(]\d{1,2}[)）]|[①②③④⑤⑥⑦⑧⑨⑩]|第\s*\d+\s*步[：:.、]?\s*|\-\s+)/;
/** 禅道导出把「- 子段」挤在同一行（如 "- 前置条件：…- 入口：…"）；与服务端导入的切分口径一致并覆盖
 *  「）。- 入口」这种连字符紧跟句末标点的变体。仅识别「空格+连字符+空格」与「句末标点+连字符+空格」，
 *  避免误拆负号（-5）、英文连字符词（state-of-art）与破折号（——）。 */
const ZEN_TAO_SPACE_SUBSEGMENT_RE = /[ \t]+-[ \t]+(?=[^\s])/g;
const ZEN_TAO_PUNCT_SUBSEGMENT_RE = /(?<=[。；！？])-([ \t]+)(?=[^\s])/g;

/** 把 "1. xxx 2. xxx" 这类行内序号文本拆成独立行；已换行的内容保持原样。
 *  zentaoSubsegments 开启时先按禅道「- 子段」边界拆行（两条正则分别吃掉/保留连字符后的空格）。 */
export function splitNumberedLines(value: unknown, options?: { zentaoSubsegments?: boolean }): string[] {
  const text = String(value ?? '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return [];
  const normalized = options?.zentaoSubsegments
    ? text.replace(ZEN_TAO_SPACE_SUBSEGMENT_RE, '\n- ').replace(ZEN_TAO_PUNCT_SUBSEGMENT_RE, '\n-$1')
    : text;
  return normalized
    .replace(INLINE_MARK_RE, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** 去掉步骤文本开头自带的序号（"1."、"（1）"、"①"、"第 2 步"、"- "），避免与列表序号重复。 */
export function stripStepIndex(step: unknown): string {
  return String(step ?? '').replace(STEP_INDEX_RE, '').trim();
}

/** 逐行渲染；numbered 为 true 时补 1. / 2. 序号（列表序号由展示层统一提供）。 */
function TextLines({ lines, numbered = false }: { lines: string[]; numbered?: boolean }) {
  return <>{lines.map((line, index) => <div key={`${index}-${line.slice(0, 24)}`}>{numbered ? `${index + 1}. ` : ''}{line}</div>)}</>;
}

/** 展示前置条件 / 测试数据 / 预期结果等可能带行内序号的字段。 */
export function NumberedText({ value }: { value: unknown }) {
  const lines = splitNumberedLines(value);
  if (!lines.length) return null;
  return <TextLines lines={lines} />;
}

/** 「步骤N预期：」分组行；与生成端 caseExpectation 的分组口径一致。 */
const EXPECTED_STEP_GROUP_RE = /^\s*步骤\s*(\d+)\s*预期\s*[：:]\s*(.*)$/;
const EXPECTED_ITEM_MARK_RE = /^[-*•]\s+/;

export interface ExpectedStepGroup {
  num: number;
  /** 对应步骤的描述文本（去掉自带序号），步骤不存在时为 null。 */
  desc: string | null;
  items: string[];
}

/** 把按步骤分组的预期结果拆成组列表。非分组格式、或首个分组标题前存在正文行时返回 null，
 *  由展示层回退通用渲染，保证任何存量/手写文本都不丢内容。 */
export function parseExpectedStepGroups(expected: unknown, steps?: readonly unknown[]): ExpectedStepGroup[] | null {
  const text = String(expected ?? '').replace(/\r\n?/g, '\n');
  const groups: ExpectedStepGroup[] = [];
  for (const line of text.split('\n')) {
    const match = line.match(EXPECTED_STEP_GROUP_RE);
    if (match) {
      const num = Number(match[1]);
      const rest = match[2].trim();
      const rawStep = Array.isArray(steps) ? steps[num - 1] : undefined;
      groups.push({ num, desc: rawStep != null ? stripStepIndex(rawStep) || null : null, items: rest ? [rest] : [] });
      continue;
    }
    if (!groups.length) {
      if (line.trim()) return null;
      continue;
    }
    groups[groups.length - 1].items.push(line.trim());
  }
  if (!groups.length || groups.some((group) => !group.items.length)) return null;
  return groups;
}

/** 预期结果展示：按步骤分组时，每组标题带出对应步骤的描述（与上方步骤列表对照阅读），
 *  断言条目渲染为圆点列表；非分组格式回退 CaseListText，行为与历史一致。 */
export function CaseExpectedText({ value, steps }: { value: unknown; steps?: readonly unknown[] }) {
  const groups = parseExpectedStepGroups(value, steps);
  if (!groups) return <CaseListText value={value} />;
  return (
    <div className="case-expected-groups">
      {groups.map((group, groupIndex) => (
        <div className="case-expected-group" key={`${group.num}-${groupIndex}`}>
          <div className="case-expected-head">
            <span className="case-expected-step-tag">步骤{group.num}</span>
            {group.desc && <span className="case-expected-step-desc">{group.desc}</span>}
            <span className="case-expected-head-suffix">预期</span>
          </div>
          <div className="case-expected-body">
            {group.items.map((item, itemIndex) => {
              const mark = item.match(EXPECTED_ITEM_MARK_RE);
              const text = mark ? item.slice(mark[0].length) : item;
              if (!mark) return <div className="case-expected-line" key={`${itemIndex}-${text.slice(0, 24)}`}>{text}</div>;
              return (
                <div className="case-expected-item" key={`${itemIndex}-${text.slice(0, 24)}`}>
                  <span className="case-expected-item-dot" aria-hidden>•</span>
                  <span>{text}</span>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 多条目文本的行首序号/项目符号：与行内序号清单互为补充；「1.5」这类小数不当作序号。 */
const LIST_ITEM_PREFIX_RE = /^\s*(?:\d{1,2}\s*[.、)）](?!\d)|[（(]\s*\d{1,2}\s*[)）]|[①②③④⑤⑥⑦⑧⑨⑩]|[-*•·]\s+)\s*/;

/** 括号配对：括号内的分号属于同一条目，不参与切分。 */
const LIST_BRACKET_PAIRS: Record<string, string> = {
  '（': '）',
  '(': ')',
  '【': '】',
  '[': ']',
  '{': '}',
  '「': '」',
  '《': '》',
};

function splitTopLevelSemicolons(text: string): string[] {
  const stack: string[] = [];
  const parts: string[] = [];
  let current = '';
  for (const char of text) {
    const closer = LIST_BRACKET_PAIRS[char];
    if (closer) {
      stack.push(closer);
      current += char;
      continue;
    }
    if (stack.length && char === stack[stack.length - 1]) {
      stack.pop();
      current += char;
      continue;
    }
    if (!stack.length && (char === '；' || char === ';')) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/** 前置条件 / 预期结果等多条目文本展示：多条统一编号分行（兼容历史数据里用「；」挤在一行的存量内容）。
 *  多行且不是统一编号列表（JSON 响应、代码块、自由排版）时原样保留行结构，避免拆坏内容。 */
export function CaseListText({ value }: { value: unknown }) {
  const lines = splitNumberedLines(value);
  if (!lines.length) return null;
  if (lines.length > 1 && !lines.every((line) => LIST_ITEM_PREFIX_RE.test(line))) {
    return <TextLines lines={lines} />;
  }
  const items: string[] = [];
  for (const line of lines) {
    for (const clause of splitTopLevelSemicolons(line)) {
      const item = clause.replace(LIST_ITEM_PREFIX_RE, '').trim();
      if (item) items.push(item);
    }
  }
  if (items.length <= 1) return <>{items[0] || ''}</>;
  return <TextLines lines={items} numbered />;
}
