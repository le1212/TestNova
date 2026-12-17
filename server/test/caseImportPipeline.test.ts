import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import * as XLSX from 'xlsx';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import {
  buildMapping,
  mapPriorityDetail,
  matchRequirementRefs,
  normalizeDateText,
  parseCsv,
  parseJson,
  parseXlsx,
  runPipeline,
  type PipelineContext,
} from '../src/modules/cases/index.js';

/** 真实业务表头：曾把「关联需求点」误识别成标题，导致标题列取到需求编号 */
const REAL_HEADERS = [
  '用例编号', '标题', '一级模块', '二级模块', '三级模块', '页面', '角色', '关联需求点', '优先级', '风险等级',
  '执行层级', '测试方法', '类型', '状态', '标签', '场景', '前置条件', '测试数据输入', '测试步骤', '预期结果',
  '测试状态', '测试时间', '备注',
];

function mappingOf(fields: string[]): Record<string, string> {
  return Object.fromEntries(buildMapping(fields).map((entry) => [entry.source, entry.target ?? '__ignore__']));
}

function pipelineContext(mapping: Record<string, string>, extra: Partial<PipelineContext> = {}): PipelineContext {
  return { projectId: 1, conflict: 'add', mapping, ...extra };
}

test('列名映射：标题列精确命中，需求类与辅助列不再抢映射', () => {
  const mapping = mappingOf(REAL_HEADERS);
  assert.equal(mapping['标题'], 'title');
  assert.equal(mapping['用例编号'], 'external_id');
  assert.equal(mapping['一级模块'], 'module1');
  assert.equal(mapping['二级模块'], 'module2');
  assert.equal(mapping['三级模块'], 'module3');
  assert.equal(mapping['优先级'], 'priority');
  assert.equal(mapping['类型'], 'type');
  assert.equal(mapping['状态'], 'status');
  assert.equal(mapping['标签'], 'tags');
  assert.equal(mapping['场景'], 'scenario');
  assert.equal(mapping['测试数据输入'], 'test_data');
  assert.equal(mapping['测试步骤'], 'steps');
  assert.equal(mapping['预期结果'], 'expected');
  assert.equal(mapping['测试状态'], 'test_status');
  assert.equal(mapping['测试时间'], 'tested_at');
  assert.equal(mapping['备注'], 'remark');
  // 「关联需求点」映射到需求点受控匹配
  assert.equal(mapping['关联需求点'], 'requirement_point');
  // 需求追溯与辅助列一律不映射
  for (const column of ['风险等级', '执行层级', '测试方法', '页面', '角色']) {
    assert.equal(mapping[column], '__ignore__', column);
  }
});

test('列名映射：同一目标字段只归属置信度最高的一列', () => {
  const entries = buildMapping(['用例标题', '标题', '备注', '需求点']);
  const targets = Object.fromEntries(entries.map((entry) => [entry.source, entry.target]));
  // 「用例标题」与「标题」都是精确命中，平票时按列序取靠左的一列，另一列交由用户决定
  assert.equal(targets['用例标题'], 'title');
  assert.equal(targets['标题'], null);
  assert.equal(targets['备注'], 'remark');
  // 「需求点」是标题别名，但标题已被占用，因此不再重复映射
  assert.equal(targets['需求点'], null);
});

test('管线：模块三级列合并且各字段按规则清洗', async () => {
  const fields = REAL_HEADERS;
  const raw = [
    {
      用例编号: 'TC-LOGIN-001',
      标题: '未登录进入我的',
      一级模块: '客户端',
      二级模块: '我的',
      三级模块: '账户卡',
      关联需求点: 'REQ-10',
      优先级: 'P1',
      类型: '功能',
      状态: '生效',
      标签: '账户,异常,P1',
      测试步骤: '1. 打开我的页\n2. 点击账户卡',
      预期结果: '显示登录引导',
      测试时间: '2024/1/5 10:30',
    },
  ];
  const result = await runPipeline(raw, pipelineContext(mappingOf(fields)), null);
  const row = result.rows[0];
  assert.equal(row.values.title, '未登录进入我的');
  assert.equal(row.values.module, '客户端/我的/账户卡');
  assert.equal(row.values.external_id, 'TC-LOGIN-001');
  assert.equal(row.values.priority, 'P1');
  assert.deepEqual(row.values.tags, ['账户', '异常', 'P1']);
  assert.deepEqual(row.values.steps, ['打开我的页', '点击账户卡']);
  assert.equal(row.values.status, 'active');
  assert.equal(row.values.tested_at, '2024-01-05 10:30:00');
  assert.deepEqual(row.issues, []);
  assert.equal(row.action, 'insert');
});

