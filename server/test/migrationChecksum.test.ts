import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { runMigrations } from '../src/db/migrations.js';
import type { Migration } from '../src/db/migrations/types.js';

function openDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  return db;
}

test('新迁移记录 checksum，重复执行幂等', () => {
  const db = openDb();
  const migration: Migration = {
    version: 9001,
    name: 'fake',
    up(database) {
      database.exec('CREATE TABLE t1 (id INTEGER)');
    },
  };

  const checksums = { 9001: 'a'.repeat(64) };
  runMigrations(db, [migration], checksums);
  const row = db.prepare('SELECT checksum FROM schema_migrations WHERE version = 9001').get() as { checksum: string };
  assert.equal(row.checksum, checksums[9001]);

  runMigrations(db, [migration], checksums);
  const count = db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as { count: number };
  assert.equal(count.count, 1);
  db.close();
});

test('已应用迁移内容变更时启动失败', () => {
  const db = openDb();
  const original: Migration = {
    version: 9002,
    name: 'fake',
    up(database) {
      database.exec('CREATE TABLE t2 (id INTEGER)');
    },
  };
  runMigrations(db, [original], { 9002: 'b'.repeat(64) });

  const changed: Migration = {
    version: 9002,
    name: 'fake',
    up(database) {
      database.exec('CREATE TABLE t2 (id INTEGER, name TEXT)');
    },
  };
  assert.throws(() => runMigrations(db, [changed], { 9002: 'c'.repeat(64) }), /内容已变更/);
  db.close();
});

test('历史迁移 checksum 为空时保持兼容', () => {
  const db = openDb();
  runMigrations(db, []);
  db.prepare('INSERT INTO schema_migrations (version, name, checksum) VALUES (9003, ?, NULL)').run('legacy');

  const legacy: Migration = {
    version: 9003,
    name: 'legacy',
    up(database) {
      database.exec('CREATE TABLE t3 (id INTEGER)');
    },
  };
  runMigrations(db, [legacy], { 9003: 'd'.repeat(64) });

  const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 't3'").get();
  assert.equal(table, undefined, '已应用迁移不应重复执行');
  db.close();
});

test('旧版 schema_migrations 无 checksum 列时可平滑升级', () => {
  const db = openDb();
  db.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    )
  `);
  db.prepare('INSERT INTO schema_migrations (version, name) VALUES (9004, ?)').run('legacy');

  const legacy: Migration = {
    version: 9004,
    name: 'legacy',
    up(database) {
      database.exec('CREATE TABLE t4 (id INTEGER)');
    },
  };
  runMigrations(db, [legacy], { 9004: 'e'.repeat(64) });

  const row = db.prepare('SELECT checksum FROM schema_migrations WHERE version = 9004').get() as {
    checksum: string | null;
  };
  assert.equal(row.checksum, null, '历史迁移 checksum 允许为空');
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 't4'").get();
  assert.equal(table, undefined);
  db.close();
});

test('已应用版本在代码中缺失时启动失败', () => {
  const db = openDb();
  runMigrations(db, []);
  db.prepare('INSERT INTO schema_migrations (version, name, checksum) VALUES (9999, ?, NULL)').run('deleted');
  assert.throws(() => runMigrations(db, []), /代码中缺失/);
  db.close();
});

test('缺少内容指纹时启动失败（防止绕过生成器）', () => {
  const db = openDb();
  const migration: Migration = {
    version: 9005,
    name: 'unregistered',
    up(database) {
      database.exec('CREATE TABLE t5 (id INTEGER)');
    },
  };
  assert.throws(() => runMigrations(db, [migration], {}), /缺少内容指纹/);
  db.close();
});

test('指纹方案落地前的历史记录不因内容校验失败（开发库升级路径）', () => {
  const db = openDb();
  runMigrations(db, []);
  db.prepare(
    "INSERT INTO schema_migrations (version, name, checksum, checksum_scheme) VALUES (9006, 'legacy-wip', ?, NULL)",
  ).run('f'.repeat(64));

  const migration: Migration = {
    version: 9006,
    name: 'legacy-wip',
    up(database) {
      database.exec('CREATE TABLE t6 (id INTEGER)');
    },
  };
  runMigrations(db, [migration], { 9006: '0'.repeat(64) });

  const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 't6'").get();
  assert.equal(table, undefined, '已应用迁移不应重复执行');
  db.close();
});

test('新迁移记录指纹方案标记', () => {
  const db = openDb();
  const migration: Migration = {
    version: 9007,
    name: 'scheme',
    up(database) {
      database.exec('CREATE TABLE t7 (id INTEGER)');
    },
  };
  runMigrations(db, [migration], { 9007: '1'.repeat(64) });
  const row = db
    .prepare('SELECT checksum, checksum_scheme FROM schema_migrations WHERE version = 9007')
    .get() as { checksum: string; checksum_scheme: string };
  assert.equal(row.checksum, '1'.repeat(64));
  assert.equal(row.checksum_scheme, 'file-sha256-v1');
  db.close();
});
