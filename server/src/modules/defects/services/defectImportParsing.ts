/** 缺陷导入词表、列匹配、单元格解析与文件解析。 */
import * as XLSX from 'xlsx';
import YAML from 'yaml';
import {
  cellText, collectFields, fillMergedHeaders, locateHeaderRow,
  parseCsv,
  type ParsedFile,
} from '../../cases/index.js';
import { cleanImportKey, rawText, toHalfWidth } from '../../../lib/importNormalize.js';

/* -------------------------------------------------------------- 缺陷字段词表 */

/** 可写入的缺陷字段（映射目标白名单） */
export const DEFECT_TARGET_FIELDS = [
  'external_no', 'title', 'description', 'module', 'severity', 'priority', 'type', 'status',
  'resolution_type', 'steps', 'expected', 'actual', 'precondition', 'test_data', 'remark',
  'environment', 'os', 'browser', 'device', 'build_version', 'assignee', 'reporter',
  'found_version', 'fixed_version', 'target_fix_date', 'labels',
] as const;

export const DEFECT_FIELD_LABELS: Record<string, string> = {
  external_no: '缺陷编号', title: '缺陷标题', description: '问题描述', module: '所属模块',
  severity: '严重程度', priority: '优先级', type: '缺陷类型', status: '缺陷状态',
  resolution_type: '解决方案', steps: '重现步骤', expected: '预期结果', actual: '实际结果',
  precondition: '前置条件', test_data: '测试数据', remark: '备注', environment: '环境地址',
  os: '操作系统', browser: '浏览器/客户端', device: '设备', build_version: '构建版本',
  assignee: '当前指派给', reporter: '由谁创建', found_version: '影响版本',
  fixed_version: '解决版本', target_fix_date: '计划修复日期', labels: '标签',
};

/**
 * 缺陷字段别名表：覆盖禅道导出列名与本系统叫法。
 * 语义过宽的词（标题/状态/类型等）与用例导入一致走精确命中，避免「模块标题」这类列被误抢。
 */
const DEFECT_FIELD_ALIASES: Record<string, string> = {
  '缺陷编号': 'external_no', '缺陷ID': 'external_no', 'bug编号': 'external_no',
  'bugid': 'external_no', '缺陷id': 'external_no', 'id': 'external_no',
  '缺陷标题': 'title', '标题': 'title', 'bug标题': 'title', '缺陷名称': 'title', '问题标题': 'title', '缺陷题目': 'title',
  '问题描述': 'description', '缺陷描述': 'description', '描述': 'description', '缺陷内容': 'description',
  '所属模块': 'module', '模块': 'module', '模块路径': 'module', '缺陷模块': 'module',
  '严重程度': 'severity', '严重级别': 'severity', '级别': 'severity', '严重性': 'severity',
  '优先级': 'priority', '处理优先级': 'priority',
  '缺陷类型': 'type', '类型': 'type', 'bug类型': 'type',
  '缺陷状态': 'status', '状态': 'status', '当前状态': 'status', 'bug状态': 'status',
  '解决方案': 'resolution_type', '解决方式': 'resolution_type', '处理方案': 'resolution_type',
  '重现步骤': 'steps', '复现步骤': 'steps', '操作步骤': 'steps', '步骤': 'steps', '重现路径': 'steps',
  '预期结果': 'expected', '期望结果': 'expected', '预期': 'expected',
  '实际结果': 'actual', '实际表现': 'actual',
  '前置条件': 'precondition', '预置条件': 'precondition',
  '测试数据': 'test_data', '输入数据': 'test_data',
  '备注': 'remark', '说明': 'remark', '补充说明': 'remark',
  '环境地址': 'environment', '测试环境': 'environment', '环境': 'environment',
  '操作系统': 'os', '系统': 'os',
  '浏览器': 'browser', '浏览器/客户端': 'browser', '客户端': 'browser',
  '设备': 'device', '终端设备': 'device',
  '构建版本': 'build_version', '版本号': 'build_version', '代码版本': 'build_version',
  '当前指派': 'assignee', '指派给': 'assignee', '当前指派给': 'assignee', '负责人': 'assignee', '处理人': 'assignee', '解决者': 'assignee',
  '由谁创建': 'reporter', '创建者': 'reporter', '报告人': 'reporter', '创建人': 'reporter', '提出人': 'reporter', '反馈者': 'reporter',
  '影响版本': 'found_version', '发现版本': 'found_version',
  '解决版本': 'fixed_version',
  '计划修复日期': 'target_fix_date', '计划修复时间': 'target_fix_date', '期望修复日期': 'target_fix_date', '截止日期': 'target_fix_date',
  '标签': 'labels', '关键字': 'labels', '关键词': 'labels', '标记': 'labels',
};

