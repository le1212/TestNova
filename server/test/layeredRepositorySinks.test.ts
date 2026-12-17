/**
 * 本轮 SQL 下沉的仓储聚焦回归：验证从服务层搬出的 SQL/行映射仍保持原语义。
 * 覆盖 extractionTasks / decisionRuns / defectComments / backupJson / zentao / automation 调度仓储。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { createAsyncDatabase } from '../src/db/async.js';
import * as backupRepo from '../src/db/sqlite/backupJson.js';
import * as decisionRepo from '../src/modules/decisions/repositories/decisionRuns.js';
import * as defectCommentsRepo from '../src/modules/defects/repositories/comments.js';
import * as extractionRepo from '../src/modules/tasks/repositories/extractionTasks.js';
import * as zentaoRepo from '../src/modules/defects/repositories/zentao.js';
import * as automationSchedule from '../src/modules/automation/repositories/schedules.js';

function fixture() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, 'P')`).run();
  db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1, 'alice', 'Alice', 'x', 'member')`).run();
  db.prepare(`INSERT INTO defects (id, project_id, defect_no, title) VALUES (1, 1, 'BUG-1', '缺陷')`).run();
  return db;
}

test('extractionTasks 仓储：创建、读取、进度、终态与幂等键', async () => {
  const db = fixture();
  const database = createAsyncDatabase(db);
  const id = await extractionRepo.insertExtractionTask({
    projectId: 1,
    requirementId: 0,
    createdByUserId: 1,
    kind: 'case_generation',
    scopeJson: '{"points":[]}',
    progressJson: '{"done":0,"total":0}',
    requestKey: '1:1:key',
    origin: 'ai_panel',
    model: 'm',
    promptVersion: 'v1',
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
  }, database);
  assert.ok(id > 0);
  const row = await extractionRepo.findExtractionTaskById(id, database);
  assert.equal(row?.kind, 'case_generation');
  assert.equal(row?.request_key, '1:1:key');
  assert.equal((await extractionRepo.findExtractionTaskByRequestKey('1:1:key', database))?.id, id);

  await extractionRepo.updateExtractionTaskProgress(id, '{"done":1,"total":2}', '2026-01-01 00:00:01', database);
  assert.equal((await extractionRepo.findExtractionTaskById(id, database))?.progress_json, '{"done":1,"total":2}');

  assert.equal(await extractionRepo.finishRunningExtractionTask(id, 'succeeded', {
    resultJson: '[]',
    failuresJson: null,
    updatedAt: '2026-01-01 00:00:02',
    finishedAt: '2026-01-01 00:00:02',
  }, database), true);
  assert.equal(await extractionRepo.finishRunningExtractionTask(id, 'failed', {
    error: 'late',
    updatedAt: '2026-01-01 00:00:03',
    finishedAt: '2026-01-01 00:00:03',
  }, database), false); // 非 running 不可重复收敛
  assert.equal((await extractionRepo.findExtractionTaskById(id, database))?.status, 'succeeded');
});

test('decisionRuns 仓储：写入并读取最近一次成功结论', async () => {
  const db = fixture();
  const database = createAsyncDatabase(db);
  const runId = await decisionRepo.insertDecisionRun({
    scenario: 'case_executability',
    scenarioVersion: 'v1',
    projectId: 1,
    entityType: 'case',
    entityId: 10,
    stateSnapshot: '{}',
    sourceHash: 'h1',
    outputJson: '{"ok":true}',
    model: 'm',
    latencyMs: 12,
    inputTokens: 3,
    outputTokens: 4,
    createdByUserId: null,
  }, database);
  assert.ok(runId > 0);
  const view = await decisionRepo.findLatestDecisionRun('case', 10, 'case_executability', database);
  assert.equal(view?.id, runId);
  assert.deepEqual(view?.output, { ok: true });
  assert.equal(view?.source_hash, 'h1');
});

test('defectComments 仓储：评论写入与 @提及用户匹配', async () => {
  const db = fixture();
  const database = createAsyncDatabase(db);
  await defectCommentsRepo.insertDefectComment({
    defectId: 1,
    userId: 1,
    content: 'hi',
    attachments: '[]',
  }, database);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM defect_comments WHERE defect_id = 1`).get() as { n: number }).n, 1);
  assert.equal((await defectCommentsRepo.findUserByMention('alice', database))?.id, 1);
  assert.equal((await defectCommentsRepo.findUserByMention('Alice', database))?.id, 1);
});

test('backupJson 仓储：业务表枚举与同步逐行读取', () => {
  const db = fixture();
  const tables = backupRepo.listBackupTableNamesSync(db);
  assert.ok(tables.includes('defects'));
  assert.ok(!tables.some((name) => name.startsWith('sqlite_')));
  const rows = [...backupRepo.iterateBackupRowsSync('defects', db)];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, '缺陷');
});

test('zentao 仓储：拉取写入、external_no 匹配与连接状态回写', async () => {
  const db = fixture();
  const database = createAsyncDatabase(db);
  db.prepare(`INSERT INTO zentao_connections (project_id, base_url, api_code, api_key_encrypted, product_id, enabled) VALUES (1, 'http://z', 'c', 'k', 1, 1)`).run();
  const connection = await zentaoRepo.findEnabledZentaoConnection(1, database);
  assert.ok(connection);

  const defectId = await zentaoRepo.insertZentaoDefect({
    projectId: 1,
    defectNo: 'TEMP-1',
    externalNo: 'ZENTAO-9',
    title: '禅道缺陷',
    description: '',
    severity: 'high',
    priority: 'P1',
    status: 'in_progress',
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
  }, database);
  const match = await zentaoRepo.findZentaoDefectByExternalNo(1, 'ZENTAO-9', database);
  assert.equal(match?.id, defectId);
  await zentaoRepo.markZentaoConnectionSync({ id: connection!.id, syncedAt: '2026-01-01 00:00:01', status: 'ok', error: null, updatedAt: '2026-01-01 00:00:01' }, database);
  assert.equal((db.prepare(`SELECT last_sync_status FROM zentao_connections WHERE id = ?`).get(connection!.id) as { last_sync_status: string }).last_sync_status, 'ok');
});

test('automation 仓储：到期任务扫描字段与节拍推进', async () => {
  const db = fixture();
  const database = createAsyncDatabase(db);
  db.prepare(`INSERT INTO automation_schedules (id, project_id, name, scenario_ids, environment_name, continue_on_failure, enabled, schedule_kind, schedule_config, next_run_at, created_by_user_id)
    VALUES (1, 1, '每日', '[1]', '默认', 1, 1, 'daily', '{"time":"09:00"}', 100, 1)`).run();
  const due = await automationSchedule.listDueSchedules(200, database);
  assert.equal(due.length, 1);
  assert.equal(due[0].name, '每日');
  await automationSchedule.advanceScheduleClock({ id: 1, nextRunAt: 300, lastRunAt: '2026-01-01 00:00:00', updatedAt: '2026-01-01 00:00:00' }, database);
  const row = db.prepare(`SELECT next_run_at FROM automation_schedules WHERE id = 1`).get() as { next_run_at: number };
  assert.equal(row.next_run_at, 300);
  assert.equal(await automationSchedule.findPendingScheduleRun(1, database), undefined);
});
