/** 导入导出文件生成：模板下载、问题报告与用例导出（xlsx/yaml/csv）。 */
import * as XLSX from 'xlsx';
import YAML from 'yaml';
import Papa from 'papaparse';
import { join } from 'node:path';
import { asyncDb, DATA_DIR } from '../db.js';
import { ApiError } from '../errors.js';
import { FIELD_LABELS, listAllCases, runPipeline } from '../modules/cases/index.js';
import { DEFECT_FIELD_LABELS, loadDefectDbContext, runDefectPipeline } from '../modules/defects/index.js';
import { buildImportPipelineContext, MAX_PREVIEW_ROWS } from './importRoutes.js';
import type { ImportSessionRow } from '../repositories/importRoutes.js';
import {
  findLatestRoundIdForVersion,
  findVersionForImport,
  listImportCaseEndpointNames,
  listLatestExecRecordsForRound,
} from '../repositories/importRoutes.js';

export interface GeneratedFile {
  filename: string;
  contentType: string;
  body: Buffer | string;
}

const CASE_TEMPLATE_SAMPLE = [
  {
    用例编号: '',
    用例标题: '正常登录流程',
    所属模块: '登录/账号密码登录',
    涉及端: '用户端、员工端',
    优先级: 'P0',
    类型: '功能',
    标签: '核心流程,冒烟',
    前置条件: '已注册有效账号',
    测试步骤: '1. 打开登录页\n2. 输入正确账号密码\n3. 点击登录',
    预期结果: '登录成功，跳转首页',
    负责人: '张三',
    状态: '生效',
  },
  {
    用例编号: 'PROJECT-LOGIN-000002',
    用例标题: '登录-密码错误',
    所属模块: '登录/账号密码登录',
    涉及端: '',
    优先级: 'P1',
    类型: '功能',
    标签: '异常场景',
    前置条件: '',
    测试步骤: '1. 打开登录页\n2. 输入正确账号、错误密码\n3. 点击登录',
    预期结果: '提示"密码错误"，停留在登录页',
    负责人: '张三',
    状态: '生效',
  },
];

const CASE_TEMPLATE_GUIDE = [
  { 字段: '用例标题', 是否必填: '必填', 填写规范: '一句话描述验证点；缺失则该行不会导入', 备注: '列名支持「标题 / 用例名 / 测试名称」等常见叫法' },
  { 字段: '用例编号', 是否必填: '选填', 填写规范: '留空由系统按「项目-模块-序号」自动生成', 备注: '填写时用于覆盖导入时的唯一匹配' },
  { 字段: '所属模块', 是否必填: '选填', 填写规范: '用 / 表示层级，如 登录/账号密码登录；也可拆成 一级模块/二级模块/三级模块 三列', 备注: '不存在的模块会自动创建' },
  { 字段: '优先级', 是否必填: '选填', 填写规范: 'P0 / P1 / P2 / P3，或 高 / 中 / 低', 备注: '无法识别时按 P2 导入并给出警告' },
  { 字段: '类型', 是否必填: '选填', 填写规范: '功能 / 接口 / 性能 / 兼容 / 安全', 备注: '留空按「功能」导入' },
  { 字段: '状态', 是否必填: '选填', 填写规范: '生效 / 草稿 / 已评审 / 停用', 备注: '留空按「生效」导入' },
  { 字段: '标签', 是否必填: '选填', 填写规范: '多个标签用逗号分隔，最多保留 3 个', 备注: '' },
  { 字段: '测试步骤', 是否必填: '选填', 填写规范: '一行一步，序号会自动去掉', 备注: '单元格内换行可用 Alt+Enter' },
  { 字段: '涉及端', 是否必填: '选填', 填写规范: '多个端用、分隔，名称需与项目内「涉及端」配置一致', 备注: '未匹配到的端会被忽略并给出警告' },
  { 字段: '负责人', 是否必填: '选填', 填写规范: '用例负责人姓名', 备注: '留空则记为导入人' },
  { 字段: '测试状态 / 测试时间 / 测试人 / 实际结果', 是否必填: '选填', 填写规范: '用于导入已有执行结论，测试状态取 通过 / 失败 / 跳过 / 阻塞', 备注: '导入后在「用例详情 / 版本执行」中体现' },
];

function asciiFallback(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, '_');
}

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function serializeRows(rows: unknown[], format: string, baseName: string): GeneratedFile {
  if (format === 'xlsx') {
    const worksheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, '用例');
    return { filename: `${baseName}.xlsx`, contentType: XLSX_CONTENT_TYPE, body: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) };
  }
  if (format === 'yaml') {
    return { filename: `${baseName}.yaml`, contentType: 'text/yaml; charset=utf-8', body: YAML.stringify(rows) };
  }
  return { filename: `${baseName}.csv`, contentType: 'text/csv; charset=utf-8', body: '\uFEFF' + Papa.unparse(rows, { header: true }) };
}

