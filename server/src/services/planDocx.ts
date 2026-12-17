/** 测试计划 Word 报告：计划总览（多轮聚合 + 准出结果）/ 需求点覆盖 / 风险登记。 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx';
import { now } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { evaluateRoundExitCriteria, ROUND_PHASE_LABELS } from '../modules/execution/public.js';
import { findProjectById } from '../modules/projects/index.js';
import { listRoundsByVersionId } from '../repositories/stats.js';
import { findVersionByIdSync } from '../modules/versions/index.js';
import { listVersionRisks } from '../repositories/versionRisks.js';

const BODY_FONT = { ascii: 'Times New Roman', hAnsi: 'Times New Roman', eastAsia: 'SimSun' };
const HEAD_FONT = { ascii: 'Arial', hAnsi: 'Arial', eastAsia: 'SimHei' };
const GRID_COLOR = 'BFBFBF';
const HEAD_FILL = 'F2F2F2';
const CELL_MARGINS = { top: 60, bottom: 60, left: 100, right: 100 };
const RISK_LEVEL_LABEL: Record<string, string> = { high: '高', medium: '中', low: '低' };
const RISK_STATUS_LABEL: Record<string, string> = { open: '待应对', mitigated: '已缓解', closed: '已关闭' };

const trunc = (value: unknown, max: number) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

const cell = (text: string, options: { bold?: boolean; fill?: string; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; width?: number } = {}) =>
  new TableCell({
    verticalAlign: VerticalAlign.CENTER,
    margins: CELL_MARGINS,
    width: options.width ? { size: options.width, type: WidthType.PERCENTAGE } : undefined,
    shading: options.fill ? { type: ShadingType.CLEAR, color: 'auto', fill: options.fill } : undefined,
    children: [
      new Paragraph({
        alignment: options.align ?? AlignmentType.CENTER,
        spacing: { before: 0, after: 0 },
        children: [new TextRun({ text: String(text ?? ''), bold: options.bold, size: 20, font: BODY_FONT })],
      }),
    ],
  });

const borderedTable = (rows: TableRow[]) =>
  new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: (() => {
      const border = { style: BorderStyle.SINGLE, size: 4, color: GRID_COLOR };
      return { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border };
    })(),
    rows,
  });

const table = (headers: string[], widths: number[], rows: string[][]) =>
  borderedTable([
    new TableRow({ tableHeader: true, children: headers.map((text, index) => cell(text, { bold: true, fill: HEAD_FILL, width: widths[index] })) }),
    ...rows.map((row) => new TableRow({ children: row.map((text, index) => cell(text, { width: widths[index] })) })),
  ]);

const heading = (text: string) =>
  new Paragraph({
    spacing: { before: 280, after: 140 },
    keepNext: true,
    children: [new TextRun({ text, bold: true, size: 26, font: HEAD_FONT })],
  });

/** 关闭轮次的准出标签：按当前数据评估，有豁免原因 = 豁免关闭。 */
function exitLabel(round: any, gaps: unknown[]): string {
  if (round.status !== 'closed') return '进行中';
  if (round.close_reason) return '豁免关闭';
  return gaps.length ? '未达标' : '达标';
}