test('管线：标题列被抢占时取第一列并给出多来源警告', async () => {
  const raw = [{ 标题: '真实标题', 关联需求点: 'REQ-10' }];
  const result = await runPipeline(raw, pipelineContext({ 标题: 'title', 关联需求点: 'title' }), null);
  assert.equal(result.rows[0].values.title, '真实标题');
  assert.equal(result.rows[0].issues.some((issue) => issue.code === 'MULTI_SOURCE'), true);
});

test('管线：缺失标题阻断该行，行级补填后恢复可导入', async () => {
  const raw = [{ 标题: '', 优先级: 'P0', 所属模块: '登录' }];
  const blocked = await runPipeline(raw, pipelineContext({ 标题: 'title', 优先级: 'priority', 所属模块: 'module' }), null);
  assert.equal(blocked.stats.error, 1);
  assert.equal(blocked.rows[0].action, 'invalid');
  assert.equal(blocked.rows[0].issues[0].code, 'MISSING_TITLE');

  const patched = await runPipeline(raw, pipelineContext({ 标题: 'title', 优先级: 'priority', 所属模块: 'module' }, { patches: { 0: { title: '补填标题' } } }), null);
  assert.equal(patched.stats.error, 0);
  assert.equal(patched.rows[0].values.title, '补填标题');
});

test('管线：优先级、类型、状态等枚举无法识别时兜底并给出警告', async () => {
  const raw = [
    { 标题: 'A', 优先级: '高', 类型: '接口测试', 状态: '生效' },
    { 标题: 'B', 优先级: '2', 类型: 'UI', 状态: '未知状态' },
    { 标题: 'C', 优先级: '紧急', 类型: '', 状态: '' },
  ];
  const mapping = { 标题: 'title', 优先级: 'priority', 类型: 'type', 状态: 'status' };
  const result = await runPipeline(raw, pipelineContext(mapping), null);
  assert.equal(result.rows[0].values.priority, 'P0');
  assert.equal(result.rows[0].values.type, '接口');
  assert.equal(result.rows[0].values.status, 'active');
  assert.equal(result.rows[1].values.priority, 'P1');
  assert.equal(result.rows[1].values.type, '功能');
  assert.equal(result.rows[1].values.status, 'active');
  // 裸数字 2 是禅道规范档位（2→P1），归一不告警；「UI」「未知状态」不在词表，仍告警
  assert.equal(result.rows[1].issues.some((issue) => issue.code === 'PRIORITY_COERCED'), false);
  assert.equal(result.rows[2].values.priority, 'P0');
  assert.equal(result.rows[2].values.type, '功能');
  assert.equal(result.rows[1].issues.some((issue) => issue.code === 'TYPE_COERCED'), true);
  assert.equal(result.rows[1].issues.some((issue) => issue.code === 'STATUS_COERCED'), true);
});

test('优先级映射：裸数字按 1-4 档位（1 最高）解读为规范取值，0 直读为 P0', () => {
  // 裸数字 1-4 是禅道等平台的规范优先级档位，归一不告警；中文词（高/中/低）是模糊表述，仍标记警告
  assert.deepEqual(mapPriorityDetail('1'), { value: 'P0', coerced: false });
  assert.deepEqual(mapPriorityDetail('2'), { value: 'P1', coerced: false });
  assert.deepEqual(mapPriorityDetail('4'), { value: 'P3', coerced: false });
  assert.deepEqual(mapPriorityDetail('0'), { value: 'P0', coerced: false });
  assert.deepEqual(mapPriorityDetail('P1'), { value: 'P1', coerced: false });
  assert.deepEqual(mapPriorityDetail('高'), { value: 'P0', coerced: true });
});

