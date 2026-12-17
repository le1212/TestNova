/** 轻量代码编辑器：TextArea + 手写行号 gutter（暗色），只读模式走正则高亮视图。抽自旧自动化资产页。 */
import { useEffect, useRef } from 'react';
import { Input } from 'antd';

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const TOKEN_RE = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(export|default|async|function|return|const|let|var|await|new|if|else|for|of|in|try|catch|throw|true|false|null|undefined)\b|(\b\d+(?:\.\d+)?\b)/g;

/** 只读查看模式的轻量语法高亮（JS/JSON 通用），不引入编辑器依赖。 */
export function highlightSource(source: string): string {
  let out = '';
  let last = 0;
  for (const match of source.matchAll(TOKEN_RE)) {
    const index = match.index ?? 0;
    out += escapeHtml(source.slice(last, index));
    const [raw, comment, str, keyword, num] = match;
    const cls = comment ? 'tok-com' : str ? 'tok-str' : keyword ? 'tok-kw' : 'tok-num';
    out += `<span class="${cls}">${escapeHtml(raw)}</span>`;
    last = index + raw.length;
  }
  return out + escapeHtml(source.slice(last));
}

export function ScriptEditor(props: {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  ariaLabel?: string;
}) {
  const { value, onChange, readOnly, ariaLabel } = props;
  const gutterRef = useRef<HTMLDivElement>(null);
  const lineCount = value.split('\n').length;

  // 外部载入（回滚/切换场景）导致行数变化时，gutter 滚动位置同步归零
  useEffect(() => {
    if (gutterRef.current) gutterRef.current.scrollTop = 0;
  }, [readOnly]);

  if (readOnly) {
    return <pre className="automation-code-view" dangerouslySetInnerHTML={{ __html: highlightSource(value) }} />;
  }
  return (
    <div className="automation-editor-shell">
      <div className="automation-editor-gutter" ref={gutterRef} aria-hidden>
        {Array.from({ length: lineCount }, (_, index) => <span key={index}>{index + 1}</span>)}
      </div>
      <Input.TextArea
        className="automation-editor-textarea"
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
        onScroll={(event) => { if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop; }}
        spellCheck={false}
        aria-label={ariaLabel}
      />
    </div>
  );
}