export async function buildVersionPlanDocx(database: AsyncQueryable, versionId: number, options: { operator?: string } = {}): Promise<Buffer> {
  const version = await findVersionByIdSync(versionId, database);
  if (!version) throw new Error('版本不存在');
  const project = await findProjectById(version.project_id, database);
  const rounds = [...await listRoundsByVersionId(versionId, database)].reverse();
  const evaluations: Array<{ round: any; evaluation: Awaited<ReturnType<typeof evaluateRoundExitCriteria>> }> = [];
  for (const round of rounds) {
    evaluations.push({ round, evaluation: await evaluateRoundExitCriteria(database, round) });
  }
  const risks = await listVersionRisks(versionId, database);
  const runningCount = evaluations.filter((item) => item.round.status === 'running').length;

  const infoRows: string[][] = [
    ['项目', project?.name || '—', '版本', `${version.name}${version.code ? `（${version.code}）` : ''}`],
    ['负责人', version.owner || '—', '轮次统计', `共 ${evaluations.length} 个，进行中 ${runningCount} 个`],
    ['版本计划', [version.plan_start, version.plan_end].filter(Boolean).join(' ~ ') || '未排期', '生成时间', now()],
  ];
  const infoTable = borderedTable(
    infoRows.map((row) =>
      new TableRow({
        children: [
          cell(row[0], { bold: true, fill: HEAD_FILL, width: 14 }),
          cell(row[1], { width: 36, align: AlignmentType.LEFT }),
          cell(row[2], { bold: true, fill: HEAD_FILL, width: 14 }),
          cell(row[3], { width: 36, align: AlignmentType.LEFT }),
        ],
      })
    )
  );

  const goalParagraphs = evaluations
    .filter((item) => item.round.goal)
    .map((item) => new Paragraph({
      spacing: { before: 0, after: 60 },
      children: [new TextRun({ text: `「${item.round.name}」测试目标：${item.round.goal}`, size: 20, font: BODY_FONT })],
    }));

  const roundRows = evaluations.map((item) => {
    const { round, evaluation } = item;
    const executed = evaluation.summary.total - evaluation.summary.unexecuted;
    const passRate = executed ? Math.round((evaluation.summary.passed / executed) * 100) : null;
    return [
      round.name || `轮次#${round.id}`,
      ROUND_PHASE_LABELS[round.phase_type as keyof typeof ROUND_PHASE_LABELS] || '—',
      [round.start_at, round.end_at].filter(Boolean).join(' ~ ') || '未排期',
      round.status === 'closed' ? '已关闭' : '进行中',
      `${evaluation.metrics.exec_rate}%`,
      passRate == null ? '—' : `${passRate}%`,
      exitLabel(round, evaluation.gaps),
    ];
  });

  const pointRows = evaluations.map((item) => {
    const total = item.evaluation.metrics.point_total;
    const rate = total ? Math.round((item.evaluation.metrics.point_executed / total) * 100) : null;
    return [
      item.round.name || `轮次#${item.round.id}`,
      String(total),
      String(item.evaluation.metrics.point_executed),
      rate == null ? '—' : `${rate}%`,
    ];
  });

  const riskRows = risks.map((risk) => [
    trunc(risk.title, 40),
    RISK_LEVEL_LABEL[risk.level] || risk.level,
    RISK_STATUS_LABEL[risk.status] || risk.status,
    risk.owner || '—',
    trunc(risk.mitigation, 60) || '—',
  ]);

  const children: (Paragraph | Table)[] = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 240 },
      children: [new TextRun({ text: `${version.name} 测试计划报告`, bold: true, size: 36, font: HEAD_FONT })],
    }),
    infoTable,
    heading('一、轮次计划与执行'),
    ...goalParagraphs,
    table(
      ['轮次', '阶段', '计划时间盒', '状态', '执行率', '通过率', '准出结果'],
      [17, 8, 20, 9, 10, 10, 26],
      roundRows.length ? roundRows : [['—', '—', '—', '尚未创建轮次', '—', '—', '—']]
    ),
    heading('二、需求点覆盖'),
    table(['轮次', '挂接需求点', '已执行覆盖', '覆盖率'], [28, 24, 24, 24],
      pointRows.some((row) => row[1] !== '0') ? pointRows : [['—', '轮内用例未挂接需求点', '—', '—']]),
    heading('三、风险登记'),
    table(['风险', '级别', '状态', '负责人', '应对措施'], [30, 9, 10, 12, 39],
      riskRows.length ? riskRows : [['本版本暂无登记风险', '—', '—', '—', '—']]),
  ];

  const doc = new Document({
    creator: '测试管理系统',
    title: `${version.name} 测试计划报告`,
    styles: { default: { document: { run: { font: BODY_FONT, size: 21, color: '262626' }, paragraph: { spacing: { line: 320, after: 80 } } } } },
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}