test('列名映射：需求点列映射到关联需求点，其余需求列保持忽略', () => {
  const mapping = mappingOf(['关联需求点', '所属需求点', '需求点名称', '需求编号', '需求名称', '需求点']);
  // 同一目标只归属一列：三个需求点别名列由最左的「关联需求点」胜出
  assert.equal(mapping['关联需求点'], 'requirement_point');
  assert.equal(mapping['所属需求点'], '__ignore__');
  assert.equal(mapping['需求点名称'], '__ignore__');
  assert.equal(mapping['需求编号'], '__ignore__');
  assert.equal(mapping['需求名称'], '__ignore__');
  // 「需求点」单独出现仍是标题列（历史约定，保持向后兼容）
  assert.equal(mapping['需求点'], 'title');
});

test('需求点受控匹配：编号优先、多值拆分聚合，未命中与歧义不落链', () => {
  const points = [
    { id: 7, code: 'TP-001', title: '登录验证' },
    { id: 8, code: null, title: 'Ｌogin Ｆlow' },
    { id: 9, code: null, title: '重复名称' },
    { id: 10, code: null, title: '重复名称' },
  ];
  assert.deepEqual(matchRequirementRefs('TP-001', points), { ids: [7], unresolved: [] });
  assert.deepEqual(matchRequirementRefs('tp-001', points), { ids: [7], unresolved: [] });
  assert.deepEqual(matchRequirementRefs('登录验证', points), { ids: [7], unresolved: [] });
  assert.deepEqual(matchRequirementRefs('login flow', points), { ids: [8], unresolved: [] });
  // 多值拆分：逗号分隔的多个引用聚合为去重后的命中列表；方括号包裹会被剥掉
  assert.deepEqual(matchRequirementRefs('TP-001，登录验证', points), { ids: [7], unresolved: [] });
  assert.deepEqual(matchRequirementRefs('[TP-001, 登录验证]', points), { ids: [7], unresolved: [] });
  assert.deepEqual(matchRequirementRefs('[TP-001, 不存在]', points), { ids: [7], unresolved: ['不存在'] });
  assert.deepEqual(matchRequirementRefs('TP-001,不存在', points), { ids: [7], unresolved: ['不存在'] });
  assert.deepEqual(matchRequirementRefs('重复名称', points), { ids: [], unresolved: ['重复名称'] });
  assert.deepEqual(matchRequirementRefs('', points), { ids: [], unresolved: [] });
});

test('管线：需求点列唯一命中落链，未命中给警告且不落链', async () => {
  const raw = [
    { 标题: 'A', 关联需求点: '登录验证' },
    { 标题: 'B', 关联需求点: '不存在的点' },
  ];
  const mapping = { 标题: 'title', 关联需求点: 'requirement_point' };
  const context = { caseByExternal: new Map(), caseByTitleModule: new Map(), moduleByKey: new Map(), endpointIds: new Map(), requirementPoints: [{ id: 7, code: 'TP-001', title: '登录验证' }] };
  const result = await runPipeline(raw, pipelineContext(mapping), context as any);
  assert.equal(result.rows[0].values.requirement_point_id, 7);
  assert.equal(result.rows[1].values.requirement_point_id, undefined);
  assert.equal(result.rows[1].issues.some((issue) => issue.code === 'REQUIREMENT_UNMATCHED'), true);
  assert.equal(result.stats.requirement_matched, 1);
  assert.equal(result.stats.requirement_unmatched, 1);
});

test('管线：文件内重复与标题换行都被标记为警告而非静默', async () => {
  const raw = [
    { 标题: '同名用例', 模块: '登录' },
    { 标题: '同名用例', 模块: '登录' },
    { 标题: '换行\n标题', 模块: '登录' },
  ];
  const result = await runPipeline(raw, pipelineContext({ 标题: 'title', 模块: 'module' }), null);
  assert.equal(result.stats.duplicate_in_file, 1);
  assert.equal(result.rows[1].issues.some((issue) => issue.code === 'DUPLICATE_IN_FILE'), true);
  assert.equal(result.rows[2].values.title, '换行 标题');
  assert.equal(result.rows[2].issues.some((issue) => issue.code === 'TITLE_NORMALIZED'), true);
});

