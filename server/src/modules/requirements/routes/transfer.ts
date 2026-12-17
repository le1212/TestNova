/** Requirement import, export, and mindmap routes. */
import { existsSync } from 'node:fs';
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import multer from '@koa/multer';
import * as XLSX from 'xlsx';
import YAML from 'yaml';
import Papa from 'papaparse';
import PDFDocument from 'pdfkit';
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import { requireRole } from '../../../auth.js';
import { structureRequirementDoc } from '../services/structure.js';
import { createImportStructureTask, getLatestImportStructureTask } from '../../tasks/index.js';
import { AiError } from '../../../ai/client.js';
import { logAudit } from '../../platform/public.js';
import { confirmRequirementImport, getRequirementExportData, getRequirementMindmap } from '../services/transfer.js';
import { buildRequirementImportPreview } from '../services/importPreview.js';
import { reply } from '../../../http/reply.js';
import { ApiError } from '../../../errors.js';
import { guardUpload } from '../../../http/upload.js';

/** 需求导入文件上限。 */
const REQUIREMENT_IMPORT_MAX_MB = 10;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: REQUIREMENT_IMPORT_MAX_MB * 1024 * 1024 } });
const uploadGuard = guardUpload(upload.single('file'), (error) => {
  const detail = error.code === 'LIMIT_FILE_SIZE' ? `文件超过 ${REQUIREMENT_IMPORT_MAX_MB}MB 限制` : error.message;
  return new ApiError(400, `上传失败：${detail}`);
});

function requirementStatusLabel(status: string): string {
  if (status === 'open') return '待确认';
  if (status === 'clarifying') return '澄清中';
  return '已确认';
}

export function registerRequirementTransferRoutes(router: Router): void {
router.post('/import-preview', requireRole(['admin', 'member']), uploadGuard, async (ctx: AppContext) => {
  if (!ctx.request.file) {
    reply(ctx, 400, { error: '请上传文件' });
    return;
  }
  const projectId = Number(ctx.request.body?.project_id);
  if (!projectId) {
    reply(ctx, 400, { error: '缺少项目 ID' });
    return;
  }
  const result = buildRequirementImportPreview({
    buffer: ctx.request.file.buffer,
    originalName: ctx.request.file.originalname,
    name: ctx.request.body?.name,
  });
  if (!result.ok) {
    reply(ctx, 400, result.body);
    return;
  }
  ctx.body = result.body;
});

/** 第 1 层：导入预览后的 AI 结构化纠偏。以 raw_content 为唯一事实源重新归一化需求点，
 *  结果只回填预览表，用户确认后仍走 import-confirm 落库，本端点不写数据。 */
router.post('/import-structure', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const rawContent = String(ctx.request.body?.raw_content || '');
  if (!rawContent.trim()) {
    reply(ctx, 400, { error: '缺少文档原文，请先完成规则解析再执行 AI 结构化' });
    return;
  }
  if (rawContent.length > 200_000) {
    reply(ctx, 400, { error: '文档原文超过 20 万字符，请拆分后导入' });
    return;
  }
  try {
    const result = await structureRequirementDoc(rawContent);
    logAudit(ctx.state.user?.display_name || ctx.state.user?.username, 'req_import_structure', 'import:preview', `AI 结构化：${result.shard_count} 片 → ${result.points.length} 个需求点，${result.warnings.length} 个分片告警`);
    ctx.body = result;
  } catch (e: any) {
    if (e instanceof AiError) reply(ctx, 502, { error: e.message });
    else reply(ctx, 500, { error: `AI 结构化失败: ${e.message}` });
  }
});

// 后台任务版导入结构化：大文档耗时数分钟，创建任务立即返回，完成写通知；预览快照随任务保存，弹窗可恢复
router.post('/import-structure/async', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  const name = String(ctx.request.body?.name || '').trim();
  const rawContent = String(ctx.request.body?.raw_content || '');
  if (!projectId || !rawContent.trim()) {
    reply(ctx, 400, { error: '缺少项目或文档原文' });
    return;
  }
  if (rawContent.length > 200_000) {
    reply(ctx, 400, { error: '文档原文超过 20 万字符，请拆分后导入' });
    return;
  }
  const row = await createImportStructureTask(projectId, ctx.state.user?.id ?? null, {
    name,
    source_file: String(ctx.request.body?.source_file || ''),
    raw_content: rawContent,
    points: Array.isArray(ctx.request.body?.points) ? ctx.request.body.points : [],
  });
  logAudit(ctx.state.user?.display_name || ctx.state.user?.username, 'req_import_structure_async', 'import:preview', `后台结构化任务 #${row.id}（${name || '未命名'}）`);
  ctx.body = { task_id: row.id };
});

router.get('/import-structure/tasks/latest', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const row = await getLatestImportStructureTask(ctx.state.user!.id);
  if (!row) {
    ctx.body = { task: null };
    return;
  }
  ctx.body = {
    task: {
      id: row.id,
      status: row.status,
      error: row.error,
      failures: row.failures_json ? JSON.parse(row.failures_json) : [],
      points: row.status === 'succeeded' && row.result_json ? JSON.parse(row.result_json) : null,
      preview: row.preview_json ? JSON.parse(row.preview_json) : null,
      consumed: Boolean(row.consumed_at),
    },
  };
});

