/** 需求阅读器纯文本/批注定位工具。 */
import type { RequirementAnnotation, RequirementPoint } from '../../../entities/requirement';

export const LEADING_ORDINAL_RE = /^(?:第\s*[一二三四五六七八九十百\d]+\s*(?:部分|阶段|章节|步|篇|章|节|部)[、.．:：]?|[（(]\s*(?:[一二三四五六七八九十]{1,3}|\d+)\s*[）)]|[一二三四五六七八九十]{1,3}\s*[、.．)）]\s*|\d+(?:\.\d+)+\s*|\d+\s*[、.．)）]\s*)/;

export function normalizeText(value: string): string {
  return String(value || '')
    .replace(LEADING_ORDINAL_RE, '')
    .replace(/[\s，,。；;：:（）()【】\[\]\-—·、""'']/g, '')
    .toLowerCase();
}

export interface NormalizedPoint {
  id: number;
  title: string;
  point: RequirementPoint;
}

/** 章节 ↔ 需求点：归一化标题相等优先，其次包容匹配（过短标题不参与，防误命中）。 */
export function matchSectionPoints(normalizedSection: string, points: NormalizedPoint[]): RequirementPoint[] {
  if (normalizedSection.length < 2) return [];
  const matched: RequirementPoint[] = [];
  for (const item of points) {
    if (!item.title) continue;
    if (item.title === normalizedSection
      || (normalizedSection.length >= 4 && item.title.includes(normalizedSection))
      || (item.title.length >= 6 && normalizedSection.includes(item.title))) {
      matched.push(item.point);
    }
  }
  return matched;
}

/** 从粘贴事件取图片文件；拖拽直接读 dataTransfer.files，两者都只收图片，其余文件由调用方提示。 */
export function imageFilesFromClipboard(event: import('react').ClipboardEvent): File[] {
  return [...event.clipboardData.items]
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
}

/** 收集区域内文本节点及各自起始偏移（批注按 DOM 文本偏移定位） */
export function collectTextNodes(root: Element): Array<{ node: Text; start: number }> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const entries: Array<{ node: Text; start: number }> = [];
  let offset = 0;
  let current = walker.nextNode();
  while (current) {
    const text = current as Text;
    entries.push({ node: text, start: offset });
    offset += text.nodeValue?.length || 0;
    current = walker.nextNode();
  }
  return entries;
}

/** 把 [start,end) 包成批注高亮。同一章节按偏移降序处理，避免前序切分让后续偏移失效。 */
export function wrapAnnotation(section: Element, annotation: RequirementAnnotation, sectionText: string): boolean {
  let start = annotation.start_offset;
  let end = annotation.end_offset;
  if (sectionText.slice(start, end) !== annotation.quote) {
    // 文档内容变动导致偏移漂移：用引用文本重新定位
    const found = sectionText.indexOf(annotation.quote);
    if (found < 0) return false;
    start = found;
    end = found + annotation.quote.length;
  }
  for (const entry of collectTextNodes(section)) {
    const nodeStart = entry.start;
    const nodeEnd = nodeStart + (entry.node.nodeValue?.length || 0);
    const from = Math.max(start, nodeStart);
    const to = Math.min(end, nodeEnd);
    if (to <= from) continue;
    const relativeFrom = from - nodeStart;
    const target = entry.node.splitText(relativeFrom);
    target.splitText(to - from);
    const mark = document.createElement('mark');
    mark.className = `req-reader-note is-${annotation.color}${annotation.status === 'resolved' ? ' is-resolved' : ''}`;
    mark.dataset.noteId = String(annotation.id);
    target.parentNode?.replaceChild(mark, target);
    mark.appendChild(target);
  }
  return true;
}

export function unwrapMarks(root: Element, selector: string): void {
  root.querySelectorAll(selector).forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    const text = document.createTextNode(mark.textContent || '');
    parent.replaceChild(text, mark);
    parent.normalize();
  });
}