/** 用例导入模板：xlsx（含填写说明）/ yaml / csv。 */
export function buildCaseImportTemplate(format: string): GeneratedFile {
  if (format === 'xlsx') {
    const workbook = XLSX.utils.book_new();
    const caseSheet = XLSX.utils.json_to_sheet(CASE_TEMPLATE_SAMPLE);
    caseSheet['!cols'] = [{ wch: 24 }, { wch: 30 }, { wch: 24 }, { wch: 18 }, { wch: 8 }, { wch: 8 }, { wch: 16 }, { wch: 20 }, { wch: 50 }, { wch: 40 }, { wch: 10 }, { wch: 10 }];
    XLSX.utils.book_append_sheet(workbook, caseSheet, '用例');
    const guideSheet = XLSX.utils.json_to_sheet(CASE_TEMPLATE_GUIDE);
    guideSheet['!cols'] = [{ wch: 28 }, { wch: 8 }, { wch: 60 }, { wch: 48 }];
    XLSX.utils.book_append_sheet(workbook, guideSheet, '填写说明');
    return { filename: 'case_import_template.xlsx', contentType: XLSX_CONTENT_TYPE, body: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) };
  }
  if (format === 'yaml') {
    const doc = CASE_TEMPLATE_SAMPLE.map((row) => ({
      external_id: row['用例编号'],
      title: row['用例标题'],
      module: row['所属模块'],
      priority: row['优先级'],
      type: row['类型'],
      status: row['状态'],
      tags: row['标签'] ? row['标签'].split(',') : [],
      precondition: row['前置条件'],
      steps: row['测试步骤'].split('\n'),
      expected: row['预期结果'],
      author: row['负责人'],
      endpoints: row['涉及端'] || '',
    }));
    return { filename: 'case_import_template.yaml', contentType: 'text/yaml; charset=utf-8', body: YAML.stringify(doc) };
  }
  return { filename: 'case_import_template.csv', contentType: 'text/csv; charset=utf-8', body: '\uFEFF' + Papa.unparse(CASE_TEMPLATE_SAMPLE, { header: true }) };
}

/** 用例导入问题报告：行级问题 + 清洗后数据预览。 */
export async function buildCaseImportIssueReport(session: ImportSessionRow, body: any): Promise<GeneratedFile> {
  const result = await runPipeline(safeRawRows(session), buildImportPipelineContext(session, body));
  const issueRows = result.issues.length
    ? result.issues.map((issue) => ({
        数据行号: issue.row,
        严重度: issue.severity === 'error' ? '错误' : '警告',
        字段: issue.field ? (FIELD_LABELS[issue.field] ?? issue.field) : '',
        问题: issue.message,
      }))
    : [{ 数据行号: '', 严重度: '', 字段: '', 问题: '没有需要处理的问题' }];
  const dataRows = result.rows.slice(0, MAX_PREVIEW_ROWS).map((row) => ({
    行号: row.index + 1,
    用例编号: row.values.external_id ?? '',
    标题: row.values.title ?? '',
    模块: row.values.module ?? '',
    优先级: row.values.priority ?? '',
    类型: row.values.type ?? '',
    状态: row.values.status ?? '',
    负责人: row.values.author ?? '',
    步骤数: Array.isArray(row.values.steps) ? row.values.steps.length : 0,
    预期结果: row.values.expected ? '有' : '无',
    处理方式: { insert: '新增', update: '覆盖', skip: '跳过', invalid: '不导入（存在错误）' }[row.action],
    问题数: row.issues.length,
  }));
  const workbook = XLSX.utils.book_new();
  const issueSheet = XLSX.utils.json_to_sheet(issueRows);
  issueSheet['!cols'] = [{ wch: 10 }, { wch: 8 }, { wch: 14 }, { wch: 80 }];
  XLSX.utils.book_append_sheet(workbook, issueSheet, '问题明细');
  const dataSheet = XLSX.utils.json_to_sheet(dataRows);
  dataSheet['!cols'] = [{ wch: 6 }, { wch: 22 }, { wch: 40 }, { wch: 24 }, { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 12 }, { wch: 8 }, { wch: 8 }, { wch: 16 }, { wch: 8 }];
  XLSX.utils.book_append_sheet(workbook, dataSheet, '数据预览');
  const reportName = `${session.filename.replace(/\.[^.]+$/, '')}-导入问题报告.xlsx`;
  return { filename: reportName, contentType: XLSX_CONTENT_TYPE, body: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) };
}

