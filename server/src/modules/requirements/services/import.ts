/** File-name normalization and requirement import parsing. */
import Papa from 'papaparse';

export function fixFilename(name: string): string {
  const repaired = Buffer.from(name, 'latin1').toString('utf-8');
  return repaired.includes('\uFFFD') ? name : repaired;
}

const POINT_ALIASES: Record<string, string> = {
  '需求标题': 'title', '需求点': 'title', '标题': 'title', '需求点标题': 'title', '需求名称': 'title', '名称': 'title', '功能点': 'title', '功能名称': 'title', '需求项': 'title', '需求名': 'title', '需求标题名称': 'title', title: 'title', name: 'title', summary: 'title', feature: 'title', 'feature name': 'title', 'requirement name': 'title', requirement_name: 'title', requirement_title: 'title',
  '需求描述': 'description', '描述': 'description', '需求内容': 'description', '内容': 'description', '详细描述': 'description', '业务规则': 'description', '规则': 'description', description: 'description', desc: 'description', details: 'description', detail: 'description',
  '优先级': 'priority', priority: 'priority',
  '分类': 'category', '类别': 'category', category: 'category', '模块': 'category', module: 'category', feature_group: 'category',
  '状态': 'status', status: 'status',
  '编号': 'code', '需求编号': 'code', '需求点编号': 'code', '测试点编号': 'code', code: 'code',
};

/** 需求点导入行；code 是 PRD 侧编号（REQ-xx / TP-xxx），供用例导入时受控匹配（markdown 规则解析不产编号） */
export type RequirementPointImport = { title: string; description: string; priority: string; category: string; code?: string };

export function normalizePointKey(raw: string): string {
  let value = String(raw ?? '').replace(/^\uFEFF+/, '').trim();
  value = value.replace(/[\uFF01-\uFF5E]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xFEE0)).replace(/\u3000/g, ' ');
  value = value.replace(/^[\s\d]+[.、)）:：]\s*/, '').replace(/\s*[（(【\[<*].*?[）)】\]>]?\s*$/, '').replace(/[*\s]+$/, '').trim();
  const key = value.toLowerCase().replace(/[\s\-_]+/g, '');
  if (POINT_ALIASES[key]) return POINT_ALIASES[key];
  if (POINT_ALIASES[value]) return POINT_ALIASES[value];
  const alias = Object.entries(POINT_ALIASES).find(([name]) => name.toLowerCase().replace(/[\s\-_]+/g, '') === key);
  if (alias) return alias[1];
  const fuzzy = Object.entries(POINT_ALIASES)
    .map(([name, target]) => ({ name: name.toLowerCase().replace(/[\s\-_]+/g, ''), target }))
    .filter((item) => item.name.length >= 2 && key.includes(item.name))
    .sort((a, b) => b.name.length - a.name.length)[0];
  return fuzzy?.target || value;
}

function isPointTitleHeader(value: string): boolean {
  return normalizePointKey(value) === 'title';
}

function decodeCsv(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF+/, '');
  } catch {
    return new TextDecoder('gbk').decode(buffer).replace(/^\uFEFF+/, '');
  }
}

function guessCsvDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((line) => line.trim()).slice(0, 12);
  const candidates = [',', ';', '\t', '|'];
  const countOutsideQuotes = (line: string, delimiter: string) => {
    let quoted = false;
    let count = 0;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') {
        if (quoted && line[i + 1] === '"') i++;
        else quoted = !quoted;
      } else if (!quoted && line[i] === delimiter) count++;
    }
    return count;
  };
  const score = (delimiter: string) => {
    const counts = lines.map((line) => countOutsideQuotes(line, delimiter)).filter((count) => count > 0);
    return counts.length ? counts.length * 100 + Math.min(...counts) * 10 + Math.max(...counts) : 0;
  };
  let best = ',';
  let bestScore = score(best);
  for (const candidate of candidates.slice(1)) {
    const candidateScore = score(candidate);
    if (candidateScore > bestScore) {
      best = candidate;
      bestScore = candidateScore;
    }
  }
  return best;
}

export function parseRequirementCsv(buffer: Buffer): { points: RequirementPointImport[]; errors: string[] } {
  const text = decodeCsv(buffer);
  const delimiter = guessCsvDelimiter(text);
  const parsed = Papa.parse<any[]>(text, { header: false, delimiter, skipEmptyLines: 'greedy' });
  const errors = parsed.errors.map((item) => `第 ${(item.row ?? 0) + 1} 行：${item.message}`);
  const matrix = parsed.data as any[][];
  let headerIndex = -1;
  for (let i = 0; i < Math.min(matrix.length, 15); i++) {
    const cells = (matrix[i] || []).map((cell) => String(cell ?? '').trim()).filter(Boolean);
    if (cells.some(isPointTitleHeader)) {
      headerIndex = i;
      break;
    }
  }
  if (headerIndex < 0) {
    const firstRow = (matrix[0] || []).map((cell) => String(cell ?? '').trim()).filter(Boolean);
    return { points: [], errors: [...errors, `未识别到需求标题列。当前表头：${firstRow.slice(0, 8).join('、') || '空'}；支持「需求标题、需求点、标题、名称、功能点、title、name」`] };
  }
  const headers = (matrix[headerIndex] || []).map((cell) => String(cell ?? '').trim());
  const points: RequirementPointImport[] = [];
  for (const row of matrix.slice(headerIndex + 1)) {
    if (!row?.some((cell: any) => String(cell ?? '').trim())) continue;
    const source: Record<string, any> = {};
    headers.forEach((header, index) => { if (header) source[header] = row[index] ?? ''; });
    const normalized: Record<string, any> = {};
    for (const [key, value] of Object.entries(source)) {
      if (value === null || value === undefined || String(value).trim() === '') continue;
      normalized[normalizePointKey(key)] = value;
    }
    if (String(normalized.title || '').trim()) {
      points.push({ title: String(normalized.title).trim(), description: String(normalized.description || '').trim(), priority: String(normalized.priority || 'P2').trim(), category: String(normalized.category || '').trim(), code: String(normalized.code || '').trim() });
    }
  }
  if (!points.length) errors.push(`已识别表头「${headers.filter(Boolean).join('、')}」，但没有找到非空需求标题内容`);
  return { points, errors };
}