/** 语义过宽、只在精确命中时才可信的别名（与用例导入同纪律；只列别名表里真实存在的键） */
const DEFECT_EXACT_ONLY = new Set(['标题', '状态', '类型', '级别', '描述', '说明', '备注', '环境', '模块', 'id', '系统', '设备', '步骤']);

/** 显式忽略的列名：禅道导出里与本域无关的列 */
const DEFECT_IGNORED_COLUMNS = new Set(['所属产品', '所属迭代', '所属计划', '所属项目', '产品', '项目', '迭代', '计划', '需求', '任务', '用例', '附件', '图片', '最后处理时间', '激活次数', '关闭时间', '确认时间', '验证时间', '由谁关闭', '由谁解决', '解决日期', '拒绝原因', '重复缺陷', '所属执行', '相关需求', '相关任务', '相关bug', '相关用例', '重复bug', '是否确认', '抄送给', '创建日期', '指派日期', '关闭日期', '最后修改者', '修改日期', '通知邮箱']);

/* ------------------------------------------------------------ 枚举词表归一 */

const SEVERITY_VALUES = ['critical', 'high', 'medium', 'low'] as const;
/** 禅道 1-4 档（1 最高）与本系统 critical>high>medium>low 对齐 */
const SEVERITY_SYNONYMS: Array<[RegExp, string]> = [
  [/致命|崩溃|宕机|死机|阻塞|blocker|critical|fatal|crash/i, 'critical'],
  // 裸「重要」不进 high 模式：「不重要」等否定词会被误判，档位词以「严重/高」为准
  [/严重|很高|高|major|high|urgent/i, 'high'],
  [/一般|普通|中等|medium|normal/i, 'medium'],
  [/轻微|次要|建议|低|low|trivial|suggestion|cosmetic/i, 'low'],
];

const STATUS_VALUES = ['new', 'pending_confirmation', 'acknowledged', 'in_progress', 'deferred', 'resolved', 'pending_verification', 'closed', 'reopened'] as const;
const STATUS_SYNONYMS: Array<[RegExp, string]> = [
  [/新建|新开|激活|active|new|open/i, 'new'],
  [/待确认|待激活|pending.?confirmation/i, 'pending_confirmation'],
  [/已确认|确认|acknowledged|confirmed/i, 'acknowledged'],
  [/处理中|修复中|解决中|in.?progress|fixing/i, 'in_progress'],
  [/延期|延后|暂缓|deferred|postponed/i, 'deferred'],
  [/已解决|已修复|已修正|resolved|fixed/i, 'resolved'],
  [/待验证|等验证|验证中|pending.?verification/i, 'pending_verification'],
  [/已关闭|关闭|closed|closed.?by/i, 'closed'],
  [/重新打开|重开|再次打开|reopened|reopen/i, 'reopened'],
];

const TYPE_VALUES = ['functional', 'ui', 'performance', 'security', 'compatibility', 'data', 'other'] as const;
const TYPE_SYNONYMS: Array<[RegExp, string]> = [
  [/界面|界面优化|ui|interface|visual/i, 'ui'],
  [/性能|performance|stress|load/i, 'performance'],
  [/安全|security|sec\b/i, 'security'],
  [/兼容|compat/i, 'compatibility'],
  [/数据|data consistency|数据一致/i, 'data'],
  // 禅道原生类型：代码错误/编码错误/设计缺陷/配置问题都是功能实现问题，归 functional
  [/代码错误|编码错误|设计缺陷|配置问题|功能|functional|func|logic/i, 'functional'],
  [/其他|其它|other/i, 'other'],
];

