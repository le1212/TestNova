/** 响应体渲染：JSON 轻量着色、按行编号与格式化。 */
import { useMemo } from 'react';

export function prettyBody(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

type JsonToken = { text: string; cls?: string };

/** 轻量 JSON 着色：字符串区分键/值，数字、布尔与标点分色；非 JSON 返回 null 走纯文本。 */
function tokenizeJson(src: string): JsonToken[] | null {
  try { JSON.parse(src); } catch { return null; }
  const tokens: JsonToken[] = [];
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(?:true|false|null)\b|([{}[\],])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m.index > last) tokens.push({ text: src.slice(last, m.index), cls: 'j-punc' });
    if (m[1]) tokens.push({ text: m[1], cls: m[2] ? 'j-key' : 'j-str' });
    if (m[2]) tokens.push({ text: m[2], cls: 'j-punc' });
    if (m[3]) tokens.push({ text: m[3], cls: 'j-num' });
    if (!m[1] && !m[2] && !m[3] && !m[4]) tokens.push({ text: m[0], cls: 'j-bool' });
    if (m[4]) tokens.push({ text: m[4], cls: 'j-punc' });
    last = re.lastIndex;
  }
  if (last < src.length) tokens.push({ text: src.slice(last), cls: 'j-punc' });
  return tokens;
}

/** 按行拆分着色结果，供响应区渲染行号（美化后的 JSON 不存在跨行字符串）。 */
function tokenizeJsonLines(src: string): JsonToken[][] | null {
  const tokens = tokenizeJson(src);
  if (!tokens) return null;
  const lines: JsonToken[][] = [[]];
  for (const token of tokens) {
    token.text.split('\n').forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ text: part, cls: token.cls });
    });
  }
  return lines;
}

/** 带行号的响应内容：JSON 走语法着色，其余按纯文本逐行编号。 */
export function CodeLines({ text, highlight }: { text: string; highlight: boolean }) {
  const lines = useMemo(() => (highlight ? tokenizeJsonLines(text) : null), [text, highlight]);
  if (lines) {
    return (
      <div className="api-code-lines">
        {lines.map((tokens, i) => (
          <div className="api-code-line" key={i}>
            <span className="api-ln">{i + 1}</span>
            <code>{tokens.map((t, j) => (t.cls ? <span key={j} className={t.cls}>{t.text}</span> : t.text))}</code>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="api-code-lines">
      {(highlight ? prettyBody(text) : text).split('\n').map((line, i) => (
        <div className="api-code-line" key={i}>
          <span className="api-ln">{i + 1}</span>
          <code>{line}</code>
        </div>
      ))}
    </div>
  );
}
