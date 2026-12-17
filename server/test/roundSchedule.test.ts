import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { scanRoundSchedules } from '../src/services/roundSchedule.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

/** 种子：创建者用户 + 项目/版本 + 5 个轮次覆盖到期/超期/远期/已关闭场景（以扫描日 2026-01-05 为基准）。 */
function seedScheduleScenarios(db: Database.Database): void {
  db.exec(`
    INSERT INTO users (id, username, password_hash, display_name, role) VALUES (1, 'owner', 'x', '负责人', 'admin');
    INSERT INTO projects (id, name) VALUES (1, 'P');
    INSERT INTO versions (id, project_id, name, created_by_user_id) VALUES (1, 1, 'V1', 1);
    -- 明天到期(01-06) / 今天到期(01-05) / 超期2天(01-03) / 下周(01-12, 不提醒) / 已关闭超期(不提醒)
    INSERT INTO rounds (id, version_id, name, status, end_at) VALUES
      (1, 1, '明日到期轮', 'running', '2026-01-06'),
      (2, 1, '今日到期轮', 'running', '2026-01-05'),
      (3, 1, '超期轮', 'running', '2026-01-03'),
      (4, 1, '远期轮', 'running', '2026-01-12'),
      (5, 1, '已关闭轮', 'closed', '2026-01-02');
  `);
}

test('scanRoundSchedules：到期与超期生成提醒，远期与已关闭不提醒', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  seedScheduleScenarios(db);
  const created = await scanRoundSchedules(adb, '2026-01-05');
  // 3 条：明日/今日到期各 1 + 超期 1；已关闭轮不提醒
  assert.equal(created, 3);
  const rows = db.prepare(`SELECT type, title FROM notifications ORDER BY id`).all() as any[];
  assert.deepEqual(rows.map((row) => row.type), ['round_due_soon', 'round_due_soon', 'round_overdue']);
  assert.match(rows[2].title, /已超期 2 天/);
});

test('scanRoundSchedules：同一天重复扫描去重，次日可再次提醒', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  seedScheduleScenarios(db);
  assert.equal(await scanRoundSchedules(adb, '2026-01-05'), 3);
  assert.equal(await scanRoundSchedules(adb, '2026-01-05'), 0);
  // 超期天数变化后标题不同，允许再次提醒
  assert.equal(await scanRoundSchedules(adb, '2026-01-06'), 3);
});