/** 缺陷导入问题报告：行级问题 + 数据预览。 */
export async function buildDefectImportIssueReport(session: ImportSessionRow, body: any): Promise<GeneratedFile> {
  const context = await loadDefectDbContext(asyncDb, session.project_id);
  const result = runDefectPipeline(safeRawRows(session), buildImportPipelineContext(session, body), context);
  const issueRows = result.issues.length
    ? result.issues.map((issue) => ({
      数据行号: issue.row,
      严重度: issue.severity === 'error' ? '错误' : '警告',
      字段: issue.field ? (DEFECT_FIELD_LABELS[issue.field] ?? issue.field) : '',
      问题: issue.message,
    }))
    : [{ 数据行号: '', 严重度: '', 字段: '', 问题: '没有需要处理的问题' }];
  const dataRows = result.rows.slice(0, MAX_PREVIEW_ROWS).map((row) => ({
    行号: row.index + 1,
    缺陷编号: row.values.external_no ?? '',
    标题: row.values.title ?? '',
    模块: row.values.module ?? '',
    严重程度: row.values.severity ?? '',
    优先级: row.values.priority ?? '',
    类型: row.values.type ?? '',
    状态: row.values.status ?? '',
    指派给: row.values.assignee ?? '',
    步骤数: Array.isArray(row.values.steps) ? row.values.steps.length : 0,
    处理方式: { insert: '新增', update: '覆盖', skip: '跳过', invalid: '不导入（存在错误）' }[row.action],
    问题数: row.issues.length,
  }));
  const workbook = XLSX.utils.book_new();
  const issueSheet = XLSX.utils.json_to_sheet(issueRows);
  issueSheet['!cols'] = [{ wch: 10 }, { wch: 8 }, { wch: 14 }, { wch: 80 }];
  XLSX.utils.book_append_sheet(workbook, issueSheet, '问题明细');
  const dataSheet = XLSX.utils.json_to_sheet(dataRows);
  dataSheet['!cols'] = [{ wch: 6 }, { wch: 20 }, { wch: 40 }, { wch: 24 }, { wch: 10 }, { wch: 8 }, { wch: 10 }, { wch: 10 }, { wch: 12 }, { wch: 8 }, { wch: 16 }, { wch: 8 }];
  XLSX.utils.book_append_sheet(workbook, dataSheet, '数据预览');
  const reportName = `${session.filename.replace(/\.[^.]+$/, '')}-缺陷导入问题报告.xlsx`;
  return { filename: reportName, contentType: XLSX_CONTENT_TYPE, body: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) };
}

function safeRawRows(session: ImportSessionRow): Record<string, any>[] {
  try {
    const parsed = JSON.parse(session.raw_rows || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** 用例导出：按版本附带最近一轮执行结论与涉及端。 */
export async function buildCaseExport(input: {
  projectId: number;
  versionId?: number;
  format: string;
  includeExec?: boolean;
}): Promise<GeneratedFile> {
  // 版本必须是本项目版本：否则 version_cases 会按 version_id 取出其他项目的用例（跨项目导出泄露）。
  if (input.versionId && !(await findVersionForImport(input.versionId, input.projectId))) {
    throw new ApiError(404, '版本不存在或不属于该项目', { error: 'version_not_found', message: '版本不存在或不属于该项目' });
  }
  const rows = await listAllCases(input.projectId, input.versionId);
  const fmt = ['xlsx', 'yaml', 'csv'].includes(input.format) ? input.format : 'xlsx';
  let execMap: Record<number, any> = {};
  if (input.includeExec && input.versionId) {
    const roundId = await findLatestRoundIdForVersion(input.versionId);
    if (roundId) {
      const records = await listLatestExecRecordsForRound(roundId);
      execMap = Object.fromEntries(records.map((row) => [row.case_id, row]));
    }
  }
  const endpointNames = await listImportCaseEndpointNames();
  const endpointNameMap = new Map(endpointNames.map((row) => [Number(row.case_id), row.names]));
  const data = rows.map((row: any) => {
    const exec = execMap[row.id];
    return {
      用例编号: row.external_id || `PROJECT-GENERAL-${String(row.id).padStart(6, '0')}`,
      用例标题: row.title,
      所属模块: row.module_name || '',
      涉及端: endpointNameMap.get(Number(row.id)) || '',
      优先级: row.priority,
      类型: row.type || '',
      标签: (JSON.parse(row.tags || '[]') as string[]).join(','),
      前置条件: row.precondition || '',
      测试步骤: (JSON.parse(row.steps || '[]') as string[]).join('\n'),
      预期结果: row.expected || '',
      负责人: row.author || '',
      ...(input.includeExec && exec
        ? {
            执行结果: ({ pass: '通过', failed: '失败', blocked: '阻塞', skipped: '跳过' } as Record<string, string>)[exec.result] || exec.result,
            执行端: exec.endpoint_name || '',
            执行备注: exec.note || '',
            执行人: exec.executor || '',
            执行时间: exec.executed_at,
          }
        : {}),
    };
  });
  return serializeRows(data, fmt, 'cases');
}


/** 导出文件下载路径：文件名已由路由做路径穿越校验。 */
export function resolveExportFilePath(name: string): string {
  return join(DATA_DIR, 'exports', name);
}

/**
 * 从导出文件名解析内嵌的项目 id 签名（stats 生成侧统一写 `…_p<projectId>_…`）。
 * 返回 null 表示该文件名不含签名（登录即可下载的公共产物，如导入模板）。
 * 旧命名（无签名）的历史报告无法定位归属，一律按未签名对待——文件名可猜的泄露面
 * 由生成侧收口：新文件全部带签名，旧文件随过期自然淘汰。
 */
export function parseExportProjectId(name: string): number | null {
  const match = /_p(\d+)_/.exec(name);
  if (!match) return null;
  const projectId = Number(match[1]);
  return Number.isInteger(projectId) && projectId > 0 ? projectId : null;
}
