/** 用例导入的字段映射、单元格清洗与文件解析（纯解析层，不写库）。 */
import * as XLSX from 'xlsx';
import YAML from 'yaml';
import Papa from 'papaparse';
import { cleanImportKey, rawText, toHalfWidth } from '../../../lib/importNormalize.js';

export type ConflictStrategy = 'add' | 'overwrite' | 'skip';
export type RowAction = 'insert' | 'update' | 'skip' | 'invalid';

export interface ImportIssue {
  /** 数据行号（不含表头，从 1 开始） */
  row: number;
  field?: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface ImportRow {
  /** 会话内原始行下标（从 0 开始），行级修正按此定位 */
  index: number;
  values: Record<string, any>;
  raws: Record<string, any>;
  issues: ImportIssue[];
  existing_id: number | null;
  action: RowAction;
}

export interface PipelineStats {
  total: number;
  valid: number;
  error: number;
  warning: number;
  insert: number;
  update: number;
  skip: number;
  duplicate_in_file: number;
  duplicate_in_db: number;
  /** 内容高度相似（标题不同）的行数：只标记不拦截 */
  similar_in_db: number;
  /** 需求点受控匹配结果（映射了需求点列时才有意义） */
  requirement_matched: number;
  requirement_unmatched: number;
}

export interface PipelineResult {
  rows: ImportRow[];
  issues: ImportIssue[];
  stats: PipelineStats;
  modules_to_create: string[];
  unmatched_endpoints: string[];
}

export interface PipelineContext {
  projectId: number;
  conflict: ConflictStrategy;
  mapping: Record<string, string>;
  patches?: Record<string | number, Record<string, any>>;
  moduleHint?: string;
}

export interface ParsedFile {
  format: 'xlsx' | 'xls' | 'csv' | 'yaml' | 'json' | 'xmind';
  rawRows: Record<string, any>[];
  fields: string[];
  errors: { row: number; message: string }[];
  /** 工作表定位说明：读取了哪些表、跳过了哪些表及原因 */
  sheetInfo: string[];
}

export interface CommitOutcome {
  batch_id: number;
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
  total: number;
  /** 项目模块树为空时按需求分类自动创建的模块数 */
  modules_bootstrapped: number;
  /** 本批用例按所属需求点分类回填模块的条数 */
  modules_backfilled: number;
}

export interface UndoOutcome {
  deleted: number;
  restored: number;
  retained: number;
  modules_removed: number;
}

/* ------------------------------------------------------------------ 字段别名 */

const FIELD_ALIASES: Record<string, string> = {
  '用例编号': 'external_id', '用例ID': 'external_id', id: 'external_id', case_id: 'external_id', caseid: 'external_id', 'case id': 'external_id',
  '编号': 'external_id', '用例号': 'external_id', '用例标识': 'external_id', '用例序号': 'external_id', 'caseno': 'external_id', 'case no': 'external_id', no: 'external_id', number: 'external_id',
  '用例标题': 'title', '标题': 'title', '名称': 'title', '用例名称': 'title', '测试名称': 'title', '测试标题': 'title', '用例题目': 'title', '用例名': 'title', '测试用例名称': 'title', '测试用例标题': 'title', '测试用例': 'title', '用例': 'title', '案例名称': 'title', '案例': 'title', '场景名称': 'title', '功能点': 'title', '需求点': 'title', '检查项': 'title', '检查点': 'title', '测试点': 'title', '用例要点': 'title', title: 'title', name: 'title', subject: 'title', 'case title': 'title', 'test title': 'title', 'case_name': 'title', 'testcase': 'title', 'test case': 'title',
  '模块': 'module', '所属模块': 'module', '模块名称': 'module', '模块路径': 'module', '所属功能': 'module', '功能模块': 'module', module: 'module',
  '一级模块': 'module1', '一级分类': 'module1', module1: 'module1', '模块一级': 'module1',
  '二级模块': 'module2', '二级分类': 'module2', module2: 'module2', '模块二级': 'module2',
  '三级模块': 'module3', '三级分类': 'module3', module3: 'module3', '模块三级': 'module3',
  '优先级': 'priority', '用例优先级': 'priority', priority: 'priority', level: 'priority', severity: 'priority',
  '类型': 'type', '用例类型': 'type', '用例种类': 'type', type: 'type', 'case type': 'type',
  '标签': 'tags', tags: 'tags', tag: 'tags', labels: 'tags', label: 'tags', '标记': 'tags', '关键字': 'tags',
  '前置条件': 'precondition', '预置条件': 'precondition', precondition: 'precondition', preconditions: 'precondition',
  '步骤': 'steps', '操作步骤': 'steps', '测试步骤': 'steps', '执行步骤': 'steps', '步骤描述': 'steps', '测试过程': 'steps', steps: 'steps', step: 'steps',
  '预期': 'expected', '预期结果': 'expected', '预期输出': 'expected', '期望结果': 'expected', expected: 'expected', 'expected result': 'expected', expected_result: 'expected',
  '作者': 'author', '负责人': 'author', '编写人': 'author', '创建人': 'author', '设计人': 'author', 'owner': 'author', author: 'author', creator: 'author',
  '状态': 'status', status: 'status', '用例状态': 'status',
  '测试数据': 'test_data', '测试数据输入': 'test_data', '输入数据': 'test_data', test_data: 'test_data', testdata: 'test_data',
  '实际结果': 'actual_result', actual_result: 'actual_result', '实际': 'actual_result', actual: 'actual_result',
  '测试状态': 'test_status', test_status: 'test_status', '执行状态': 'test_status', '执行结果': 'test_status', '结果': 'test_status',
  '测试人': 'tester', '执行人': 'tester', '测试人员': 'tester', tester: 'tester', executor: 'tester',
  '测试时间': 'tested_at', '执行时间': 'tested_at', '测试日期': 'tested_at', '执行日期': 'tested_at', tested_at: 'tested_at',
  '备注': 'remark', '说明': 'remark', '备注信息': 'remark', '补充说明': 'remark', remark: 'remark',
  '用例级别': 'case_level', '级别': 'case_level', '用例等级': 'case_level', '重要程度': 'case_level', case_level: 'case_level',
  '场景': 'scenario', '页面/场景': 'scenario', '使用场景': 'scenario', scenario: 'scenario',
  '设计技术': 'design_tech', '设计方法': 'design_tech', '测试技术': 'design_tech', design_tech: 'design_tech',
  '是否冒烟测试': 'smoke_test', '冒烟测试': 'smoke_test', '是否冒烟': 'smoke_test', '冒烟': 'smoke_test', smoke_test: 'smoke_test',
  '涉及端': 'endpoints', '适用端': 'endpoints', '涉及终端': 'endpoints', '平台': 'endpoints', '终端': 'endpoints', '客户端': 'endpoints', endpoints: 'endpoints', endpoint: 'endpoints', platform: 'endpoints',
  '关联需求点': 'requirement_point', '关联需求': 'requirement_point', '所属需求点': 'requirement_point', '需求点名称': 'requirement_point',
  '需求': 'requirement_point', '需求点编号': 'requirement_point', '测试点编号': 'requirement_point',
};

/** 可写入的用例字段（映射目标白名单）；别名表里其余目标一律视为「忽略该列」 */
export const TARGET_FIELDS = [
  'external_id', 'title', 'module', 'module1', 'module2', 'module3', 'priority', 'type', 'status', 'tags',
  'precondition', 'steps', 'expected', 'author', 'endpoints', 'test_data', 'actual_result', 'test_status',
  'tester', 'tested_at', 'remark', 'case_level', 'scenario', 'design_tech', 'smoke_test', 'requirement_point',
];

export const FIELD_LABELS: Record<string, string> = {
  external_id: '用例编号', title: '标题', module: '模块', module1: '一级模块', module2: '二级模块', module3: '三级模块',
  priority: '优先级', type: '类型', status: '状态', tags: '标签', precondition: '前置条件', steps: '测试步骤',
  expected: '预期结果', author: '负责人', endpoints: '涉及端', test_data: '测试数据', actual_result: '实际结果',
  test_status: '测试状态', tester: '测试人', tested_at: '测试时间', remark: '备注', case_level: '用例级别',
  scenario: '场景', design_tech: '设计技术', smoke_test: '冒烟测试', requirement_point: '关联需求点',
};

/**
 * 语义过宽、只在精确命中时才可信的别名：这些词出现在更长的列名里往往指别的东西
 * （典型是「需求点」被「关联需求点」抢走，导致标题列取到需求编号）。
 */
const EXACT_ONLY_ALIASES = new Set([
  '需求点', '功能点', '测试点', '检查项', '检查点', '用例', '案例', '名称', '编号', 'id', '状态', '类型', '级别', '标签', '场景', '备注', '说明',
]);

/** 需求点列别名（即别名表中目标为 requirement_point 的键）：须先于忽略规则判断，其余「需求XX」列仍忽略 */
const REQUIREMENT_POINT_KEYS = new Set(
  Object.entries(FIELD_ALIASES)
    .filter(([, target]) => target === 'requirement_point')
    .map(([key]) => cleanImportKey(key))
);

/** 显式忽略的列名：与用例字段无关且容易被子串规则误抢（如「需求编号」→ 标题） */
const IGNORED_COLUMNS = new Set([
  '需求编号', '需求名称', '所属需求', '需求描述', '需求状态', '需求优先级',
  '风险等级', '执行层级', '测试方法', '用例描述', '描述', '所属产品', '所属版本', '版本号', '页面', '角色',
]);

/* ------------------------------------------------------------ 列名清洗与匹配 */

function isIgnoredColumn(cleaned: string): boolean {
  if (REQUIREMENT_POINT_KEYS.has(cleaned)) return false;
  if (IGNORED_COLUMNS.has(cleaned)) return true;
  // 「需求XX」类列在用例表里是需求追溯信息，不是用例字段；但「需求点」本身可作为标题列
  return cleaned.startsWith('需求') && cleaned !== '需求点';
}

interface FieldMatch {
  target: string | null;
  /** 3 = 别名精确命中，2 = 别名前缀命中，1 = 别名子串命中，0 = 未命中 */
  confidence: number;
}

/** 单个列名 → 目标字段 + 置信度（不处理「同一目标被多列争抢」的归属问题） */
function matchField(raw: string): FieldMatch {
  const cleaned = cleanImportKey(raw);
  if (!cleaned || isIgnoredColumn(cleaned)) return { target: null, confidence: 0 };
  const exact = FIELD_ALIASES[cleaned] ?? FIELD_ALIASES[rawText(raw)];
  if (exact !== undefined) return { target: TARGET_FIELDS.includes(exact) ? exact : null, confidence: 3 };
  const candidates = Object.entries(FIELD_ALIASES)
    .map(([alias, target]) => ({ cleanedAlias: cleanImportKey(alias), target, pos: cleaned.indexOf(cleanImportKey(alias)) }))
    .filter((entry) => entry.cleanedAlias.length >= 2 && !EXACT_ONLY_ALIASES.has(entry.cleanedAlias) && entry.pos >= 0)
    .sort((a, b) => b.cleanedAlias.length - a.cleanedAlias.length || a.pos - b.pos);
  for (const candidate of candidates) {
    if (candidate.target === 'title' && TITLE_EXCLUDE.test(cleaned)) continue;
    if (!TARGET_FIELDS.includes(candidate.target)) continue;
    return { target: candidate.target, confidence: candidate.pos === 0 ? 2 : 1 };
  }
  return { target: null, confidence: 0 };
}

export function normalizeKey(raw: string): string {
  return matchField(raw).target ?? rawText(raw);
}

/** 判断字段名是否命中别名表（供表头定位与映射 UI 使用） */
export function isKnownField(raw: string): boolean {
  const cleaned = cleanImportKey(raw);
  if (!cleaned || isIgnoredColumn(cleaned)) return false;
  if (FIELD_ALIASES[cleaned] !== undefined || FIELD_ALIASES[rawText(raw)] !== undefined) return true;
  return Object.keys(FIELD_ALIASES).some((alias) => {
    const cleanedAlias = cleanImportKey(alias);
    return cleanedAlias.length >= 2 && !EXACT_ONLY_ALIASES.has(cleanedAlias) && cleaned.includes(cleanedAlias);
  });
}

/**
 * 为文件的列生成映射建议。
 * 同一目标字段只归属一个来源列：按置信度（精确 > 前缀 > 子串）与列序（靠左优先）裁决，
 * 落选的列保持未映射，交由用户在映射面板里手工指定，绝不出现「两列都写标题、后者覆盖前者」。
 */
export function buildMapping(fields: string[]): { source: string; target: string | null }[] {
  const entries = fields.map((field, index) => ({ source: String(field), index, ...matchField(String(field)) }));
  const claimed = new Set<string>();
  const winners = new Map<number, string>();
  for (const entry of [...entries].sort((a, b) => b.confidence - a.confidence || a.index - b.index)) {
    if (!entry.target || claimed.has(entry.target)) continue;
    claimed.add(entry.target);
    winners.set(entry.index, entry.target);
  }
  return entries.map((entry) => ({ source: entry.source, target: winners.get(entry.index) ?? null }));
}

/** 标题列特征关键词与排除词（模糊匹配与标题兜底共用） */
const TITLE_HINT = /标题|用例名|测试名|title|^name$|^名称$|^用例$|^案例$/i;
const TITLE_EXCLUDE = /模块|文件|表名|报告|附件|图片|路径|sheet|作者|负责人|编写|创建|操作|步骤|页面|工作表|工作簿|汇总|矩阵|清单|视图|编号/;

/** 列名精确命中"标题"（xlsx 表头定位判断用，避免「页面名称」「主用例集工作表」等辅助列误判） */
export function isExactTitleColumn(raw: string): boolean {
  const cleaned = cleanImportKey(raw);
  return cleaned === '标题' || FIELD_ALIASES[cleaned] === 'title';
}

/** 从行的列名中找出最像"标题"的列（兜底：别名表未命中时使用） */
export function findTitleColumn(keys: string[]): string | undefined {
  return keys.find((key) => {
    const cleaned = cleanImportKey(key);
    return TITLE_HINT.test(cleaned) && !TITLE_EXCLUDE.test(cleaned) && !TARGET_FIELDS.includes(matchField(key).target ?? '');
  });
}

/** 智能定位表头行：在前 N 行中找字段命中率最高的一行（支持文件头部有说明行/空行/多行表头） */
export function locateHeaderRow(matrix: any[][]): { rowIndex: number; score: number } {
  const maxScan = Math.min(10, matrix.length);
  let best = { rowIndex: -1, score: 0 };
  for (let rowIndex = 0; rowIndex < maxScan; rowIndex++) {
    const cells = (matrix[rowIndex] || []).map((cell) => rawText(cell));
    if (!cells.some(Boolean)) continue;
    let score = 0;
    let titleHit = false;
    let miss = 0;
    for (const cell of cells) {
      if (!cell) continue;
      if (isKnownField(cell)) {
        score += 2;
        if (normalizeKey(cell) === 'title' || /标题|用例名|测试名/.test(cell)) titleHit = true;
      } else {
        miss++;
      }
    }
    if (titleHit) score += 4;
    score -= miss;
    if (score > best.score) best = { rowIndex, score };
  }
  return best;
}

/* -------------------------------------------------------------- 单元格与日期 */

function formatDateTime(date: Date): string {
  if (Number.isNaN(date.getTime())) return '';
  const text = date.toLocaleString('sv-SE').replace('T', ' ');
  return text.endsWith(' 00:00:00') ? text.slice(0, 10) : text;
}

/** 单元格 → 可存文本：日期单元格统一格式化为 YYYY-MM-DD[ HH:mm:ss]，其余保持原值 */
export function cellText(value: any): any {
  if (value instanceof Date) return formatDateTime(value);
  if (value === null || value === undefined) return '';
  return value;
}

/** Excel 日期序列号（以 1899-12-30 为原点）→ UTC 文本，避免本地时区把日期挤到前后一天 */
function formatDateTimeUtc(date: Date): string {
  if (Number.isNaN(date.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
  return time === '00:00:00' ? day : `${day} ${time}`;
}

/**
 * 时间归一化：兼容 Excel 日期序列号、YYYYMMDD、「2024/1/5 10:30」「2024年1月5日」与 ISO 文本。
 * 无法识别时保留原值并返回 ok=false，由管线降级为警告。
 */
export function normalizeDateText(value: any): { text: string; ok: boolean } {
  if (value instanceof Date) return { text: formatDateTime(value), ok: true };
  const raw = rawText(value);
  if (!raw) return { text: '', ok: true };
  // 现代日期落在 5 位序号区间（2000-01-01 ≈ 36526）
  if (/^\d{5}(\.\d+)?$/.test(raw)) {
    return { text: formatDateTimeUtc(new Date(Math.round((Number(raw) - 25569) * 86400000))), ok: true };
  }
  const compact = raw.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return { text: `${compact[1]}-${compact[2]}-${compact[3]}`, ok: true };
  const normalized = toHalfWidth(raw).replace(/[年月]/g, '-').replace(/日/g, ' ').replace(/\//g, '-');
  const matched = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (matched) {
    const [, year, month, day, hour, minute, second] = matched;
    const pad = (part?: string) => String(part ?? '0').padStart(2, '0');
    const date = `${year}-${pad(month)}-${pad(day)}`;
    return { text: hour ? `${date} ${pad(hour)}:${pad(minute)}:${pad(second)}` : date, ok: true };
  }
  const timestamp = Date.parse(raw);
  if (!Number.isNaN(timestamp)) return { text: formatDateTime(new Date(timestamp)), ok: true };
  return { text: raw, ok: false };
}

/* ------------------------------------------------------------------ 值清洗 */

export function splitTags(tags: any): string[] {
  let values: string[];
  if (Array.isArray(tags)) {
    values = tags.map((tag) => String(tag).trim()).filter(Boolean);
  } else if (tags === null || tags === undefined) {
    values = [];
  } else {
    values = String(tags)
      .split(/[,，、;；]/)
      .map((tag) => tag.trim())
      .filter(Boolean);
  }
  return [...new Set(values)].slice(0, 3);
}

export function splitEndpoints(value: any): string[] {
  const values = Array.isArray(value)
    ? value.map((item) => String(item))
    : value === null || value === undefined
      ? []
      : String(value).split(/[、,，;；/|]+/);
  return [...new Set(values.map((item) => item.trim()).filter(Boolean))];
}

const CASE_TYPES = ['功能', '接口', '性能', '兼容', '安全'];

const TYPE_SYNONYMS: Array<[RegExp, string]> = [
  [/接口|api|interface|service/i, '接口'],
  [/性能|performance|stress|load/i, '性能'],
  [/兼容|compat/i, '兼容'],
  [/安全|security|sec\b/i, '安全'],
  [/功能|functional|func/i, '功能'],
];

export function mapTypeDetail(value: any): { value: string; coerced: boolean } {
  const raw = rawText(value);
  if (!raw) return { value: '功能', coerced: false };
  if (CASE_TYPES.includes(raw)) return { value: raw, coerced: false };
  // 关键词命中即视为已识别（「接口测试」→ 接口），只有完全无法判断才回落到默认值并提示
  for (const [pattern, target] of TYPE_SYNONYMS) if (pattern.test(raw)) return { value: target, coerced: false };
  return { value: '功能', coerced: true };
}

const STATUS_SYNONYMS: Array<[RegExp, string]> = [
  [/生效|启用|有效|激活|active|enabled|normal/i, 'active'],
  [/草稿|draft/i, 'draft'],
  [/评审|review/i, 'reviewed'],
  [/停用|退役|废弃|归档|失效|retired|disabled|archived|deprecated/i, 'retired'],
];

export function mapStatusDetail(value: any): { value: string; coerced: boolean } {
  const raw = rawText(value);
  if (!raw) return { value: '', coerced: false };
  if (['active', 'draft', 'reviewed', 'retired'].includes(raw)) return { value: raw, coerced: false };
  // 「生效 / 草稿 / 已评审 / 停用」等中文标签同样算已识别，只有无法判断才回落并提示
  for (const [pattern, target] of STATUS_SYNONYMS) if (pattern.test(raw)) return { value: target, coerced: false };
  return { value: 'active', coerced: true };
}

export function mapPriorityDetail(value: any): { value: string; coerced: boolean } {
  const raw = rawText(value);
  if (!raw) return { value: 'P2', coerced: false };
  const text = toHalfWidth(raw).toUpperCase().replace(/(级|等级)$/, '').trim();
  if (/^P[0-3]$/.test(text)) return { value: text, coerced: false };
  // 裸数字按 1-4 档位约定（1 最高，禅道等平台的规范取值）映射；必须先于直读判断，否则 1/2/3 永远走直读、禅道最高级被静默降级
  if (/^[1-4]$/.test(text)) return { value: `P${Number(text) - 1}`, coerced: false };
  if (text === '0') return { value: 'P0', coerced: false };
  if (/^(高|最高|紧急|重要|CRITICAL|HIGHEST|URGENT|BLOCKER)$/.test(text)) return { value: 'P0', coerced: true };
  if (/^(中|普通|一般|MEDIUM|NORMAL|MIDDLE)$/.test(text)) return { value: 'P2', coerced: true };
  if (/^(低|次要|LOW|MINOR|TRIVIAL)$/.test(text)) return { value: 'P3', coerced: true };
  return { value: 'P2', coerced: true };
}

export function mapPriority(priority: any): string {
  return mapPriorityDetail(priority).value;
}

export function mapSmoke(value: any): string {
  const raw = rawText(value);
  if (/^(是|Y|YES|TRUE|1|√)$/i.test(raw)) return '是';
  if (/^(否|N|NO|FALSE|0|×|X)$/i.test(raw)) return '否';
  return raw;
}

/** 模块路径归一化：全角斜杠/顿号/逗号/竖线统一为 '/'，去空层与相邻重复层 */
export function normalizeModulePath(value: any): string {
  const levels = toHalfWidth(String(value ?? ''))
    .split(/[/\\|、，,;；]+/)
    .map((level) => level.trim())
    .filter(Boolean);
  const deduped: string[] = [];
  for (const level of levels) if (!deduped.length || deduped[deduped.length - 1] !== level) deduped.push(level);
  return deduped.join('/');
}

/* ---------------------------------------------------------------- 文件解析 */

/** 两级表头（纵向合并）补全：表头单元格为空时取上一行同列的分组名 */
export function fillMergedHeaders(headerRow: any[], aboveRow: any[] | undefined): string[] {
  const seen = new Map<string, number>();
  return (headerRow || []).map((cell, index) => {
    let header = rawText(cell);
    if (!header && aboveRow) header = rawText(aboveRow[index]);
    if (!header) return '';
    const count = seen.get(header) ?? 0;
    seen.set(header, count + 1);
    return count === 0 ? header : `${header}(${count + 1})`;
  });
}

export function collectFields(rawRows: Record<string, any>[]): string[] {
  const fields = new Set<string>();
  for (const row of rawRows) {
    for (const key of Object.keys(row || {})) {
      if (key && key !== '__parsed_extra') fields.add(key);
    }
  }
  return [...fields];
}

export function parseXlsx(buffer: Buffer): ParsedFile {
  const errors: { row: number; message: string }[] = [];
  const sheetInfo: string[] = [];
  // cellDates 让日期单元格直接产出 Date，避免读到 45216.5 这类序列号
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const rawRows: Record<string, any>[] = [];
  for (const sheetName of workbook.SheetNames) {
    const matrix = XLSX.utils.sheet_to_json<any[]>(workbook.Sheets[sheetName], { header: 1, defval: '' });
    if (!matrix.length) continue;
    const located = locateHeaderRow(matrix);
    if (located.rowIndex < 0 || located.score < 2) {
      sheetInfo.push(`「${sheetName}」未识别到表头，已跳过`);
      continue;
    }
    const headers = fillMergedHeaders(matrix[located.rowIndex], matrix[located.rowIndex - 1]);
    // 只有含「用例标题」列的 sheet 才视为用例表，多 sheet 工作簿中的辅助表自动跳过
    if (!headers.some((header) => isExactTitleColumn(header))) {
      sheetInfo.push(`「${sheetName}」没有「用例标题」列，已跳过`);
      continue;
    }
    sheetInfo.push(`已读取工作表「${sheetName}」（表头位于第 ${located.rowIndex + 1} 行）`);
    for (const row of matrix.slice(located.rowIndex + 1)) {
      if (!row.some((cell) => String(cell ?? '').trim() !== '')) continue;
      const record: Record<string, any> = {};
      headers.forEach((header, index) => {
        if (header) record[header] = cellText(row[index]);
      });
      rawRows.push(record);
    }
  }
  if (!rawRows.length) {
    errors.push({ row: 0, message: `未在文件中找到用例工作表（需包含「用例标题 / 标题」列）。${sheetInfo.join('；')}` });
  }
  return { format: 'xlsx', rawRows, fields: collectFields(rawRows), errors, sheetInfo };
}

export function parseCsv(buffer: Buffer): ParsedFile {
  const errors: { row: number; message: string }[] = [];
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    // GB18030 覆盖 GBK / GB2312，国内 Excel 导出的 CSV 常用这套编码
    text = new TextDecoder('gb18030').decode(buffer);
  }
  text = text.replace(/^\uFEFF/, '');
  const parsed = Papa.parse<Record<string, any>>(text, { header: true, skipEmptyLines: true });
  errors.push(...mergeParseErrors(parsed.errors));
  const rawRows = parsed.data.filter((row) => row && typeof row === 'object');
  if (!rawRows.length) errors.push({ row: 0, message: 'CSV 中没有解析到数据行' });
  return { format: 'csv', rawRows, fields: collectFields(rawRows), errors, sheetInfo: [] };
}

/**
 * papaparse 的逐行解析错误按消息去重合并（禅道导出的 CSV 常见整文件同质的
 * 「Too many fields」——数据行比表头多一列且值全空，多出的列会被自动丢弃，
 * 数据完整无损）。同质错误合并为一条带行数的说明，避免上百条刷屏。
 */
function mergeParseErrors(parseErrors: Papa.ParseError[]): { row: number; message: string }[] {
  const byMessage = new Map<string, { row: number; count: number }>();
  for (const error of parseErrors) {
    const existing = byMessage.get(error.message);
    if (existing) existing.count += 1;
    else byMessage.set(error.message, { row: (error.row ?? 0) + 1, count: 1 });
  }
  const FIELDS_MISMATCH = /^(Too many fields|Too few fields): expected (\d+) fields? but parsed (\d+)$/;
  return [...byMessage].map(([message, { row, count }]) => {
    const repeated = count > 1 ? `共 ${count} 行同此` : '';
    const match = message.match(FIELDS_MISMATCH);
    if (!match) return { row, message: repeated ? `${message}（${repeated}）` : message };
    const [, kind, expected, actual] = match;
    const detail = Number(actual) > Number(expected) ? '多出的列将被忽略' : '缺失的列按空值处理';
    return { row, message: `${kind}（表头 ${expected} 列，数据行 ${actual} 列，${detail}）${repeated ? `：${repeated}` : ''}` };
  });
}

/** YAML / JSON 顶层结构归一：数组、{cases|testcases|data|items: [...]}、或以对象为值的映射 */
function listFromStructured(data: any): { list: Record<string, any>[]; error?: string } {
  const isRecord = (item: any) => item && typeof item === 'object';
  if (Array.isArray(data)) return { list: data.filter(isRecord) };
  if (isRecord(data)) {
    for (const key of ['cases', 'testcases', 'data', 'items']) {
      if (Array.isArray(data[key])) return { list: data[key].filter(isRecord) };
    }
    return { list: Object.values(data).filter(isRecord) as Record<string, any>[] };
  }
  return { list: [], error: '顶层结构须为数组或 cases 字段' };
}

export function parseYaml(text: string): ParsedFile {
  try {
    return fileFromStructured('yaml', YAML.parse(text.replace(/^\uFEFF/, '')));
  } catch (error: any) {
    return fileFromStructured('yaml', null, `YAML 解析失败: ${error.message}`);
  }
}

export function parseJson(text: string): ParsedFile {
  try {
    return fileFromStructured('json', JSON.parse(text.replace(/^\uFEFF/, '')));
  } catch (error: any) {
    return fileFromStructured('json', null, `JSON 解析失败: ${error.message}`);
  }
}

/** YAML / JSON 共用的收尾：结构化数据 → 用例行，并统一「空数据 / 结构错误」的提示 */
function fileFromStructured(format: ParsedFile['format'], data: any, parseError?: string): ParsedFile {
  if (parseError) return { format, rawRows: [], fields: [], errors: [{ row: 0, message: parseError }], sheetInfo: [] };
  const { list, error } = listFromStructured(data);
  const errors = error
    ? [{ row: 0, message: error }]
    : list.length
      ? []
      : [{ row: 0, message: `${format.toUpperCase()} 中没有解析到用例数据` }];
  return { format, rawRows: list, fields: collectFields(list), errors, sheetInfo: [] };
}

export function parseFile(filename: string, buffer: Buffer): ParsedFile {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.xlsm')) return parseXlsx(buffer);
  if (lower.endsWith('.csv')) return parseCsv(buffer);
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return parseYaml(buffer.toString('utf-8'));
  if (lower.endsWith('.json')) return parseJson(buffer.toString('utf-8'));
  if (lower.endsWith('.xmind')) {
    // 防御契约（有单测覆盖文案）：正常链路 xmind 由路由层 isXmind 先行分派到 parseXmindBuffer
    // （异步 yauzl 读流），同步 parseFile 直接收 .xmind 时不静默产出空数据，而是给出明确指引
    return {
      format: 'xmind',
      rawRows: [],
      fields: [],
      errors: [{ row: 0, message: 'xmind 文件请通过解析接口上传（同步入口不支持）' }],
      sheetInfo: [],
    };
  }
  return {
    format: 'csv',
    rawRows: [],
    fields: [],
    errors: [{ row: 0, message: `不支持的文件格式: ${filename}（支持 xlsx / xls / xlsm / csv / yaml / json / xmind）` }],
    sheetInfo: [],
  };
}

/* -------------------------------------------------------------------- 模块 */

