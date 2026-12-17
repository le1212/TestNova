/**
 * 原型草稿章节 → 需求点推导（纯函数，不依赖数据库）：
 * confirm 落库按章节生成需求点、迁移 081 为存量原型文档回填需求点共用同一实现，
 * 保证「新落库文档」与「存量修复」产出的需求点口径完全一致。
 */
import { cleanInlineMarkdown, expandMarkdownTables } from './import.js';

/** 原型草稿文档的描述标记：confirm 落库写入，迁移 081 靠它精确识别存量待回填文档（单一来源）。 */
export const PROTO_DOC_DESCRIPTION = '由原型画板 AI 生成，经人工核对后保存；待评审';

/** 章节正文 → 需求点描述：GFM 表格展开为「字段：值」行、剥小节标题井号 + 行内 Markdown 清洗，与需求导入通道同口径。 */
export function protoSectionDescription(content: string): string {
  return expandMarkdownTables(String(content || '').split(/\r?\n/), cleanInlineMarkdown)
    .map((line) => cleanInlineMarkdown(line.replace(/^#{1,6}\s+/, '')))
    .filter(Boolean)
    .join('\n')
    .slice(0, 10000);
}

/**
 * 从文档原文按 `## 章节标题` 切段推导需求点：每个二级标题一个需求点（标题=章节标题、描述=章节正文清洗文本）。
 * 原型草稿组装（assembleDocRaw）保证章节为且仅为 `## ` 级，更深层标题属于章节内部结构，留在描述里不拆点；
 * 首个二级标题之前的文档级内容（如总述）不产需求点。
 */
export function derivePointsFromProtoRaw(rawContent: string): Array<{ title: string; description: string }> {
  const points: Array<{ title: string; description: string }> = [];
  let title = '';
  let body: string[] = [];
  const flush = () => {
    if (!title) return;
    points.push({ title, description: protoSectionDescription(body.join('\n')) });
    title = '';
    body = [];
  };
  for (const line of String(rawContent ?? '').split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      title = heading[1].trim();
    } else if (title) {
      body.push(line);
    }
  }
  flush();
  return points.filter((point) => point.title);
}
