/**
 * 需求原文的章节解析。
 * 阅读器（章节树 / 覆盖联动 / 批注锚点）与需求文档编辑弹窗（原文预览）共用同一套规则，
 * 保证「编辑时识别到的章节」与「阅读时看到的章节」始终一致，避免出现第二份解析实现。
 */
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

export interface ReaderSection {
  id: string;
  level: number;
  title: string;
  body: string;
  parentId: string | null;
  depth: number;
}

/** 解析中间态：标题行本身 + 其下已收集的正文行 */
interface DraftSection {
  id: string;
  level: number;
  title: string;
  lines: string[];
}

/** 按 Markdown 标题把原文切成章节；标题前的前言保留为独立片段。 */
export function parseRequirementSections(markdown: string): { lead: string; sections: ReaderSection[] } {
  const lines = String(markdown || '').split(/\r?\n/);
  const pending: DraftSection[] = [];
  const lead: string[] = [];
  let current: DraftSection | null = null;
  let counter = 0;
  for (const line of lines) {
    const matched = line.match(HEADING_RE);
    if (matched) {
      current = { id: `s-${++counter}`, level: matched[1].length, title: matched[2].trim(), lines: [] };
      pending.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      lead.push(line);
    }
  }
  const stack: Array<{ id: string; level: number }> = [];
  const sections: ReaderSection[] = [];
  for (const item of pending) {
    while (stack.length && stack[stack.length - 1].level >= item.level) stack.pop();
    sections.push({
      id: item.id,
      level: item.level,
      title: item.title,
      body: item.lines.join('\n').trim(),
      parentId: stack.length ? stack[stack.length - 1].id : null,
      depth: stack.length,
    });
    stack.push({ id: item.id, level: item.level });
  }
  return { lead: lead.join('\n').trim(), sections };
}
