import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { createAsyncDatabase } from '../src/db/async.js';
import {
  parseReproSteps, mapDefectSeverity, mapDefectStatus, mapDefectType, mapDefectResolution,
  buildDefectMapping, runDefectPipeline, commitDefects, undoDefectImportBatch, defectExportRows,
  loadDefectDbContext,
} from '../src/modules/defects/index.js';

/**
 * 缺陷导入测试：真实 schema 的内存库（initializeSchema + 全量迁移），
 * 与生产共用同一条管线（commit/undo 首参收 database，与 rounds 服务同一可测模式）。
 */
function seedDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db as any);
  db.prepare(`INSERT INTO projects (id, name, code) VALUES (9, '导入测试项目', 'TST')`).run();
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role) VALUES (1, 'admin', 'x', '管理员', 'admin'), (2, 'zhang', 'x', '张三', 'member')`).run();
  db.prepare(`INSERT INTO versions (id, project_id, name, code) VALUES (5, 9, 'v1.2.0', 'v1.2.0'), (6, 9, 'v1.3.0', 'v1.3.0')`).run();
  return db;
}

/** 列数组 → 管线映射对象（与路由上传后的转换一致：未识别列忽略） */
function mappingOf(fields: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const entry of buildDefectMapping(fields)) mapping[entry.source] = entry.target ?? '__ignore__';
  return mapping;
}

test('禅道重现步骤分段文本解析为步骤数组', () => {
  const zenTao = '1. 打开登录页\n2. 输入错误密码\n结果：页面无提示\n备注：偶发';
  assert.deepEqual(parseReproSteps(zenTao), ['打开登录页', '输入错误密码；结果：页面无提示；备注：偶发']);

  // 普通多行文本退化为逐行步骤
  assert.deepEqual(parseReproSteps('登录系统\n进入我的页'), ['登录系统', '进入我的页']);
  // 数组与空值安全
  assert.deepEqual(parseReproSteps(['打开登录页', '']), ['打开登录页']);
  assert.deepEqual(parseReproSteps(''), []);
  assert.deepEqual(parseReproSteps(null), []);
});

test('严重程度/状态/类型/解决方案按禅道词汇归一', () => {
  // 禅道 1-4 档（1 最高）：禅道导出的规范取值，归一不告警
  assert.deepEqual(mapDefectSeverity('1'), { value: 'critical', coerced: false });
  assert.equal(mapDefectSeverity('4').value, 'low');
  assert.equal(mapDefectSeverity('致命').value, 'critical');
  assert.equal(mapDefectSeverity('致命').coerced, false);
  assert.equal(mapDefectSeverity('严重').value, 'high');
  assert.equal(mapDefectSeverity('轻微').value, 'low');
  assert.equal(mapDefectSeverity('').value, 'medium');
  assert.equal(mapDefectSeverity('怪东西').value, 'medium');
  assert.ok(mapDefectSeverity('怪东西').coerced);

  assert.equal(mapDefectStatus('激活').value, 'new');
  assert.equal(mapDefectStatus('已解决').value, 'resolved');
  assert.equal(mapDefectStatus('已关闭').value, 'closed');
  assert.equal(mapDefectStatus('resolved').value, 'resolved');
  assert.equal(mapDefectStatus('乱写').value, 'new');

  assert.equal(mapDefectType('界面优化').value, 'ui');
  // 禅道原生类型名：代码错误/设计缺陷都是功能实现问题，归 functional 且不告警
  assert.deepEqual(mapDefectType('代码错误'), { value: 'functional', coerced: false });
  assert.equal(mapDefectType('设计缺陷').value, 'functional');
  assert.equal(mapDefectType('').value, 'functional');

  assert.equal(mapDefectResolution('设计如此').value, 'as_designed');
  // 禅道原生取值：「已解决」=已修复、「重复Bug」=重复缺陷
  assert.deepEqual(mapDefectResolution('已解决'), { value: 'fixed', coerced: false });
  assert.equal(mapDefectResolution('重复Bug').value, 'duplicate');
  // 裸「修复」子串写法（如「待修复」）同样归 fixed，不落入「无法识别留空」
  assert.equal(mapDefectResolution('待修复').value, 'fixed');
  assert.equal(mapDefectResolution('重复缺陷').value, 'duplicate');
  assert.equal(mapDefectResolution('').value, '');
  assert.equal(mapDefectResolution('乱写').value, '');
  assert.ok(mapDefectResolution('乱写').coerced);
});

test('缺陷列名映射：禅道导出列名自动识别，宽义词与无关列不误抢', () => {
  const mapping = buildDefectMapping(['缺陷编号', '缺陷标题', '所属模块', '严重程度', '重现步骤', '当前指派给', '所属产品', '标题要求']);
  const bySource = Object.fromEntries(mapping.map((entry) => [entry.source, entry.target]));
  assert.equal(bySource['缺陷编号'], 'external_no');
  assert.equal(bySource['缺陷标题'], 'title');
  assert.equal(bySource['所属模块'], 'module');
  assert.equal(bySource['严重程度'], 'severity');
  assert.equal(bySource['重现步骤'], 'steps');
  assert.equal(bySource['当前指派给'], 'assignee');
  // 无关列与语义过宽的列不误抢
  assert.equal(bySource['所属产品'], null);
  assert.equal(bySource['标题要求'], null);
});

test('缺陷管线：校验、枚举降级、人员/版本匹配与冲突检测', async () => {
  const db = seedDb();
  db.prepare(`INSERT INTO defects (project_id, defect_no, external_no, title) VALUES (9, 'BUG-TST-00001', 'ZT-100', '库内已有缺陷')`).run();
  const database = createAsyncDatabase(db);
  const context = await loadDefectDbContext(database, 9);

  const rawRows = [
    { '缺陷标题': '登录页崩溃', '严重程度': '致命', '所属模块': '登录/账号密码登录', '重现步骤': '1. 打开登录页\n2. 点击登录', '当前指派给': '张三', '影响版本': 'v1.2.0' },
    { '缺陷编号': 'ZT-100', '缺陷标题': '同编号覆盖行', '严重程度': '1' },
    { '缺陷编号': 'ZT-100', '缺陷标题': '文件内重复行' },
    { '缺陷标题': '' },
    { '缺陷标题': '状态乱写行', '缺陷状态': '不明状态', '严重程度': '不重要', '影响版本': 'v9.9.9', '当前指派给': '路人甲' },
  ];
  // 映射按「全文件字段并集」生成（与路由上传后的真实链路一致）
  const fields = [...new Set(rawRows.flatMap((row) => Object.keys(row)))];
  const result = runDefectPipeline(rawRows, { projectId: 9, conflict: 'overwrite', mapping: mappingOf(fields) }, context);
  // 全空行（{ '缺陷标题': '' }）没有可导入数据被跳过：4 行 = 5 行 - 1 全空
  assert.equal(result.stats.total, 4);
  assert.equal(result.stats.insert, 2);
  assert.equal(result.stats.update, 1);
  assert.equal(result.stats.error, 1); // 文件内重复（ZT-100 出现 2 次，第 2 条不导入）
  assert.equal(result.stats.duplicate_in_file, 1);
  assert.equal(result.rows[0].values.severity, 'critical');
  assert.equal(result.rows[0].values.steps.length, 2);
  assert.equal(result.rows[0].values.assignee, '张三');
  assert.equal(result.rows[1].action, 'update');
  assert.equal(result.rows[1].existing_id, 1);
  assert.equal(result.rows[2].action, 'invalid');
  // 乱写枚举降级 + 警告；人/版本未匹配留空 + 警告（全空行被跳过，最后一行下标 3）
  const lastRow = result.rows[3];
  assert.equal(lastRow.values.status, 'new');
  assert.ok(lastRow.issues.some((issue) => issue.code === 'STATUS_COERCED'));
  assert.ok(lastRow.issues.some((issue) => issue.code === 'SEVERITY_COERCED'));
  assert.ok(lastRow.issues.some((issue) => issue.code === 'VERSION_UNMATCHED'));
  assert.ok(lastRow.issues.some((issue) => issue.code === 'ASSIGNEE_UNMATCHED'));
  assert.equal(lastRow.values.assignee, '');
  assert.equal(lastRow.values.found_version, '');
  // 模块将创建提示
  assert.deepEqual(result.modules_to_create, ['登录/账号密码登录']);
});

test('缺陷提交与撤销闭环：新建/历史状态/覆盖/导出口径/撤销', async () => {
  const db = seedDb();
  db.prepare(`INSERT INTO defects (project_id, defect_no, external_no, title) VALUES (9, 'BUG-TST-00001', 'ZT-100', '库内已有缺陷')`).run();

  const rawRows = [
    { '缺陷标题': '新缺陷甲', '严重程度': '致命', '所属模块': '登录', '标签': '登录,回归' },
    { '缺陷标题': '历史缺陷乙', '缺陷状态': '已解决', '解决方案': '设计如此', '由谁创建': '张三', '重现步骤': '1. 打开页\n结果：白屏' },
    { '缺陷标题': '覆盖丙', '缺陷编号': 'ZT-100', '严重程度': '2' },
  ];
  const fields = [...new Set(rawRows.flatMap((row) => Object.keys(row)))];
  const database = createAsyncDatabase(db);
  const outcome = await commitDefects(database, rawRows, {
    projectId: 9, conflict: 'overwrite', filename: '禅道导出.xlsx',
    mapping: mappingOf(fields),
    operator: { id: 1, name: '管理员' },
  });

  assert.equal(outcome.inserted, 2);
  assert.equal(outcome.updated, 1);
  assert.equal(outcome.failed, 0);

  const inserted = db.prepare(`SELECT defect_no, external_no, severity, source, import_batch_id FROM defects WHERE title = '新缺陷甲'`).get() as any;
  assert.match(inserted.defect_no, /^BUG-TST-\d{5}$/);
  assert.equal(inserted.source, 'import');
  assert.equal(inserted.severity, 'critical');
  assert.equal(inserted.import_batch_id, outcome.batch_id);
  // 历史状态缺陷：状态落 resolved + resolved_at + resolution 按解决方案
  const resolved = db.prepare(`SELECT status, resolved_at, resolution, reporter_user_id FROM defects WHERE title = '历史缺陷乙'`).get() as any;
  assert.equal(resolved.status, 'resolved');
  assert.ok(resolved.resolved_at);
  assert.equal(resolved.resolution, 'as_designed');
  assert.equal(resolved.reporter_user_id, 2); // 「张三」按姓名命中
  // 流转节点已补齐
  const node = db.prepare(`SELECT to_status, completed_at FROM defect_node_assignments WHERE defect_id = (SELECT id FROM defects WHERE title = '历史缺陷乙')`).get() as any;
  assert.equal(node.to_status, 'resolved');
  assert.ok(node.completed_at);
  // 模块已创建且写进快照
  const module = db.prepare(`SELECT id FROM modules WHERE name = '登录' AND project_id = 9`).get() as any;
  assert.ok(module);
  const snapshot = JSON.parse((db.prepare(`SELECT snapshot FROM defects WHERE title = '新缺陷甲'`).get() as any).snapshot);
  assert.equal(snapshot.module_id, module.id);
  assert.deepEqual(snapshot.steps, []);
  // 覆盖行：external_no 保留 + severity 更新
  const overwritten = db.prepare(`SELECT severity FROM defects WHERE external_no = 'ZT-100'`).get() as any;
  assert.equal(overwritten.severity, 'high');

  // 导出口径：中文枚举 + 快照字段 + 系统编号列
  const rows = db.prepare(`
    SELECT d.*, au.display_name AS assignee_name, ru.display_name AS reporter_name FROM defects d
    LEFT JOIN users au ON au.id = d.assignee_user_id LEFT JOIN users ru ON ru.id = d.reporter_user_id
    WHERE d.project_id = 9 ORDER BY d.id`).all() as any[];
  const exported = defectExportRows(rows);
  const insertedExported = exported.find((row) => row['缺陷标题'] === '新缺陷甲')!;
  assert.equal(insertedExported['严重程度'], '致命');
  assert.ok(insertedExported['系统编号'].startsWith('BUG-TST-'));
  assert.ok('重现步骤' in insertedExported);
  const resolvedExported = exported.find((row) => row['缺陷标题'] === '历史缺陷乙')!;
  assert.equal(resolvedExported['缺陷状态'], '已解决');
  assert.equal(resolvedExported['解决方案'], '设计如此');
  assert.ok(resolvedExported['重现步骤'].includes('打开页'));

  // 撤销：删除本批新增 + 恢复覆盖行 + 清理空置模块
  const undo = await undoDefectImportBatch(database, outcome.batch_id);
  assert.equal(undo.deleted, 2);
  assert.equal(undo.restored, 1);
  assert.ok(undo.modules_removed >= 1);
  const remaining = db.prepare(`SELECT title, severity, external_no FROM defects WHERE project_id = 9`).all() as any[];
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].title, '库内已有缺陷');
  assert.equal(remaining[0].severity, 'medium');
  assert.equal(remaining[0].external_no, 'ZT-100');
});

test('撤销保护：有评论/动态/附件的导入缺陷保留（仅摘批次标记）；非缺陷批次拒绝撤销', async () => {
  const db = seedDb();
  const rawRows = [{ '缺陷标题': '有评论的缺陷' }];
  const database = createAsyncDatabase(db);
  const outcome = await commitDefects(database, rawRows, {
    projectId: 9, conflict: 'add', filename: 'a.xlsx',
    mapping: mappingOf(Object.keys(rawRows[0])),
    operator: { id: 1, name: '管理员' },
  });
  const defectId = Number((db.prepare(`SELECT id FROM defects WHERE title = '有评论的缺陷'`).get() as any).id);
  db.prepare(`INSERT INTO defect_comments (defect_id, user_id, content) VALUES (?, 1, '已跟进')`).run(defectId);

  const undo = await undoDefectImportBatch(database, outcome.batch_id);
  assert.equal(undo.deleted, 0);
  assert.equal(undo.retained, 1);
  assert.ok(db.prepare(`SELECT 1 FROM defects WHERE id = ? AND import_batch_id IS NULL`).get(defectId));

  // kind='case' 的批次不是缺陷批次，撤销走用例管线（这里只验证 defect 撤销入口拒绝）
  db.prepare(`INSERT INTO import_batches (project_id, filename, kind, created_by, created_by_name) VALUES (9, 'cases.xlsx', 'case', 1, '管理员')`).run();
  const caseBatchId = Number((db.prepare(`SELECT id FROM import_batches WHERE kind = 'case'`).get() as any).id);
  await assert.rejects(() => undoDefectImportBatch(database, caseBatchId), /不是缺陷导入批次/);
});
