/**
 * 轮次创建回归：
 * 1. 用例与端实例按批量语句冻结（一次往返写入，不逐用例循环）；
 * 2. 同一版本已有 running 轮次时，事务内复核拒绝重复创建（远程 MySQL 卡顿后重复点击的实战缺陷）。
 */
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { wrapSyncDatabase } from '../src/db/async.js';
import {
  createRoundFromVersion,
  RoundRunningConflictError,
} from '../src/modules/execution/services/rounds.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

/** 种子：版本内两个用例，100 标注端 A，101 不分端。 */
function seed(db: Database.Database): void {
  db.exec(`
    INSERT INTO users (id, username, password_hash, role, display_name) VALUES (1, 'admin', 'x', 'admin', '管理员');
    INSERT INTO projects (id, name) VALUES (1, '轮次项目');
    INSERT INTO versions (id, project_id, name, created_by_user_id) VALUES (1, 1, 'V1', 1);
    INSERT INTO project_endpoints (id, project_id, endpoint_key, name, enabled) VALUES (10, 1, 'web', '端A', 1);
    INSERT INTO cases (id, project_id, title, steps, tags, custom) VALUES
      (100, 1, '用例一', '["步骤"]', '[]', '{}'),
      (101, 1, '用例二', '["步骤"]', '[]', '{}');
    INSERT INTO version_cases (version_id, case_id) VALUES (1, 100), (1, 101);
    INSERT INTO case_endpoints (case_id, endpoint_id) VALUES (100, 10);
  `);
}

test('createRoundFromVersion：批量冻结用例与端实例，重复创建返回冲突', async () => {
  const db = createDatabase();
  seed(db);
  const database = wrapSyncDatabase(db);

  const created = await createRoundFromVersion(1, '冻结轮次', '测试员', [], undefined, {}, database);
  assert.equal(created.case_count, 2);

  const roundCases = await database.all<{ case_id: number }>(
    'SELECT case_id FROM round_cases WHERE round_id = ? ORDER BY sort',
    [created.id],
  );
  assert.deepEqual(roundCases.map((row) => Number(row.case_id)), [100, 101]);

  // 端实例：100 只在端 A 上实例化，101 未标注适用端 → 不分端实例
  const states = await database.all<{ case_id: number; endpoint_id: number | null }>(
    'SELECT case_id, endpoint_id FROM round_case_execution WHERE round_id = ? ORDER BY case_id',
    [created.id],
  );
  assert.deepEqual(
    states.map((row) => [Number(row.case_id), row.endpoint_id === null ? null : Number(row.endpoint_id)]),
    [[100, 10], [101, null]],
  );

  // 同一版本重复创建：事务内复核命中 running 轮次，返回冲突并携带已有轮次 id
  await assert.rejects(
    () => createRoundFromVersion(1, '重复轮次', '测试员', [], undefined, {}, database),
    (error: unknown) => error instanceof RoundRunningConflictError && error.roundId === created.id,
  );
  assert.equal(
    Number((await database.get<{ n: number }>('SELECT COUNT(*) AS n FROM rounds'))?.n),
    1,
  );
});
