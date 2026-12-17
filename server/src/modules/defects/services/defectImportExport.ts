/** 缺陷导出（禅道兼容列）与导入模板生成。 */
import * as XLSX from 'xlsx';
import Papa from 'papaparse';
import YAML from 'yaml';

/* ---------------------------------------------------------------- 导出与模板 */

/** 缺陷导出列（禅道兼容口径，中文表头），rows 由调用方按筛选查出 */
const EXPORT_STATUS_TEXT: Record<string, string> = {
  new: '新建', pending_confirmation: '待确认', acknowledged: '已确认', in_progress: '处理中',
  deferred: '延期处理', resolved: '已解决', pending_verification: '待验证', closed: '已关闭', reopened: '重新打开',
};
const EXPORT_SEVERITY_TEXT: Record<string, string> = { critical: '致命', high: '严重', medium: '一般', low: '轻微' };
const EXPORT_TYPE_TEXT: Record<string, string> = { functional: '功能', ui: '界面', performance: '性能', security: '安全', compatibility: '兼容性', data: '数据', other: '其他' };
const EXPORT_RESOLUTION_TEXT: Record<string, string> = {
  fixed: '已修复', duplicate: '重复缺陷', invalid: '无效缺陷', external_cause: '外部原因',
  cannot_reproduce: '无法重现', as_designed: '设计如此', postponed: '延期处理', wont_fix: '不予解决',
};
/** labels 列兼容数组与 JSON 字符串两种形态（ 新库直接写数组，旧数据是 JSON 文本） */
function parseLabelsColumn(value: any): string[] {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function defectExportRows(rows: Record<string, any>[]): Record<string, string>[] {
  return rows.map((row) => {
    let snapshot: Record<string, any> = {};
    try {
      const parsed = JSON.parse(row.snapshot || '{}');
      if (parsed && typeof parsed === 'object') snapshot = parsed;
    } catch { /* snapshot 损坏时按空快照导出 */ }
    const environment = snapshot.environment && typeof snapshot.environment === 'object' ? snapshot.environment : {};
    const steps = Array.isArray(snapshot.steps) ? snapshot.steps.join('\n') : String(snapshot.steps || '');
    return {
      '缺陷编号': row.external_no || '',
      '系统编号': row.defect_no || '',
      '缺陷标题': row.title || '',
      '问题描述': row.description || '',
      '所属模块': row.module_name || '',
      '严重程度': EXPORT_SEVERITY_TEXT[row.severity] || row.severity || '',
      '优先级': row.priority || '',
      '缺陷状态': EXPORT_STATUS_TEXT[row.status] || row.status || '',
      '解决方案': EXPORT_RESOLUTION_TEXT[row.resolution_type] || row.resolution_type || '',
      '缺陷类型': EXPORT_TYPE_TEXT[row.defect_type] || row.defect_type || '',
      '重现步骤': steps,
      '预期结果': snapshot.expected || '',
      '实际结果': snapshot.actual || '',
      '前置条件': snapshot.precondition || '',
      '测试数据': snapshot.test_data || '',
      '备注': snapshot.remark || '',
      '环境地址': row.environment || '',
      '操作系统': environment.os || '',
      '浏览器/客户端': environment.browser || '',
      '设备': environment.device || '',
      '构建版本': environment.build_version || '',
      '当前指派给': row.assignee_name || '',
      '由谁创建': row.reporter_name || '',
      '影响版本': row.found_version_name || '',
      '解决版本': row.fixed_version_name || '',
      '计划修复日期': row.target_fix_date || '',
      '标签': parseLabelsColumn(row.labels).join(','),
      '创建时间': row.created_at || '',
      '更新时间': row.updated_at || '',
      ...customFieldExportColumns(row.custom_fields),
    };
  });
}

/**
 * 自定义字段导出列（P1）：键名按「自定义_<key>」前缀输出，数组值用顿号连接。
 * 所有行合并同一键集由调用方决定——这里按行内出现的键逐行展开（xlsx/csv 均容忍稀疏列）。
 */
function customFieldExportColumns(raw: unknown): Record<string, string> {
  let fields: Record<string, unknown> = {};
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) fields = parsed as Record<string, unknown>;
  } catch { /* custom_fields 损坏时按空导出 */ }
  const columns: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue;
    columns[`自定义_${key}`] = Array.isArray(value) ? value.map(String).join('、') : String(value);
  }
  return columns;
}

