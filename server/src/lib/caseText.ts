/** 用例文本规范化工具：把 AI 生成的前置条件、预期结果统一收敛为「多条目 → 编号分行」。 */

/** 括号配对：括号内的分号/换行属于同一观察点，不参与切分。 */
const BRACKET_PAIRS: Record<string, string> = {
  '（': '）',
  '(': ')',
  '【': '】',
  '[': ']',
  '{': '}',
  '「': '」',
  '《': '》',
};

/** 行首序号/项目符号：只在行首剥离，且「1.5」这类小数不当作序号。 */
const ITEM_PREFIX_RE = /^\s*(?:\d{1,2}\s*[.、)）](?!\d)|[（(]\s*\d{1,2}\s*[)）]|[①②③④⑤⑥⑦⑧⑨⑩]|[-*•·]\s+)\s*/;

/** 行内序号断点：行首、空白或句读之后紧跟序号；小数（1.5）与版本号（2.0）不切。 */
const INLINE_INDEX_BREAK_RE = /(^|[\s。；;，,！？!?：:])\s*(?=\d{1,2}\s*[.、)）](?!\d)|[（(]\d{1,2}[)）]|[①②③④⑤⑥⑦⑧⑨⑩])/g;

/**
 * 按顶层分号 / 顶层换行切条目：
 * - 括号内的分号与换行原样保留，避免拆散 JSON 响应、正则或代码示例；
 * - Markdown 代码块整体作为一个条目；
 * - 未闭合的括号按「仍处于块内」保守处理，宁可少切也不破坏结构。
 */
function splitListSegments(raw: string): string[] {
  const segments: string[] = [];
  const stack: string[] = [];
  let current = '';
  let inFence = false;
  const appendLine = (line: string) => {
    current += current ? `\n${line}` : line;
  };
  const flush = () => {
    const text = current.trim();
    if (text) segments.push(text);
    current = '';
  };
  for (const line of raw.split('\n')) {
    if (line.trim().startsWith('```')) {
      const closing = inFence;
      inFence = !inFence;
      appendLine(line);
      // 代码块闭合即为一个完整观察点，下一行不能继续拼进块内
      if (closing) flush();
      continue;
    }
    if (inFence) {
      appendLine(line);
      continue;
    }
    for (const char of line) {
      const closer = BRACKET_PAIRS[char];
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
        flush();
        continue;
      }
      current += char;
    }
    if (stack.length) current += '\n';
    else flush();
  }
  flush();
  return segments;
}

/**
 * 前置条件 / 预期结果等多条目文本规范化：
 * - 顶层分号、顶层换行、行内「1. 2.」序号都视为条目边界；
 * - 剥离原有行首序号后统一重排为 `1. `、`2. `……，多条目必须一行一条；
 * - 只有一个条目时保持单行，不加无意义的序号；
 * - 括号与代码块内的分号/换行不切分，JSON 响应与代码示例保持原样。
 */
export function formatNumberedList(value: unknown): string {
  const raw = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return '';
  const items: string[] = [];
  for (const segment of splitListSegments(raw)) {
    // 多行块（JSON/代码）内部可能含「1.」这类文本，不做行内序号切分
    const pieces = segment.includes('\n')
      ? [segment]
      : segment.replace(INLINE_INDEX_BREAK_RE, (_match, prefix: string) => `${prefix}\n`).split('\n');
    for (const piece of pieces) {
      const item = piece.replace(ITEM_PREFIX_RE, '').trim();
      if (item) items.push(item);
    }
  }
  if (items.length <= 1) return items[0] || '';
  return items.map((item, index) => `${index + 1}. ${item}`).join('\n');
}
