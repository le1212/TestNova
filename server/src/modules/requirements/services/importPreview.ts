/** 需求导入文件解析：xlsx / yaml / csv / markdown → 待确认需求点预览（不落库）。 */
import * as XLSX from 'xlsx';
import YAML from 'yaml';
import {
  fixFilename,
  normalizePointKey,
  parseMarkdownRequirements,
  parseRequirementCsv,
  type RequirementPointImport,
} from './import.js';
import { applyRequirementOutline } from './outline.js';

export interface RequirementImportPreviewInput {
  buffer: Buffer;
  originalName: string;
  name?: unknown;
}

export type RequirementImportPreviewResult =
  | { ok: true; body: { name: string; source_file: string; points: RequirementPointImport[]; raw_content: string; extract_mode: string; errors: string[]; outline_notes: string[] } }
  | { ok: false; body: { error: string; errors: string[] } };

export function buildRequirementImportPreview(input: RequirementImportPreviewInput): RequirementImportPreviewResult {
  const originalName = input.originalName;
  const docName = String(input.name || '').trim() || fixFilename(originalName).replace(/\.(xlsx|xls|yaml|yml|csv|md)$/i, '');
  const lower = originalName.toLowerCase();
  const buf = input.buffer;
  let points: RequirementPointImport[] = [];
  let errors: string[] = [];
  /** 原文整理提示（非错误）：告知用户原文被自动补齐了章节标题 */
  const outlineNotes: string[] = [];
  let rawContent = '';
  let extractMode = 'rule';

  try {
    if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
      const wb = XLSX.read(buf, { type: 'buffer' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const matrix = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' });
      // 找表头行（含 标题/需求 等）
      let headerRow = -1;
      for (let i = 0; i < Math.min(10, matrix.length); i++) {
        const cells = matrix[i].map((c: any) => String(c ?? '').trim());
        if (cells.some((c: string) => /标题|需求点|需求标题/.test(c))) {
          headerRow = i;
          break;
        }
      }
      if (headerRow < 0) {
        errors.push('未识别到表头行（需包含「需求标题/标题」列）');
      } else {
        const headers = matrix[headerRow].map((c: any) => String(c ?? '').trim());
        for (const row of matrix.slice(headerRow + 1)) {
          if (!row.some((c: any) => String(c ?? '').trim() !== '')) continue;
          const obj: Record<string, any> = {};
          headers.forEach((h, i) => {
            if (h) obj[h] = row[i] ?? '';
          });
          const p: any = {};
          for (const [k, v] of Object.entries(obj)) {
            if (v === null || v === undefined || String(v).trim() === '') continue;
            p[normalizePointKey(k)] = v;
          }
          if (p.title) {
            points.push({ title: String(p.title), description: String(p.description || ''), priority: String(p.priority || 'P2'), category: String(p.category || ''), code: String(p.code || '').trim() });
          }
        }
      }
    } else if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
      const data = YAML.parse(buf.toString('utf-8').replace(/^\uFEFF/, ''));
      let list: any[] = [];
      if (Array.isArray(data)) list = data;
      else if (data?.points && Array.isArray(data.points)) list = data.points;
      else if (data?.requirements && Array.isArray(data.requirements)) list = data.requirements;
      for (const it of list) {
        if (!it || typeof it !== 'object') continue;
        const title = String(it.title || it['需求标题'] || it['标题'] || it.name || '').trim();
        if (title) {
          points.push({
            title,
            description: String(it.description || it.desc || it['需求描述'] || ''),
            priority: String(it.priority || 'P2'),
            category: String(it.category || ''),
            code: String(it.code || it['需求编号'] || it['需求点编号'] || it['测试点编号'] || it['编号'] || '').trim(),
          });
        }
      }
    } else if (lower.endsWith('.csv')) {
      const result = parseRequirementCsv(buf);
      points = result.points;
      errors.push(...result.errors);
    } else if (lower.endsWith('.md') || lower.endsWith('.txt')) {
      const text = buf.toString('utf-8').replace(/^\uFEFF/, '');
      // 纯文本多半只有「一、」「1.1」编号：先按规则整理出章节，规则解析才能按章节结构提取需求点
      const outline = applyRequirementOutline(text);
      rawContent = outline.text;
      if (outline.inserted) outlineNotes.push(`已自动整理 ${outline.inserted} 个章节标题`);
      points.push(...parseMarkdownRequirements(rawContent));
      extractMode = 'structured';
      if (!points.length) {
        errors.push('未识别到需求结构：原文既没有可用的标题行也没有编号，请使用二级标题表示模块、三级标题表示功能需求，或改用 xlsx / yaml 模板导入');
      }
    } else {
      errors.push(`不支持的文件格式: ${originalName}`);
    }
  } catch (e: any) {
    errors.push(`解析失败: ${e.message}`);
  }

  if (!points.length) {
    // errors 全量返回：只报首条会让用户逐轮试错，一次看到全部解析问题
    return {
      ok: false,
      body: { error: errors.length ? errors[0] : '未解析到任何需求点', errors: errors.length ? errors : ['未解析到任何需求点'] },
    };
  }

  return {
    ok: true,
    body: {
      name: docName,
      source_file: fixFilename(originalName),
      points,
      raw_content: rawContent,
      extract_mode: extractMode,
      errors,
      outline_notes: outlineNotes,
    },
  };
}
