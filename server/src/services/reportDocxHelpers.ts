/** 验收报告 docx 排版 helper（标题/表格/段落/目录书签）。 */
import {
  AlignmentType, Bookmark, BorderStyle, HeadingLevel, ImportedXmlComponent, InternalHyperlink, Paragraph, Run,
  ShadingType, Table, TableCell, TableRow, TableOfContents, TextRun, VerticalAlign, WidthType,
} from 'docx';
import type { AcceptanceEndpointStats } from './versionAcceptance.js';
import type { ReportData } from './reportDocxData.js';
import * as S from './reportDocxStyle.js';
const { BODY_FONT, BODY_SIZE, TABLE_SIZE, SMALL_SIZE, LINE_150, FIRST_LINE_INDENT, HEAD_COLOR, ZEBRA_FILL, GRID_COLOR, HEAD_FILL, LABEL_FILL, CELL_MARGINS } = S;


export type DocChild = Paragraph | Table | TableOfContents;

/** 分端视图：有适用用例或有执行数据的被测端，外加「不分端」；1.2 与第 3 章共用验收口径。 */
export function endpointViews(data: ReportData): AcceptanceEndpointStats[] {
  return data.acceptance.byEndpoint.filter((row) => row.cases > 0 || row.executed > 0);
}

/** 目录条目与正文书签一一对应：正文标题先登记，目录再按登记顺序生成，保证永不脱节。 */
type TocEntry = { title: string; level: 1 | 2; bookmark: string };

