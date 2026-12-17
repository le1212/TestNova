import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { evaluateRoundExitCriteria, parseExitCriteriaValue, DEFAULT_EXIT_CRITERIA } from '../src/modules/execution/public.js';
import { wrapSyncDatabase } from '../src/db/async.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

/** 种子：项目/版本/两个用例（直挂两个需求点）/一个轮次。 */
function seedRound(db: Database.Database, exitCriteria: string | null = null): void {
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'P');
    INSERT INTO requirements (id, project_id, name) VALUES (1, 1, '登录需求');
    INSERT INTO requirement_points (id, requirement_id, title) VALUES (11, 1, '密码登录'), (12, 1, '验证码登录');
    INSERT INTO versions (id, project_id, name) VALUES (1, 1, 'V1');
    INSERT INTO cases (id, project_id, title, requirement_point_id) VALUES (100, 1, '用例A', 11), (101, 1, '用例B', 12);
    INSERT INTO rounds (id, version_id, name) VALUES (1, 1, '第一轮');
    INSERT INTO round_cases (round_id, case_id, sort) VALUES (1, 100, 0), (1, 101, 1);
  `);
  if (exitCriteria) {
    db.prepare(`UPDATE rounds SET exit_criteria = ? WHERE id = 1`).run(exitCriteria);
  }
}

function addInstance(db: Database.Database, caseId: number, result: string): number {
  // 结果实例与执行记录同建：defect_exec_records 外键指向 exec_records
  const recordId = Number(db.prepare(
    `INSERT INTO exec_records (case_id, round_id, result) VALUES (?, 1, ?)`
  ).run(caseId, result).lastInsertRowid);
  db.prepare(
    `INSERT INTO round_case_execution (round_id, case_id, endpoint_id, result, source, latest_record_id) VALUES (1, ?, NULL, ?, 'manual', ?)`
  ).run(caseId, result, recordId);
  return recordId;
}

function addOpenDefect(db: Database.Database, id: number, priority: string, execRecordId: number, status = 'acknowledged'): void {
  db.prepare(
    `INSERT INTO defects (id, project_id, defect_no, title, priority, status) VALUES (?, 1, ?, ?, ?, ?)`
  ).run(id, `D-${id}`, `缺陷${id}`, priority, status);
  db.prepare(`INSERT INTO defect_exec_records (defect_id, exec_record_id) VALUES (?, ?)`).run(id, execRecordId);
}

function loadRound(db: Database.Database): any {
  return db.prepare(`SELECT id, exit_criteria FROM rounds WHERE id = 1`).get();
}

test('parseExitCriteriaValue：空值清空、对象规范化、非法抛错', async () => {
  assert.equal(parseExitCriteriaValue(null), null);
  assert.equal(parseExitCriteriaValue(''), null);
  assert.deepEqual(JSON.parse(parseExitCriteriaValue({ min_exec_rate: 90 })!), { min_exec_rate: 90, max_open_p0: null, max_open_p1: null });
  assert.deepEqual(JSON.parse(parseExitCriteriaValue('{"max_open_p1":2}')!), { min_exec_rate: null, max_open_p0: null, max_open_p1: 2 });
  assert.throws(() => parseExitCriteriaValue('not-json'), /准出准则/);
  assert.throws(() => parseExitCriteriaValue({ min_exec_rate: 120 }), /准出准则/);
  assert.throws(() => parseExitCriteriaValue({ max_open_p0: -1 }), /准出准则/);
  assert.equal(DEFAULT_EXIT_CRITERIA.min_exec_rate, 100);
});

test('默认准则：全部执行且无开放缺陷 → 无差距', async () => {
  const db = createDatabase();
  seedRound(db);
  addInstance(db, 100, 'passed');
  addInstance(db, 101, 'failed');
  const evaluation = await evaluateRoundExitCriteria(wrapSyncDatabase(db), loadRound(db));
  assert.equal(evaluation.metrics.exec_rate, 100);
  assert.deepEqual(evaluation.gaps, []);
  assert.equal(evaluation.criteria.min_exec_rate, 100);
});

test('默认准则：有未执行实例 → 执行率差距', async () => {
  const db = createDatabase();
  seedRound(db);
  addInstance(db, 100, 'passed');
  const evaluation = await evaluateRoundExitCriteria(wrapSyncDatabase(db), loadRound(db));
  assert.equal(evaluation.metrics.exec_rate, 50);
  assert.deepEqual(evaluation.gaps.map((gap) => gap.key), ['min_exec_rate']);
  assert.equal(evaluation.metrics.open_p0, 0);
  assert.equal(evaluation.metrics.open_p1, 0);
});

test('默认准则：开放 P0/P1 缺陷 → 缺陷差距；P2 不计闸', async () => {
  const db = createDatabase();
  seedRound(db);
  addInstance(db, 100, 'passed');
  const failedRecord = addInstance(db, 101, 'failed');
  addOpenDefect(db, 1, 'P0', failedRecord);
  addOpenDefect(db, 2, 'P2', failedRecord);
  addOpenDefect(db, 3, 'P1', failedRecord);
  const evaluation = await evaluateRoundExitCriteria(wrapSyncDatabase(db), loadRound(db));
  // 两条实例都已执行（失败也算执行），执行率无差距
  assert.equal(evaluation.metrics.exec_rate, 100);
  assert.deepEqual(evaluation.gaps.map((gap) => gap.key), ['max_open_p0', 'max_open_p1']);
  assert.equal(evaluation.metrics.open_p0, 1);
  assert.equal(evaluation.metrics.open_p1, 1);
});

test('已关闭/软删缺陷不计入开放口径；轮内实例直挂的缺陷也统计', async () => {
  const db = createDatabase();
  seedRound(db);
  const record = addInstance(db, 100, 'failed');
  addInstance(db, 101, 'passed');
  addOpenDefect(db, 1, 'P0', record, 'closed');
  addOpenDefect(db, 2, 'P1', record);
  db.prepare(`UPDATE defects SET deleted_at = datetime('now','localtime') WHERE id = 2`).run();
  // 未挂执行记录，只通过 round_case_execution.defect_id 关联
  db.prepare(`INSERT INTO defects (id, project_id, defect_no, title, priority, status) VALUES (3, 1, 'D-3', '缺陷3', 'P1', 'new')`).run();
  db.prepare(`UPDATE round_case_execution SET defect_id = 3 WHERE latest_record_id = ?`).run(record);
  const evaluation = await evaluateRoundExitCriteria(wrapSyncDatabase(db), loadRound(db));
  assert.deepEqual(evaluation.gaps.map((gap) => gap.key), ['max_open_p1']);
  assert.equal(evaluation.metrics.open_p0, 0);
  assert.equal(evaluation.metrics.open_p1, 1);
});

test('自定义准则：字段 null = 不设闸，达标判定按显式阈值', async () => {
  const db = createDatabase();
  seedRound(db, JSON.stringify({ min_exec_rate: null, max_open_p0: null, max_open_p1: 2 }));
  const record = addInstance(db, 100, 'failed');
  addOpenDefect(db, 1, 'P1', record);
  const evaluation = await evaluateRoundExitCriteria(wrapSyncDatabase(db), loadRound(db));
  assert.equal(evaluation.criteria.min_exec_rate, null);
  // 执行率 50% 但不设闸；P1 1 个 ≤ 2 → 无差距
  assert.deepEqual(evaluation.gaps, []);
  assert.equal(evaluation.metrics.exec_rate, 50);
});

test('需求点覆盖为信息性指标：已执行用例挂的点计入覆盖', async () => {
  const db = createDatabase();
  seedRound(db);
  addInstance(db, 100, 'passed');
  const evaluation = await evaluateRoundExitCriteria(wrapSyncDatabase(db), loadRound(db));
  assert.equal(evaluation.metrics.point_total, 2);
  assert.equal(evaluation.metrics.point_executed, 1);
});

test('损坏的 exit_criteria JSON 回退默认闸', async () => {
  const db = createDatabase();
  seedRound(db, '{broken');
  addInstance(db, 100, 'passed');
  const evaluation = await evaluateRoundExitCriteria(wrapSyncDatabase(db), loadRound(db));
  assert.equal(evaluation.criteria.min_exec_rate, 100);
  assert.deepEqual(evaluation.gaps.map((gap) => gap.key), ['min_exec_rate']);
});