/** 第二步：确认保存（用户核对通过后调用；原文随文档一并保存，不删除） */
router.post('/import-confirm', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const { project_id, name, points } = ctx.request.body || {};
  const projectId = Number(project_id);
  const docName = String(name || '').trim();
  if (!projectId || !docName || !Array.isArray(points)) {
    reply(ctx, 400, { error: '项目、名称与需求点列表必填' });
    return;
  }
  ctx.body = await confirmRequirementImport(ctx.request.body || {}, ctx.state.user);
});

/* ---------- 导出 ---------- */

router.post('/export', async (ctx: AppContext) => {
  const { requirement_id, format } = ctx.request.body || {};
  const exported = await getRequirementExportData(Number(requirement_id));
  if (!exported) {
    reply(ctx, 404, { error: '需求文档不存在' });
    return;
  }
  const { doc, points } = exported;
  const data = points.map((p: any) => ({
    需求标题: p.title,
    需求描述: p.description || '',
    优先级: p.priority,
    分类: p.category || '',
    状态: requirementStatusLabel(p.status),
  }));
  const fmt = ['xlsx', 'yaml', 'csv', 'md', 'docx', 'pdf'].includes(format) ? format : 'xlsx';
  const baseName = `需求_${doc.name}`.replace(/[\\/:*?"<>|]/g, '_');
  if (fmt === 'xlsx') {
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '需求点');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    ctx.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    ctx.set('Content-Disposition', `attachment; filename=${baseName}.xlsx`);
    ctx.body = buf;
  } else if (fmt === 'yaml') {
    ctx.set('Content-Type', 'text/yaml; charset=utf-8');
    ctx.set('Content-Disposition', `attachment; filename=${baseName}.yaml`);
    ctx.body = YAML.stringify({ name: doc.name, version: doc.version || '', points: data });
  } else if (fmt === 'md') {
    const md = [`# ${doc.name}`, doc.version ? `版本：${doc.version}` : '', doc.description || '', ''];
    points.forEach((p, i) => {
      md.push(`## ${i + 1}. ${p.title}`, `- 优先级：${p.priority}${p.category ? `　分类：${p.category}` : ''}　状态：${requirementStatusLabel(p.status)}`, '');
      if (p.description) md.push(p.description, '');
    });
    ctx.set('Content-Type', 'text/markdown; charset=utf-8');
    ctx.set('Content-Disposition', `attachment; filename=${baseName}.md`);
    ctx.body = md.join('\n');
  } else if (fmt === 'docx') {
    const children = [
      new Paragraph({ text: doc.name, heading: HeadingLevel.TITLE }),
      ...(doc.version ? [new Paragraph({ children: [new TextRun({ text: `版本：${doc.version}`, bold: true })] })] : []),
      ...(doc.description ? [new Paragraph(doc.description)] : []),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({ children: ['需求标题', '需求描述', '优先级', '分类', '状态'].map((value) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: value, bold: true })] })] })) }),
          ...data.map((row) => new TableRow({ children: [row['需求标题'], row['需求描述'], row['优先级'], row['分类'], row['状态'].toString()].map((value) => new TableCell({ children: [new Paragraph(String(value || ''))] })) })),
        ],
      }),
    ];
    const buffer = await Packer.toBuffer(new Document({ sections: [{ children }] }));
    ctx.set('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    ctx.set('Content-Disposition', `attachment; filename=${baseName}.docx`);
    ctx.body = buffer;
  } else if (fmt === 'pdf') {
    const pdf = new PDFDocument({ margin: 42, size: 'A4' });
    const chunks: Buffer[] = [];
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    const fontCandidates = [
      process.env.TCM_PDF_FONT,
      'C:\\Windows\\Fonts\\simhei.ttf',
      'C:\\Windows\\Fonts\\msyh.ttc',
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
      '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
    ].filter(Boolean) as string[];
    const fontPath = fontCandidates.find((candidate) => existsSync(candidate));
    if (fontPath) pdf.font(fontPath);
    pdf.fontSize(18).text(doc.name, { align: 'center' });
    if (doc.version) pdf.moveDown(0.35).fontSize(10).text(`版本：${doc.version}`, { align: 'center' });
    if (doc.description) pdf.moveDown(0.7).fontSize(10).text(doc.description);
    pdf.moveDown(1);
    data.forEach((row, index) => {
      if (index > 0) pdf.moveDown(0.7);
      pdf.fontSize(12).text(`${index + 1}. ${row['需求标题']}`);
      pdf.fontSize(9).text(`优先级：${row['优先级']}    分类：${row['分类'] || '-'}    状态：${row['状态']}`);
      if (row['需求描述']) pdf.moveDown(0.2).fontSize(9).text(row['需求描述']);
      pdf.moveDown(0.4).moveTo(42, pdf.y).lineTo(553, pdf.y).strokeColor('#d9d9d9').stroke();
    });
    pdf.end();
    await new Promise<void>((resolve, reject) => { pdf.on('end', resolve); pdf.on('error', reject); });
    ctx.set('Content-Type', 'application/pdf');
    ctx.set('Content-Disposition', `attachment; filename=${baseName}.pdf`);
    ctx.body = Buffer.concat(chunks);
  } else {
    ctx.set('Content-Type', 'text/csv; charset=utf-8');
    ctx.set('Content-Disposition', `attachment; filename=${baseName}.csv`);
    ctx.body = '\uFEFF' + Papa.unparse(data, { header: true });
  }
});


router.get('/:id/mindmap', async (ctx: AppContext) => {
  const mindmap = await getRequirementMindmap(Number(ctx.params.id));
  if (!mindmap) {
    reply(ctx, 404, { error: '需求文档不存在' });
    return;
  }
  ctx.body = mindmap;
});
}