const RESOLUTION_VALUES = ['fixed', 'duplicate', 'invalid', 'external_cause', 'cannot_reproduce', 'as_designed', 'postponed', 'wont_fix'] as const;
const RESOLUTION_SYNONYMS: Array<[RegExp, string]> = [
  // 「设计如此」必须在 fixed 之前判断：fixed 模式里的宽泛「修复」不能吞掉它
  [/设计如此|按设计|as.?design/i, 'as_designed'],
  // 禅道「已解决/已修复」由「解决/修复」子串覆盖，都是解决方案列的常规取值，不是无法识别值
  [/修复|已修正|解决|resolved|fixed/i, 'fixed'],
  // 「重复」子串覆盖禅道「重复Bug / 重复缺陷 / 重复问题」等全部写法
  [/重复|duplicate|dup\b/i, 'duplicate'],
  [/无效|不是缺陷|非缺陷|invalid|not.?a.?bug/i, 'invalid'],
  [/外部原因|外部|第三方|external|third.?party/i, 'external_cause'],
  [/无法重现|不能重现|不复现|无法复现|cannot.?reproduce|not.?repro/i, 'cannot_reproduce'],
  [/延期处理|延期|延后|postponed|deferred/i, 'postponed'],
  [/不予解决|不做|wont.?fix|won.?t.?fix/i, 'wont_fix'],
];

function mapEnum(value: any, synonyms: Array<[RegExp, string]>, values: readonly string[], fallback: string): { value: string; coerced: boolean } {
  const raw = rawText(value);
  if (!raw) return { value: fallback, coerced: false };
  if ((values as readonly string[]).includes(raw)) return { value: raw, coerced: false };
  for (const [pattern, target] of synonyms) if (pattern.test(raw)) return { value: target, coerced: false };
  return { value: fallback, coerced: true };
}

export function mapDefectSeverity(value: any): { value: string; coerced: boolean } {
  const raw = rawText(value);
  if (!raw) return { value: 'medium', coerced: false };
  const normalized = toHalfWidth(raw).toLowerCase().replace(/(级|等级|程度)$/, '').trim();
  if ((SEVERITY_VALUES as readonly string[]).includes(normalized)) return { value: normalized, coerced: false };
  // 禅道 1-4 档（1 最高）是禅道导出的规范取值，不是无法识别值（不告警）；中文数字档位同理
  if (/^[1-4]$/.test(normalized)) return { value: SEVERITY_VALUES[Number(normalized) - 1], coerced: false };
  const cnLevel: Record<string, string> = { '一': 'critical', '二': 'high', '三': 'medium', '四': 'low' };
  if (cnLevel[normalized]) return { value: cnLevel[normalized], coerced: false };
  return mapEnum(raw, SEVERITY_SYNONYMS, SEVERITY_VALUES, 'medium');
}

export function mapDefectStatus(value: any): { value: string; coerced: boolean } {
  return mapEnum(value, STATUS_SYNONYMS, STATUS_VALUES, 'new');
}

export function mapDefectType(value: any): { value: string; coerced: boolean } {
  return mapEnum(value, TYPE_SYNONYMS, TYPE_VALUES, 'functional');
}

export function mapDefectResolution(value: any): { value: string; coerced: boolean } {
  const raw = rawText(value);
  // 未识别的解决方案按「无效」口径留空（区别于其它枚举的默认值），coerced 提示用户修正
  return raw ? (mapEnum(raw, RESOLUTION_SYNONYMS, RESOLUTION_VALUES, '') as { value: string; coerced: boolean }) : { value: '', coerced: false };
}

/** 行首编号（1. / （1） / 第1步 / 步骤1:）与「结果/备注」字段行的识别模式 */
const STEP_HEAD_PATTERN = /^\s*(?:\d{1,2}[.、)）]|[（(]\d{1,2}[)）]|第\s*\d+\s*步[：:.、]?|步骤\s*\d+\s*[：:.、]?)\s*/;
const STEP_FIELD_PATTERN = /^\s*(?:结果|预期结果|实际结果|备注|说明)\s*[：:]/;
/** 禅道段落内的「 - 」子段（前置条件/入口/代码位置…）：无换行分隔时靠它切分 */
const ZEN_TAO_SUBSEGMENT = /\s+-\s+(?=[^\s])/;

/**
 * 禅道「重现步骤」分段文本解析：识别「步骤/结果/备注」式键值段落
 * （禅道导出的 xlsx 里是 "1.步骤文字\n结果：xxx\n备注：yyy" 逐条重复的格式），
 * 提取每步操作文字为步骤数组；无编号的普通多行文本按行拆步。
 * 禅道 CSV 导出常把多个「- 子段」挤在同一行（如 "- 前置条件：…- 入口：…- 复现步骤：…"），
 * 先按子段标记（" - " 前有空格的连字符）切分为独立段落再解析，保住每段的换行边界。
 */