/** 段落/表格构造工厂，表格编号、标题书签与目录条目在同一份文档内保持连续。 */
export function createHelpers() {
  let tableNo = 0;
  let bookmarkNo = 0;
  const tocEntries: TocEntry[] = [];
  const body = (text: string, options: { before?: number; after?: number } = {}) =>
    new Paragraph({
      alignment: AlignmentType.JUSTIFIED,
      indent: { firstLine: FIRST_LINE_INDENT },
      spacing: { line: LINE_150, before: options.before ?? 0, after: options.after ?? 120 },
      widowControl: true,
      children: [new TextRun({ text, size: BODY_SIZE, font: BODY_FONT, characterSpacing: 10 })],
    });
  const heading = (text: string, level: 1 | 2, pageBreakBefore = false) => {
    const bookmark = `_ReportToc${++bookmarkNo}`;
    tocEntries.push({ title: text, level, bookmark });
    return new Paragraph({
      heading: level === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2,
      pageBreakBefore,
      keepNext: true,
      children: [new Bookmark({ id: bookmark, children: [new TextRun({ text })] })],
    });
  };
  const h1 = (text: string, pageBreakBefore = false) => heading(text, 1, pageBreakBefore);
  const h2 = (text: string) => heading(text, 2);
  /** 前置页标题（文档控制、目录）：版式与一级标题一致，但不带大纲级别，避免被 TOC 域收录。 */
  const frontHeading = (text: string, pageBreakBefore = false) =>
    new Paragraph({
      style: 'FrontMatterHeading',
      pageBreakBefore,
      keepNext: true,
      children: [new TextRun({ text })],
    });
  /** 目录域：域结果预填全部章节标题与书签链接，任何阅读器打开即可见；Word/WPS 更新域后补全页码。
   *  结束标记并入最后一条目录段落（docx 库默认另起空段落，该空段落一旦溢出会多出整页空白）。 */
  const toc = () => {
    const fieldChar = (type: 'begin' | 'separate' | 'end') =>
      new ImportedXmlComponent('w:fldChar', type === 'begin' ? { 'w:fldCharType': type, 'w:dirty': 'true' } : { 'w:fldCharType': type });
    const instruction = new ImportedXmlComponent('w:instrText', { 'xml:space': 'preserve' });
    instruction.push(' TOC \\h \\o "1-2" ');
    const begin = [
      new Run({ children: [fieldChar('begin')] }),
      new Run({ children: [instruction] }),
      new Run({ children: [fieldChar('separate')] }),
    ];
    const entries = tocEntries.map((item, index) => {
      const last = index === tocEntries.length - 1;
      return new Paragraph({
        style: item.level === 1 ? 'TOC1' : 'TOC2',
        children: [
          ...(index === 0 ? begin : []),
          new InternalHyperlink({ anchor: item.bookmark, children: [new TextRun({ text: item.title })] }),
          ...(last ? [new Run({ children: [fieldChar('end')] })] : []),
        ],
      });
    });
    const content = new ImportedXmlComponent('w:sdtContent');
    for (const paragraph of entries) content.push(paragraph);
    const properties = new ImportedXmlComponent('w:sdtPr');
    properties.push(new ImportedXmlComponent('w:alias', { 'w:val': '目录' }));
    const sdt = new ImportedXmlComponent('w:sdt');
    sdt.push(properties);
    sdt.push(content);
    return sdt as unknown as TableOfContents;
  };
  const caption = (title: string) =>
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 60, line: 300 },
      keepNext: true,
      children: [new TextRun({ text: `表 ${++tableNo}　${title}`, bold: true, size: TABLE_SIZE, color: HEAD_COLOR, font: BODY_FONT })],
    });
  const sourceNote = (text: string) =>
    new Paragraph({
      spacing: { before: 40, after: 120, line: 280 },
      children: [new TextRun({ text: `数据来源：${text}`, size: SMALL_SIZE, color: '7F7F7F', font: BODY_FONT })],
    });
  const cell = (
    text: string,
    options: { bold?: boolean; fill?: string; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; width?: number; size?: number; color?: string; keepNext?: boolean } = {}
  ) =>
    new TableCell({
      verticalAlign: VerticalAlign.CENTER,
      margins: CELL_MARGINS,
      width: options.width ? { size: options.width, type: WidthType.PERCENTAGE } : undefined,
      shading: options.fill ? { type: ShadingType.CLEAR, color: 'auto', fill: options.fill } : undefined,
      children: [
        new Paragraph({
          alignment: options.align ?? AlignmentType.CENTER,
          spacing: { before: 0, after: 0, line: 280 },
          keepNext: options.keepNext,
          children: [
            new TextRun({
              text: String(text ?? ''),
              bold: options.bold,
              size: options.size ?? TABLE_SIZE,
              color: options.color ?? (options.bold ? HEAD_COLOR : undefined),
              font: BODY_FONT,
            }),
          ],
        }),
      ],
    });
  const grid = () => {
    const border = { style: BorderStyle.SINGLE, size: 4, color: GRID_COLOR };
    return { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border };
  };
  const table = (headers: string[], widths: number[], rows: string[][], options: { leftCols?: number[]; size?: number } = {}) => {
    const leftCols = options.leftCols || [];
    const size = options.size ?? TABLE_SIZE;
    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: grid(),
      rows: [
        new TableRow({
          tableHeader: true,
          cantSplit: true,
          children: headers.map((header, index) => cell(header, { bold: true, fill: HEAD_FILL, width: widths[index], size, keepNext: true })),
        }),
        ...rows.map(
          (row, rowIndex) =>
            new TableRow({
              cantSplit: true,
              children: row.map((value, index) =>
                cell(value, {
                  width: widths[index],
                  size,
                  fill: rowIndex % 2 === 1 ? ZEBRA_FILL : undefined,
                  align: leftCols.includes(index) ? AlignmentType.LEFT : AlignmentType.CENTER,
                })
              ),
            })
        ),
      ],
    });
  };
  const keyValueTable = (rows: Array<[string, string]>) =>
    new Table({
      alignment: AlignmentType.CENTER,
      width: { size: 82, type: WidthType.PERCENTAGE },
      borders: grid(),
      rows: [
        new TableRow({
          tableHeader: true,
          cantSplit: true,
          children: [
            cell('项目', { bold: true, fill: HEAD_FILL, width: 24, align: AlignmentType.CENTER }),
            cell('内容', { bold: true, fill: HEAD_FILL, width: 76, align: AlignmentType.CENTER }),
          ],
        }),
        ...rows.map(
          ([label, value]) =>
            new TableRow({
              cantSplit: true,
              children: [
                cell(label, { bold: true, fill: LABEL_FILL, width: 24, align: AlignmentType.LEFT }),
                cell(value, { width: 76, align: AlignmentType.LEFT }),
              ],
            })
        ),
      ],
    });
  const spacer = (height = 200) => new Paragraph({ spacing: { before: height }, children: [] });
  return { body, h1, h2, frontHeading, toc, caption, sourceNote, table, keyValueTable, spacer };
}
export type Helpers = ReturnType<typeof createHelpers>;