/**
 * 按文档层级提取需求点。
 * 二级标题代表业务模块，三级标题代表可独立管理的功能需求；四级及以下是功能的
 * 页面区域、字段或规则，必须保留在该功能的描述中，不能拆成独立需求点。
 */
/** 导入需求点时只保留可读文本；原始 Markdown 仍完整保存到 raw_content，供"查看原文"使用。 */
export function cleanInlineMarkdown(value: string): string {
  return String(value || '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`{1,3}([^`]+)`{1,3}/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$)/g, '$1$2')
    .replace(/(^|\s)>+\s?/g, '$1')
    .replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** 按未转义的竖线切分表格行单元格，支持 \| 转义。 */
function splitTableCells(row: string): string[] {
  const body = row.trim().replace(/^\|/, '').replace(/\|\s*$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (char === '\\' && body[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (char === '|') {
      cells.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

/** GFM 分隔行：|------|:---:| 这类。 */
function isTableSeparator(line: string): boolean {
  if (!/^\s*\|/.test(line)) return false;
  const cells = splitTableCells(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

/**
 * 把 Markdown 表格块转成可读的「字段：值」文本行——否则表格源码会原样进描述，
 * 用户看到的就是 | 编号 | 测试需求 ||---| 这类噪音。表头作字段名，分隔行丢弃。
 */
export function expandMarkdownTables(lines: string[], clean: (value: string) => string): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^\s*\|/.test(line) || i + 1 >= lines.length || !isTableSeparator(lines[i + 1])) {
      out.push(line);
      continue;
    }
    const headers = splitTableCells(line).map(clean);
    i += 2;
    while (i < lines.length && /^\s*\|/.test(lines[i])) {
      const cells = splitTableCells(lines[i]).map(clean);
      const pairs = headers
        .map((header, index) => ({ header, value: cells[index] || '' }))
        .filter((pair) => pair.header && pair.value);
      // 表头整行都是空单元格时退化为按顺序拼接，避免丢内容
      out.push(pairs.length
        ? pairs.map((pair) => `${pair.header}：${pair.value}`).join('；')
        : cells.filter(Boolean).join('；'));
      i++;
    }
    i--;
  }
  return out;
}

export function parseMarkdownRequirements(text: string): { title: string; description: string; priority: string; category: string }[] {
  const lines = expandMarkdownTables(text.split(/\r?\n/), cleanInlineMarkdown);
  const SKIP_SECTIONS = /标题|概述|背景|目的|范围|术语|参考资料|目录|修订|版本记录|更新记录|变更记录|更新日志|变更日志|编写说明|使用说明|名词解释|文档结构|标记含义|标记说明|冲突裁决|需求来源|待确认|需求缺口|开放问题|遗留问题/;
  const out: { title: string; description: string; priority: string; category: string }[] = [];
  let category = '';
  let skipSection = false;
  let cur: { title: string; description: string; priority: string; category: string } | null = null;

  const flush = () => {
    if (!cur) return;
    cur.title = cleanInlineMarkdown(cur.title);
    cur.description = cur.description.split('\n').map(cleanInlineMarkdown).filter(Boolean).join('\n').trim();
    out.push(cur);
    cur = null;
  };
  const hasChildFunction = (from: number) => {
    for (let i = from + 1; i < lines.length; i++) {
      if (/^##\s+/.test(lines[i])) return false;
      if (/^###\s+/.test(lines[i])) return true;
    }
    return false;
  };

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    if (/^\s*([-*_]\s*){3,}$/.test(line.trim())) continue;
    const h1 = line.match(/^#\s+(.+)$/);
    const h2 = line.match(/^##\s+(.+)$/);
    const h3 = line.match(/^###\s+(.+)$/);
    const lowerHeading = line.match(/^#{4,6}\s+(.+)$/);
    if (h3) {
      if (skipSection) continue;
      flush();
      cur = { title: cleanInlineMarkdown(h3[1]), description: '', priority: 'P2', category: cleanInlineMarkdown(category) };
    } else if (h2) {
      flush();
      category = cleanInlineMarkdown(h2[1]);
      skipSection = SKIP_SECTIONS.test(category);
      if (!skipSection && !hasChildFunction(lineIndex)) {
        cur = { title: category, description: '', priority: 'P2', category: '' };
      }
    } else if (h1) {
      flush();
      category = '';
      skipSection = false;
    } else if (lowerHeading && cur) {
      cur.description += (cur.description ? '\n' : '') + cleanInlineMarkdown(lowerHeading[1]);
    } else if (cur && line.trim()) {
      cur.description += (cur.description ? '\n' : '') + cleanInlineMarkdown(line);
    }
  }
  flush();
  return out;
}

/** 第一步：解析预览（不落库，按结构化规则解析后返回给用户确认） */
