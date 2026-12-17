/**
 * 阅读器专用的轻量 Markdown 渲染：只覆盖需求文档实际用到的语法
 * （标题已由阅读器切分，这里处理列表/嵌套、粗体/行内代码/链接、引用、分隔线、管道表格）。
 * 相比 react-markdown 每个实例都要跑完整 unified 管线（实测单段 200-500ms），
 * 这里纯字符串解析，量级为微秒，是长文档可流畅滚动的关键。
 */
import type { ReactNode } from 'react';

const LIST_ITEM_RE = /^(\s*)(?:([-*+])|(\d+)[.)]|([a-zA-Z])[.)])\s+(.*)$/;
const TABLE_SEPARATOR_RE = /^\s*\|?[\s:|-]+\|[\s:|-]*$/;
const HR_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/;

interface ListItem {
  text: string;
  ordered: boolean;
  children: ListItem[];
}

/** 行内语法：**粗体**、`代码`、[文本](链接)、*斜体* */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|\*[^*\s][^*]*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    const key = `${keyPrefix}-i${index++}`;
    if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      const href = linkMatch?.[2] || '';
      // #开头的锚点是文档自带目录/交叉引用：不开新标签页，由阅读器拦截做章节内跳转
      const internal = href.startsWith('#');
      nodes.push(linkMatch
        ? <a key={key} href={href} {...(internal ? {} : { target: '_blank', rel: 'noreferrer' })}>{linkMatch[1]}</a>
        : token);
    } else {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function renderList(items: ListItem[], keyPrefix: string): ReactNode {
  const ordered = items[0]?.ordered ?? false;
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag key={keyPrefix}>
      {items.map((item, index) => (
        <li key={`${keyPrefix}-${index}`}>
          {renderInline(item.text, `${keyPrefix}-${index}`)}
          {item.children.length > 0 && renderList(item.children, `${keyPrefix}-${index}-c`)}
        </li>
      ))}
    </Tag>
  );
}

function renderTable(rows: string[][], keyPrefix: string): ReactNode {
  const [header, ...body] = rows;
  return (
    <table key={keyPrefix}>
      <thead>
        <tr>{header.map((cell, index) => <th key={index}>{renderInline(cell, `${keyPrefix}-h${index}`)}</th>)}</tr>
      </thead>
      <tbody>
        {body.map((row, rowIndex) => (
          <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{renderInline(cell, `${keyPrefix}-r${rowIndex}c${cellIndex}`)}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}

/** 递归解析同一缩进层的列表项：更深的缩进归入上一项的子列表，续行并入当前项文本。 */
function parseList(lines: string[], start: number, baseIndent: number): { items: ListItem[]; next: number } {
  const items: ListItem[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    const matched = line.match(LIST_ITEM_RE);
    if (!matched) {
      const indent = line.match(/^\s*/)?.[0].length ?? 0;
      // 非列表行但缩进更深且是文本：视为上一项的续行
      if (items.length && line.trim() && indent > baseIndent) {
        items[items.length - 1].text += ` ${line.trim()}`;
        index++;
        continue;
      }
      break;
    }
    const indent = matched[1].length;
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      const nested = parseList(lines, index, indent);
      if (items.length && nested.items.length) items[items.length - 1].children.push(...nested.items);
      index = nested.next;
      continue;
    }
    items.push({ text: matched[5], ordered: !matched[2], children: [] });
    index++;
  }
  return { items, next: index };
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

export function renderMarkdownLite(markdown: string): ReactNode[] {
  const lines = String(markdown || '').split(/\r?\n/);
  const nodes: ReactNode[] = [];
  let paragraph: string[] = [];
  let index = 0;
  let key = 0;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    nodes.push(<p key={`p${key++}`}>{renderInline(paragraph.join(' '), `p${key}`)}</p>);
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      flushParagraph();
      index++;
      continue;
    }

    if (HR_RE.test(line)) {
      flushParagraph();
      nodes.push(<hr key={`hr${key++}`} />);
      index++;
      continue;
    }

    // 管道表格：当前行含 | 且下一行是分隔行
    if (line.includes('|') && index + 1 < lines.length && TABLE_SEPARATOR_RE.test(lines[index + 1])) {
      flushParagraph();
      const rows: string[][] = [splitTableRow(line)];
      index += 2;
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        rows.push(splitTableRow(lines[index]));
        index++;
      }
      nodes.push(renderTable(rows, `t${key++}`));
      continue;
    }

    // 引用
    if (/^\s*>/.test(line)) {
      flushParagraph();
      const quoteLines: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quoteLines.push(lines[index].replace(/^\s*>\s?/, ''));
        index++;
      }
      nodes.push(<blockquote key={`q${key++}`}>{renderInline(quoteLines.join(' '), `q${key}`)}</blockquote>);
      continue;
    }

    // 列表（含按缩进嵌套）
    if (LIST_ITEM_RE.test(line)) {
      flushParagraph();
      const indent = line.match(/^\s*/)?.[0].length ?? 0;
      const parsed = parseList(lines, index, indent);
      if (parsed.items.length) nodes.push(renderList(parsed.items, `l${key++}`));
      index = parsed.next;
      continue;
    }

    paragraph.push(line.trim());
    index++;
  }

  flushParagraph();
  return nodes;
}