export function parseReproSteps(value: any): string[] {
  if (Array.isArray(value)) return value.map((step) => rawText(step)).filter(Boolean);
  const text = String(value ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  // 段内子段切分：同一行里出现「 - 」+ 非空白开头（禅道导出的段落连接形态）时拆为多行，
  // 编号列表（"  1. …"）内部不含 " - " 连接形态，不受影响；已含换行的文本切分后行序不变。
  const normalized = text.split('\n').map((line) => line.trim() ? line.replace(ZEN_TAO_SUBSEGMENT, '\n- ').replace(/\n{2,}/g, '\n') : line).join('\n');
  const stepLines = normalized.split('\n');
  // 无编号且无「结果/备注」字段的纯多行文本 → 普通编辑器逐行步骤，直接按行拆
  if (!stepLines.some((line) => STEP_HEAD_PATTERN.test(line) || STEP_FIELD_PATTERN.test(line))) {
    return stepLines.map((line) => line.trim()).filter(Boolean);
  }
  const steps: string[] = [];
  let current = '';
  for (const line of stepLines) {
    if (STEP_HEAD_PATTERN.test(line)) {
      if (current) steps.push(current.trim());
      current = line.replace(STEP_HEAD_PATTERN, '');
    } else if (STEP_FIELD_PATTERN.test(line)) {
      // 结果/备注子行保留在当前步骤尾部（用「；」衔接），不独立成步
      current = current ? `${current}；${line.trim()}` : line.trim();
    } else if (line.trim()) {
      current = current ? `${current}\n${line.trim()}` : line.trim();
    }
  }
  if (current) steps.push(current.trim());
  return steps;
}

/* ------------------------------------------------------------ 列名匹配与解析 */

function isIgnoredDefectColumn(cleaned: string): boolean {
  return DEFECT_IGNORED_COLUMNS.has(cleaned);
}

function matchDefectField(raw: string): { target: string | null; confidence: number } {
  const cleaned = cleanImportKey(raw);
  if (!cleaned || isIgnoredDefectColumn(cleaned)) return { target: null, confidence: 0 };
  const exact = DEFECT_FIELD_ALIASES[cleaned] ?? DEFECT_FIELD_ALIASES[toHalfWidth(rawText(raw)).toLowerCase().replace(/[\s\-_]+/g, '')];
  if (exact !== undefined && (DEFECT_TARGET_FIELDS as readonly string[]).includes(exact)) return { target: exact, confidence: 3 };
  const candidates = Object.entries(DEFECT_FIELD_ALIASES)
    .map(([alias, target]) => ({ cleanedAlias: cleanImportKey(alias), target, pos: cleaned.indexOf(cleanImportKey(alias)) }))
    .filter((entry) => entry.cleanedAlias.length >= 2 && !DEFECT_EXACT_ONLY.has(entry.cleanedAlias) && entry.pos >= 0)
    .sort((a, b) => b.cleanedAlias.length - a.cleanedAlias.length || a.pos - b.pos);
  for (const candidate of candidates) {
    if (!(DEFECT_TARGET_FIELDS as readonly string[]).includes(candidate.target)) continue;
    return { target: candidate.target, confidence: candidate.pos === 0 ? 2 : 1 };
  }
  return { target: null, confidence: 0 };
}

/** 为文件的列生成缺陷映射建议：同一目标只归属一列（置信度 > 列序裁决，与用例导入同纪律） */
export function buildDefectMapping(fields: string[]): { source: string; target: string | null }[] {
  const entries = fields.map((field, index) => ({ source: String(field), index, ...matchDefectField(String(field)) }));
  const claimed = new Set<string>();
  const winners = new Map<number, string>();
  for (const entry of [...entries].sort((a, b) => b.confidence - a.confidence || a.index - b.index)) {
    if (!entry.target || claimed.has(entry.target)) continue;
    claimed.add(entry.target);
    winners.set(entry.index, entry.target);
  }
  return entries.map((entry) => ({ source: entry.source, target: winners.get(entry.index) ?? null }));
}

export function isKnownDefectField(raw: string): boolean {
  const cleaned = cleanImportKey(raw);
  if (!cleaned || isIgnoredDefectColumn(cleaned)) return false;
  if (DEFECT_FIELD_ALIASES[cleaned] !== undefined) return true;
  return Object.keys(DEFECT_FIELD_ALIASES).some((alias) => {
    const cleanedAlias = cleanImportKey(alias);
    return cleanedAlias.length >= 2 && !DEFECT_EXACT_ONLY.has(cleanedAlias) && cleaned.includes(cleanedAlias);
  });
}

/** 缺陷工作表识别：含「缺陷标题 / 标题」列即视为缺陷表 */
function isExactDefectTitleColumn(raw: string): boolean {
  const cleaned = cleanImportKey(raw);
  return cleaned === '标题' || cleaned === '缺陷标题' || DEFECT_FIELD_ALIASES[cleaned] === 'title';
}

/** 缺陷版 xlsx 解析：与用例版同构（表头定位 / 合并表头补全 / 多 sheet），缺陷表按标题列识别 */
function parseDefectXlsx(buffer: Buffer): ParsedFile {
  const errors: { row: number; message: string }[] = [];
  const sheetInfo: string[] = [];
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const rawRows: Record<string, any>[] = [];
  for (const sheetName of workbook.SheetNames) {
    const matrix = XLSX.utils.sheet_to_json<any[]>(workbook.Sheets[sheetName], { header: 1, defval: '' });
    if (!matrix.length) continue;
    const located = locateHeaderRow(matrix);
    const headerHit = located.rowIndex >= 0 && (matrix[located.rowIndex] || []).some((cell) => isKnownDefectField(rawText(cell)));
    if (located.rowIndex < 0 || (!headerHit && located.score < 2)) {
      sheetInfo.push(`「${sheetName}」未识别到表头，已跳过`);
      continue;
    }
    const headers = fillMergedHeaders(matrix[located.rowIndex], matrix[located.rowIndex - 1]);
    if (!headers.some((header) => isExactDefectTitleColumn(header))) {
      sheetInfo.push(`「${sheetName}」没有「缺陷标题」列，已跳过`);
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
    errors.push({ row: 0, message: `未在文件中找到缺陷工作表（需包含「缺陷标题 / 标题」列）。${sheetInfo.join('；')}` });
  }
  return { format: 'xlsx', rawRows, fields: collectFields(rawRows), errors, sheetInfo };
}

/** 缺陷版 YAML/JSON 解析：顶层结构归一同用例版，容器键兼容 defects/bugs */
function defectFileFromStructured(format: ParsedFile['format'], data: any, parseError?: string): ParsedFile {
  if (parseError) return { format, rawRows: [], fields: [], errors: [{ row: 0, message: parseError }], sheetInfo: [] };
  const isRecord = (item: any) => item && typeof item === 'object';
  let list: Record<string, any>[] = [];
  if (Array.isArray(data)) list = data.filter(isRecord);
  else if (isRecord(data)) {
    for (const key of ['defects', 'bugs', 'data', 'items']) {
      if (Array.isArray(data[key])) { list = data[key].filter(isRecord); break; }
    }
  }
  const errors = list.length ? [] : [{ row: 0, message: `${format.toUpperCase()} 中没有解析到缺陷数据` }];
  return { format, rawRows: list, fields: collectFields(list), errors, sheetInfo: [] };
}

function parseDefectYaml(text: string): ParsedFile {
  try {
    return defectFileFromStructured('yaml', YAML.parse(text.replace(/^\uFEFF/, '')));
  } catch (error: any) {
    return defectFileFromStructured('yaml', null, `YAML 解析失败: ${error.message}`);
  }
}

function parseDefectJson(text: string): ParsedFile {
  try {
    return defectFileFromStructured('json', JSON.parse(text.replace(/^\uFEFF/, '')));
  } catch (error: any) {
    return defectFileFromStructured('json', null, `JSON 解析失败: ${error.message}`);
  }
}

/** CSV 编码探测/BOM 处理与用例版完全一致，直接复用；缺陷差异只在 xlsx 工作表识别 */
export function parseDefectFile(filename: string, buffer: Buffer): ParsedFile {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.xlsm')) return parseDefectXlsx(buffer);
  if (lower.endsWith('.csv')) return parseCsv(buffer);
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return parseDefectYaml(buffer.toString('utf-8'));
  if (lower.endsWith('.json')) return parseDefectJson(buffer.toString('utf-8'));
  return {
    format: 'csv',
    rawRows: [],
    fields: [],
    errors: [{ row: 0, message: `不支持的文件格式: ${filename}（支持 xlsx / xls / xlsm / csv / yaml / json）` }],
    sheetInfo: [],
  };
}

