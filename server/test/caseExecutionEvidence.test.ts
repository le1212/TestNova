import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import {
  buildExecutionImprovePrompt,
  collectExecutionEvidence,
  ExecutionEvidenceError,
  isMeaningfulExecutionNote,
  parseExecutionImproveOutput,
} from '../src/services/caseExecutionEvidence.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

function seed(db: Database.Database): void {
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'P1');
    INSERT INTO versions (id, project_id, name) VALUES (1, 1, 'V1');
    INSERT INTO rounds (id, version_id, name, status) VALUES (10, 1, '第一轮', 'closed');
    INSERT INTO cases (id, project_id, title, precondition, steps, expected, author) VALUES
      (100, 1, '登录-密码错误提示', '已打开登录页', '["输入错误密码","点击登录"]', '提示密码错误', 'admin');
    INSERT INTO round_cases (round_id, case_id, snapshot) VALUES
      (10, 100, '{"precondition":"已打开登录页","steps":["输入错误密码","点击登录"],"expected":"提示密码错误"}');
    INSERT INTO exec_records (id, case_id, version_id, round_id, result, note, executor, executed_at) VALUES
      (1000, 100, 1, 10, 'failed', '点击登录后页面没有提示，按钮无反应', 'tester', '2026-10-01 10:00:00');
    INSERT INTO execution_events (round_id, case_id, record_id, event_type, after_json) VALUES
      (10, 100, 1000, 'submit', '{"actual_result":"点击登录后页面没有提示，按钮无反应","reason":""}');
  `);
}

test('备注可用性过滤：模板、批量跳过、纯图片与无信息短句不可用', () => {
  assert.equal(isMeaningfulExecutionNote('1. 源码静态审查：未发现阻断，维护说明……'), false);
  assert.equal(isMeaningfulExecutionNote('第 4 次执行记录'), false);
  assert.equal(isMeaningfulExecutionNote('批量跳过'), false);
  assert.equal(isMeaningfulExecutionNote('![image.png](/api/execution/attachments/a.png)'), false);
  assert.equal(isMeaningfulExecutionNote('ok'), false);
  assert.equal(isMeaningfulExecutionNote('点击登录后页面没有提示，按钮无反应'), true);
});

test('证据组装：选中记录、快照一致性与历史备注', async () => {
  const db = createDatabase();
  seed(db);

  const pkg = await collectExecutionEvidence(createAsyncDatabase(db), 100, 1000);
  assert.equal(pkg.case_id, 100);
  assert.deepEqual(pkg.current.steps, ['输入错误密码', '点击登录']);
  assert.equal(pkg.records.length, 1);
  assert.equal(pkg.records[0].record_id, 1000);
  assert.equal(pkg.records[0].selected, true);
  assert.equal(pkg.records[0].snapshot_matches_current, true);
  assert.equal(pkg.stale, false);
  assert.match(pkg.records[0].note, /没有提示/);
});

test('证据组装：用例在执后被修改时标记过期并给出提示', async () => {
  const db = createDatabase();
  seed(db);
  db.prepare(`UPDATE cases SET expected = '提示用户名或密码错误' WHERE id = 100`).run();

  const pkg = await collectExecutionEvidence(createAsyncDatabase(db), 100, 1000);
  assert.equal(pkg.records[0].snapshot_matches_current, false);
  assert.equal(pkg.stale, true);
  assert.ok(pkg.warnings.some((warning) => warning.includes('已修改')));
});

test('证据组装：备注无信息时回落到 execution_events 的实际表现', async () => {
  const db = createDatabase();
  seed(db);
  db.exec(`
    INSERT INTO exec_records (id, case_id, version_id, round_id, result, note, executor, executed_at) VALUES
      (1002, 100, 1, 10, 'failed', '无', 'tester', '2026-10-02 10:00:00');
    INSERT INTO execution_events (round_id, case_id, record_id, event_type, after_json) VALUES
      (10, 100, 1002, 'submit', '{"actual_result":"登录按钮消失，无法点击","reason":""}');
  `);

  const pkg = await collectExecutionEvidence(createAsyncDatabase(db), 100, 1002);
  assert.equal(pkg.records[0].record_id, 1002);
  assert.match(pkg.records[0].note, /登录按钮消失/);
  // 选中记录之外，附带一条同用例历史备注用于判断复现
  assert.ok(pkg.records.some((item) => item.record_id === 1000 && !item.selected));
});

test('证据组装：模板备注不能作为改稿证据', async () => {
  const db = createDatabase();
  seed(db);
  db.exec(`
    INSERT INTO exec_records (id, case_id, version_id, round_id, result, note, executor, executed_at) VALUES
      (1003, 100, 1, 10, 'passed', '第 4 次执行记录', 'tester', '2026-10-03 10:00:00');
  `);
  await assert.rejects(
    () => collectExecutionEvidence(createAsyncDatabase(db), 100, 1003),
    (error: unknown) => error instanceof ExecutionEvidenceError && error.code === 'no_evidence'
  );
});

test('证据过长的备注截断并显式提示', async () => {
  const db = createDatabase();
  seed(db);
  const longNote = '点击后无反应，'.repeat(300);
  db.prepare(`UPDATE exec_records SET note = ? WHERE id = 1000`).run(longNote);

  const pkg = await collectExecutionEvidence(createAsyncDatabase(db), 100, 1000);
  assert.match(pkg.records[0].note, /备注过长已截断/);
  assert.ok(pkg.warnings.some((warning) => warning.includes('过长')));
});

test('提示词包含分类规则、防注入声明与证据记录', async () => {
  const db = createDatabase();
  seed(db);
  const prompt = await buildExecutionImprovePrompt(await collectExecutionEvidence(createAsyncDatabase(db), 100, 1000));
  assert.match(prompt, /suspected_defect/);
  assert.match(prompt, /观测数据/);
  assert.match(prompt, /禁止把缺陷行为写成预期结果/);
  assert.match(prompt, /"record_id":1000/);
});

test('提示词：判定不看执行结果，通过态也可以改用例', async () => {
  const db = createDatabase();
  seed(db);
  const prompt = await buildExecutionImprovePrompt(await collectExecutionEvidence(createAsyncDatabase(db), 100, 1000));
  assert.match(prompt, /result=passed 只代表本次执行被接受/);
  assert.match(prompt, /也属于 use_case_fix/);
  assert.match(prompt, /删除与之冲突的旧描述/);
  assert.doesNotMatch(prompt, /只有一条通过记录/);
});

test('输出校验：可落地的改用例草稿通过，并带修改理由', () => {
  const result = parseExecutionImproveOutput({
    triage: 'use_case_fix',
    findings: [{ record_id: 1000, issue: '预期缺少按钮不可点的场景', field: 'expected', evidence: '按钮无反应' }],
    expected: '页面提示密码错误',
    rationale: { expected: '原预期没有覆盖异常提示' },
    notes: ['补充异常提示的预期'],
  }, [1000]);
  assert.ok(result);
  assert.equal(result!.triage, 'use_case_fix');
  assert.ok(result!.draft);
  assert.equal(result!.draft!.expected, '页面提示密码错误');
  assert.equal(result!.rationale.expected, '原预期没有覆盖异常提示');
});

test('输出校验：疑似缺陷只返回分类，不生成改写', () => {
  const result = parseExecutionImproveOutput({
    triage: 'suspected_defect',
    findings: [{ record_id: 1000, issue: '登录按钮消失，属于产品缺陷', field: 'none', evidence: '按钮无反应' }],
    expected: '页面不提示任何内容',
  }, [1000]);
  assert.ok(result);
  assert.equal(result!.triage, 'suspected_defect');
  assert.equal(result!.draft, null);
  assert.ok(result!.dropped.some((label) => label.includes('预期')));
});

test('输出校验：非法分类、越界记录与空草稿一律回绝', () => {
  assert.equal(parseExecutionImproveOutput({ triage: 'unknown' }, [1000]), null);
  assert.equal(parseExecutionImproveOutput({
    triage: 'use_case_fix',
    findings: [{ record_id: 9999, issue: '引用了不存在的记录', field: 'expected' }],
    expected: '任意预期',
  }, [1000]), null);
  assert.equal(parseExecutionImproveOutput({
    triage: 'use_case_fix',
    findings: [{ record_id: 1000, issue: '缺少预期', field: 'expected' }],
  }, [1000]), null);
});

test('输出校验：占位数据会被检出并上报', () => {
  const result = parseExecutionImproveOutput({
    triage: 'use_case_fix',
    findings: [{ record_id: 1000, issue: '前置条件需要具体账号', field: 'precondition' }],
    precondition: '使用账号A登录',
  }, [1000]);
  assert.ok(result);
  assert.ok(result!.placeholders.length > 0);
});

test('输出校验：编造的证据引用会被清空', () => {
  const result = parseExecutionImproveOutput({
    triage: 'use_case_fix',
    findings: [{ record_id: 1000, issue: '预期缺少提示', field: 'expected', evidence: '备注里不存在的原文' }],
    expected: '页面提示密码错误',
  }, [1000], new Map([[1000, '点击登录后页面没有提示，按钮无反应']]));
  assert.ok(result);
  assert.equal(result!.findings[0].evidence, '');
});
