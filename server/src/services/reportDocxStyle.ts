import { BorderStyle } from 'docx';
/** 验收报告版式常量与格式化工具。 */
export const DEFECT_STATUS_LABEL: Record<string, string> = {
  new: '新建', pending_confirmation: '待确认', acknowledged: '已确认', in_progress: '处理中',
  deferred: '延期处理', resolved: '已解决', pending_verification: '待验证', closed: '已关闭', reopened: '重新打开',
};
export const SEVERITY_LABEL: Record<string, string> = { critical: '致命', high: '严重', medium: '一般', low: '轻微' };
export const PRIORITY_ORDER = ['P0', 'P1', 'P2', 'P3'];

export const BODY_FONT = { ascii: 'Times New Roman', hAnsi: 'Times New Roman', eastAsia: '宋体' };
export const HEAD_FONT = { ascii: 'Arial', hAnsi: 'Arial', eastAsia: '黑体' };

/** 中文正式报告排版基准：正文小四（12pt）、1.5 倍行距、首行缩进两字符、段后 6pt。 */
export const BODY_SIZE = 24;
export const TABLE_SIZE = 21;
export const SMALL_SIZE = 18;
export const LINE_150 = 360;
export const FIRST_LINE_INDENT = 480;
export const HEAD_COLOR = '1F3864';
export const ZEBRA_FILL = 'F5F8FC';

/** 一级标题与前置页标题（文档控制、目录）共用同一套字形与段距，仅大纲级别不同。 */
export const H1_RUN = { size: 32, bold: true, color: HEAD_COLOR, font: HEAD_FONT, characterSpacing: 20 };
export const H1_SPACING = { before: 240, after: 120, line: LINE_150 };
export const H1_BORDER = { bottom: { style: BorderStyle.SINGLE, size: 6, color: HEAD_COLOR, space: 4 } };
export const H2_RUN = { size: 28, bold: true, color: HEAD_COLOR, font: HEAD_FONT, characterSpacing: 10 };
export const H2_SPACING = { before: 200, after: 80, line: LINE_150 };

export const GRID_COLOR = 'B4C6E7';
export const HEAD_FILL = 'E8EEF7';
export const LABEL_FILL = 'F5F8FC';
export const CELL_MARGINS = { top: 80, bottom: 80, left: 120, right: 120 };

export const fmt = (value: number) => Number(value || 0).toLocaleString('en-US');
export const ratio = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);
export const trunc = (value: unknown, max: number) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
};
export const today = () => new Date().toLocaleDateString('sv-SE');
