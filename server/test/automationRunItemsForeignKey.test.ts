import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { automationRunItemsForeignKeyRepair } from '../src/db/migrations/092-automation-run-items-fk-repair.js';

/**
 * 迁移 092 回归：旧库的 automation_run_items 残留指向已删资产表的外键时，
 * 清空回收站（cases 级联删除）会报「no such table: main.automation_asset_revisions」。
 */

type SeedOptions = { assetColumns?: boolean };

function seedLegacyDb(options: SeedOptions = {}): Database.Database {
  const { assetColumns = true } = options;
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY);
    CREATE TABLE cases (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, deleted_at TEXT);
    CREATE TABLE automation_runs (id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE automation_assets (id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE automation_asset_revisions (id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE automation_run_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      asset_id INTEGER REFERENCES automation_assets(id) ON DELETE SET NULL,
      revision_id INTEGER REFERENCES automation_asset_revisions(id) ON DELETE SET NULL,
      ${assetColumns ? "asset_type TEXT, source_snapshot TEXT NOT NULL DEFAULT ''," : ''}
      status TEXT NOT NULL DEFAULT 'queued',
      result TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      response_data TEXT NOT NULL DEFAULT '{}',
      log_text TEXT NOT NULL DEFAULT '',
      artifacts TEXT NOT NULL DEFAULT '[]',
      started_at TEXT,
      finished_at TEXT,
      UNIQUE(run_id, case_id)
    );
    INSERT INTO projects (id) VALUES (9);
    INSERT INTO cases (id, project_id, deleted_at) VALUES
      (1, 9, '2026-10-21 13:24:00'),
      (2, 9, NULL),
      (3, 9, '2026-10-21 13:25:00');
    INSERT INTO automation_runs (id) VALUES (1), (2);
    INSERT INTO automation_run_items (id, run_id, case_id, status, result, duration_ms)
      VALUES (1, 1, 1, 'completed', 'passed', 120),
             (2, 1, 2, 'completed', 'failed', 80),
             (3, 1, 3, 'completed', 'passed', 60),
             (17, 2, 2, 'queued', NULL, 0);
    DELETE FROM automation_run_items WHERE id = 17;
  `);
  // 083/085 的终态：旧资产表族已删除，run_items 的外键定义仍残留在表结构里
  db.exec(`DROP TABLE automation_assets; DROP TABLE automation_asset_revisions;`);
  return db;
}

function fkTargets(db: Database.Database): string[] {
  return (db.prepare(`PRAGMA foreign_key_list(automation_run_items)`).all() as { table: string }[])
    .map((fk) => fk.table)
    .sort();
}

test('清空回收站前复现悬挂外键错误，迁移后级联删除恢复正常', () => {
  const db = seedLegacyDb();
  assert.throws(
    () => db.prepare(`DELETE FROM cases WHERE project_id = ? AND deleted_at IS NOT NULL`).run(9),
    /no such table: main\.automation_asset_revisions/,
  );

  automationRunItemsForeignKeyRepair.up(db);

  assert.deepEqual(fkTargets(db), ['automation_runs', 'cases']);
  assert.deepEqual(db.prepare(`PRAGMA foreign_key_check`).all(), []);
  const info = db.prepare(`DELETE FROM cases WHERE project_id = ? AND deleted_at IS NOT NULL`).run(9);
  assert.equal(info.changes, 2);
  const remaining = db.prepare(`SELECT id, case_id FROM automation_run_items ORDER BY id`).all() as { id: number; case_id: number }[];
  assert.deepEqual(remaining, [{ id: 2, case_id: 2 }]);
  const indexNames = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_automation_items_%' ORDER BY name`)
    .all() as { name: string }[];
  assert.deepEqual(indexNames.map((row) => row.name), ['idx_automation_items_asset', 'idx_automation_items_run']);
  const seq = db.prepare(`SELECT seq FROM sqlite_sequence WHERE name='automation_run_items'`).get() as { seq: number };
  assert.equal(seq.seq, 17, 'AUTOINCREMENT 高水位不能被重建重置');
  db.close();
});

test('迁移幂等：已修复库重复执行为空操作', () => {
  const db = seedLegacyDb();
  automationRunItemsForeignKeyRepair.up(db);
  automationRunItemsForeignKeyRepair.up(db);
  assert.deepEqual(fkTargets(db), ['automation_runs', 'cases']);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM automation_run_items`).get() as { n: number }).n, 3);
  db.close();
});

test('旧库缺 asset_type/source_snapshot 时按基线默认值补齐并保留行数据', () => {
  const db = seedLegacyDb({ assetColumns: false });
  automationRunItemsForeignKeyRepair.up(db);
  const rows = db.prepare(`SELECT id, status, result, source_snapshot, asset_type, asset_id FROM automation_run_items ORDER BY id`).all() as Array<{
    id: number; status: string; result: string | null; source_snapshot: string; asset_type: string | null; asset_id: number | null;
  }>;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { id: 1, status: 'completed', result: 'passed', source_snapshot: '', asset_type: null, asset_id: null });
  assert.deepEqual(fkTargets(db), ['automation_runs', 'cases']);
  db.close();
});

test('表不存在时迁移为空操作', () => {
  const db = new Database(':memory:');
  automationRunItemsForeignKeyRepair.up(db);
  db.close();
});