/** 生成导入模板（xlsx 含填写说明 sheet；yaml/json 结构化）。format 只支持 xlsx/yaml/json/csv */
export function buildDefectTemplate(format: 'xlsx' | 'yaml' | 'json' | 'csv'): { filename: string; contentType: string; body: Buffer | string } {
  const sample = [
    {
      缺陷编号: '',
      缺陷标题: '登录页输入错误密码未提示错误信息',
      问题描述: '登录页输入错误密码点击登录后，页面无任何提示，也没有跳转。',
      所属模块: '登录/账号密码登录',
      严重程度: '严重',
      优先级: 'P1',
      缺陷类型: '功能',
      缺陷状态: '新建',
      解决方案: '',
      重现步骤: '1. 打开登录页\n2. 输入正确账号、错误密码\n3. 点击登录按钮\n结果：页面无提示\n备注：偶发，刷新后正常',
      预期结果: '提示"密码错误"，停留在登录页',
      实际结果: '页面无任何提示',
      前置条件: '已注册测试账号',
      测试数据: '账号 test01 / 密码 wrong123',
      备注: '',
      环境地址: 'https://test.example.com',
      操作系统: 'Windows 11',
      '浏览器/客户端': 'Chrome 120',
      设备: '',
      构建版本: 'v1.2.0-rc1',
      当前指派给: '',
      由谁创建: '',
      影响版本: '',
      解决版本: '',
      计划修复日期: '',
      标签: '登录,异常场景',
    },
  ];
  const guide = [
    { 字段: '缺陷标题', 是否必填: '必填', 填写规范: '一句话描述问题；缺失则该行不会导入', 备注: '列名支持「标题 / 缺陷名称 / bug标题」等常见叫法' },
    { 字段: '缺陷编号', 是否必填: '选填', 填写规范: '禅道等来源系统的原编号；填写后与库内已有缺陷匹配', 备注: '冲突策略选「覆盖」时更新原缺陷，选「新增」时作为外部溯源号保留，系统编号始终自动生成' },
    { 字段: '问题描述', 是否必填: '选填', 填写规范: '问题的完整描述', 备注: '' },
    { 字段: '所属模块', 是否必填: '选填', 填写规范: '用 / 表示层级，如 登录/账号密码登录', 备注: '不存在的模块会自动创建' },
    { 字段: '严重程度', 是否必填: '选填', 填写规范: '致命 / 严重 / 一般 / 轻微，或 1 / 2 / 3 / 4（禅道 1 最高）', 备注: '留空按「一般」导入' },
    { 字段: '优先级', 是否必填: '选填', 填写规范: 'P0 / P1 / P2 / P3，或 高 / 中 / 低', 备注: '留空按 P2 导入' },
    { 字段: '缺陷类型', 是否必填: '选填', 填写规范: '功能 / 界面 / 性能 / 安全 / 兼容性 / 数据 / 其他', 备注: '留空按「功能」导入' },
    { 字段: '缺陷状态', 是否必填: '选填', 填写规范: '新建 / 待确认 / 已确认 / 处理中 / 延期处理 / 已解决 / 待验证 / 已关闭 / 重新打开', 备注: '非新建状态导入后会生成对应流转节点与动态记录；留空按「新建」导入' },
    { 字段: '解决方案', 是否必填: '选填', 填写规范: '已修复 / 重复缺陷 / 无效缺陷 / 外部原因 / 无法重现 / 设计如此 / 延期处理 / 不予解决', 备注: '状态为已解决时建议填写' },
    { 字段: '重现步骤', 是否必填: '选填', 填写规范: '一行一步（序号会自动去掉）；兼容禅道「步骤+结果+备注」分段格式', 备注: '单元格内换行可用 Alt+Enter' },
    { 字段: '当前指派给 / 由谁创建', 是否必填: '选填', 填写规范: '项目成员的姓名或用户名', 备注: '指派给未命中时留空并警告；由谁创建未命中时记为导入人' },
    { 字段: '影响版本 / 解决版本', 是否必填: '选填', 填写规范: '项目内版本名称', 备注: '未命中时留空并警告' },
    { 字段: '计划修复日期', 是否必填: '选填', 填写规范: 'YYYY-MM-DD 或 2024/1/5 等常见写法', 备注: '无法识别时留空并警告' },
    { 字段: '标签', 是否必填: '选填', 填写规范: '多个标签用逗号分隔，最多 3 个', 备注: '' },
  ];
  if (format === 'xlsx') {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.json_to_sheet(sample);
    sheet['!cols'] = [{ wch: 16 }, { wch: 34 }, { wch: 40 }, { wch: 22 }, { wch: 10 }, { wch: 8 }, { wch: 10 }, { wch: 10 }, { wch: 12 }, { wch: 44 }, { wch: 30 }, { wch: 24 }, { wch: 18 }, { wch: 18 }, { wch: 22 }, { wch: 14 }, { wch: 24 }, { wch: 14 }, { wch: 14 }, { wch: 10 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 20 }, { wch: 20 }, { wch: 20 }];
    XLSX.utils.book_append_sheet(workbook, sheet, '缺陷');
    const guideSheet = XLSX.utils.json_to_sheet(guide);
    guideSheet['!cols'] = [{ wch: 26 }, { wch: 8 }, { wch: 64 }, { wch: 52 }];
    XLSX.utils.book_append_sheet(workbook, guideSheet, '填写说明');
    return {
      filename: 'defect_import_template.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    };
  }
  if (format === 'yaml') {
    const doc = sample.map((row) => ({
      external_no: row['缺陷编号'] || undefined,
      title: row['缺陷标题'],
      description: row['问题描述'],
      module: row['所属模块'],
      severity: row['严重程度'],
      priority: row['优先级'],
      type: row['缺陷类型'],
      status: row['缺陷状态'],
      resolution_type: row['解决方案'] || undefined,
      steps: row['重现步骤'].split('\n'),
      expected: row['预期结果'],
      actual: row['实际结果'],
      precondition: row['前置条件'],
      test_data: row['测试数据'],
      remark: row['备注'] || undefined,
      environment: row['环境地址'],
      os: row['操作系统'],
      browser: row['浏览器/客户端'],
      device: row['设备'] || undefined,
      build_version: row['构建版本'],
      assignee: row['当前指派给'] || undefined,
      reporter: row['由谁创建'] || undefined,
      found_version: row['影响版本'] || undefined,
      fixed_version: row['解决版本'] || undefined,
      target_fix_date: row['计划修复日期'] || undefined,
      labels: row['标签'].split(','),
    }));
    return { filename: 'defect_import_template.yaml', contentType: 'text/yaml; charset=utf-8', body: YAML.stringify(doc) };
  }
  if (format === 'json') {
    return {
      filename: 'defect_import_template.json',
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ defects: sample.map((row) => ({ ...row, 重现步骤: row['重现步骤'].split('\n'), 标签: row['标签'].split(',') })) }, null, 2),
    };
  }
  return { filename: 'defect_import_template.csv', contentType: 'text/csv; charset=utf-8', body: '\uFEFF' + Papa.unparse(sample, { header: true }) };
}
