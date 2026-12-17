import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { migrations } from '../src/db/migrations/index.js';

type Db = Database.Database;

const baselineFixture = JSON.parse(
  readFileSync(new URL('./fixtures/schema-baseline.json', import.meta.url), 'utf8'),
) as { objects: Array<{ type: string; name: string; tblName: string; sql: string | null }> };

function openDb(): Db {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  return db;
}

function objects(db: Db) {
  return db
    .prepare(
      `SELECT type, name, tbl_name AS tblName, sql
       FROM sqlite_master
       WHERE name NOT LIKE 'sqlite_%'
       ORDER BY type, name`,
    )
    .all() as Array<{ type: string; name: string; tblName: string; sql: string | null }>;
}

function tableColumns(db: Db, table: string): string[] {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>)
    .map((row) => row.name)
    .sort();
}

test('initializeSchema 幂等，基线表齐全', () => {
  const db = openDb();
  initializeSchema(db);

  const baseline = objects(db);
  assert.deepEqual(baseline, baselineFixture.objects, '基线结构与 fixture 不一致，拆分不得改变 SQL');
  const tables = baseline.filter((item) => item.type === 'table').map((item) => item.name);
  assert.ok(tables.length >= 60, `基线表数量异常：${tables.length}`);
  for (const table of ['users', 'projects', 'cases', 'exec_records', 'defects', 'ai_work_tasks']) {
    assert.ok(tables.includes(table), `基线缺少表：${table}`);
  }

  initializeSchema(db);
  assert.deepEqual(objects(db), baseline, 'initializeSchema 重复执行后结构发生变化');
  db.close();
});

test('全量迁移可执行、幂等，且不丢失基线表/列', () => {
  const db = openDb();
  initializeSchema(db);

  const baseline = objects(db);
  const baselineTables = baseline.filter((item) => item.type === 'table').map((item) => item.name);
  const baselineColumns = new Map(baselineTables.map((table) => [table, tableColumns(db, table)]));

  runMigrations(db);

  const applied = db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as { count: number };
  assert.equal(applied.count, migrations.length, 'schema_migrations 记录数与迁移数组长度不一致');

  const after = objects(db);
  const afterTables = new Set(after.filter((item) => item.type === 'table').map((item) => item.name));
  for (const table of baselineTables) {
    assert.ok(afterTables.has(table), `迁移后基线表丢失：${table}`);
    const afterColumns = new Set(tableColumns(db, table));
    for (const column of baselineColumns.get(table) || []) {
      assert.ok(afterColumns.has(column), `迁移后基线列丢失：${table}.${column}`);
    }
  }

  runMigrations(db);
  assert.deepEqual(objects(db), after, 'runMigrations 重复执行后结构发生变化');
  db.close();
});

test('迁移版本唯一且按升序注册', () => {
  const versions = migrations.map((migration) => migration.version);
  assert.equal(new Set(versions).size, versions.length, '存在重复迁移版本');
  for (let index = 1; index < versions.length; index += 1) {
    assert.ok(
      versions[index] > versions[index - 1],
      `迁移注册顺序错误：${versions[index - 1]} -> ${versions[index]}`,
    );
  }
});
