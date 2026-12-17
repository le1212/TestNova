import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';

type Db = Database.Database;

const legacySchemaSql = readFileSync(
  new URL('./fixtures/schema-initial-2026-08-26.sql', import.meta.url),
  'utf8',
);

function openDb(): Db {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  return db;
}

function quote(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function tableShape(db: Db, table: string) {
  const columns = db.prepare(`PRAGMA table_info(${quote(table)})`).all() as Array<{
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
    pk: number;
  }>;
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${quote(table)})`).all() as Array<{
    table: string;
    from: string;
    to: string;
    on_update: string;
    on_delete: string;
  }>;
  return {
    columns: columns
      .map((column) => ({
        name: column.name,
        type: column.type,
        notnull: column.notnull,
        dflt: column.dflt_value,
        pk: column.pk,
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
    foreignKeys: foreignKeys
      .map((fk) => ({
        table: fk.table,
        from: fk.from,
        to: fk.to,
        onUpdate: fk.on_update,
        onDelete: fk.on_delete,
      }))
      .sort((left, right) => `${left.from}|${left.table}`.localeCompare(`${right.from}|${right.table}`)),
  };
}

function indexShape(db: Db) {
  const indexes = db.prepare(
    `SELECT name, tbl_name AS tblName FROM sqlite_master
     WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  ).all() as Array<{ name: string; tblName: string }>;
  return indexes.map((index) => {
    const columns = db.prepare(`PRAGMA index_info(${quote(index.name)})`).all() as Array<{
      seqno: number;
      name: string;
    }>;
    const list = db.prepare(`PRAGMA index_list(${quote(index.tblName)})`).all() as Array<{
      name: string;
      unique: number;
    }>;
    return {
      name: index.name,
      table: index.tblName,
      unique: list.find((item) => item.name === index.name)?.unique ?? 0,
      columns: columns.sort((left, right) => left.seqno - right.seqno).map((column) => column.name),
    };
  });
}

function schemaShape(db: Db) {
  const tables = db.prepare(
    `SELECT name FROM sqlite_master
     WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  ).all() as Array<{ name: string }>;
  return {
    tables: Object.fromEntries(tables.map((table) => [table.name, tableShape(db, table.name)])),
    indexes: indexShape(db),
  };
}

test('初始基线 + 全量迁移 与 当前基线 + 全量迁移 结构等价', () => {
  const legacyDb = openDb();
  legacyDb.exec(legacySchemaSql);
  runMigrations(legacyDb);

  const currentDb = openDb();
  initializeSchema(currentDb);
  runMigrations(currentDb);

  assert.deepEqual(schemaShape(legacyDb), schemaShape(currentDb));
  legacyDb.close();
  currentDb.close();
});