test('日期归一化：Excel 序列号、中文日期、斜杠日期与无法识别文本', () => {
  assert.equal(normalizeDateText('2024/1/5').text, '2024-01-05');
  assert.equal(normalizeDateText('2024年1月5日').text, '2024-01-05');
  assert.equal(normalizeDateText('2024-01-05 09:30').text, '2024-01-05 09:30:00');
  assert.equal(normalizeDateText('20240105').text, '2024-01-05');
  assert.equal(normalizeDateText(45296).text, '2024-01-05');
  assert.equal(normalizeDateText('45296.5').text, '2024-01-05 12:00:00');
  assert.equal(normalizeDateText('待执行').ok, false);
  assert.equal(normalizeDateText('待执行').text, '待执行');
});

test('管线：无法识别的测试时间降级为警告并保留原文', async () => {
  const raw = [{ 标题: 'A', 测试时间: '待执行' }];
  const result = await runPipeline(raw, pipelineContext({ 标题: 'title', 测试时间: 'tested_at' }), null);
  assert.equal(result.rows[0].values.tested_at, '待执行');
  assert.equal(result.rows[0].issues.some((issue) => issue.code === 'DATE_UNPARSED'), true);
});

test('CSV 解析：双引号内的多行与逗号不被拆断', () => {
  const csv = ['用例编号,标题,测试步骤,预期结果', 'TC-1,"登录, 密码错误","1. 打开登录页\n2. 输入错误密码","提示""密码错误"""'].join('\n');
  const parsed = parseCsv(Buffer.from(csv, 'utf-8'));
  assert.deepEqual(parsed.fields, ['用例编号', '标题', '测试步骤', '预期结果']);
  assert.equal(parsed.rawRows.length, 1);
  assert.equal(parsed.rawRows[0]['标题'], '登录, 密码错误');
});

test('JSON 解析：数组与 cases 包装结构都能识别', () => {
  const list = parseJson(JSON.stringify([{ 标题: 'A' }, { 标题: 'B' }]));
  assert.equal(list.rawRows.length, 2);
  const wrapped = parseJson(JSON.stringify({ cases: [{ title: 'A' }] }));
  assert.equal(wrapped.rawRows.length, 1);
  assert.deepEqual(parseJson('{bad json').errors.length, 1);
});

test('xlsx 解析：跳过说明行、补全两级表头、忽略非用例工作表', () => {
  const caseSheet = XLSX.utils.aoa_to_sheet([
    ['某某系统测试用例', '', ''],
    ['用例信息', '优先级', '执行信息'],
    ['标题', '', '预期结果'],
    ['正常登录', 'P1', '进入首页'],
  ]);
  const helpSheet = XLSX.utils.aoa_to_sheet([
    ['字段', '说明'],
    ['备注', '随便写'],
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, caseSheet, '用例');
  XLSX.utils.book_append_sheet(workbook, helpSheet, '说明');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

  const parsed = parseXlsx(buffer);
  assert.deepEqual(parsed.fields, ['标题', '优先级', '预期结果']);
  assert.equal(parsed.rawRows.length, 1);
  assert.equal(parsed.rawRows[0]['标题'], '正常登录');
  assert.equal(parsed.sheetInfo.some((info) => info.includes('说明')), true);
});

test('迁移 049：导入会话与批次表、用例批次列都存在', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db as any);
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>;
  const names = new Set(tables.map((row) => row.name));
  assert.equal(names.has('import_sessions'), true);
  assert.equal(names.has('import_batches'), true);
  const columns = (db.prepare(`PRAGMA table_info(cases)`).all() as Array<{ name: string }>).map((row) => row.name);
  assert.equal(columns.includes('import_batch_id'), true);
});
