#!/usr/bin/env node
/**
 * SQLite ↔ MySQL 迁移一致性校验（阶段 2 验收脚本）。
 *
 * 逐表核对：表/列集合、行数、数值 ID 总和、TEXT 列的 UTF-8 字节总量（防截断/丢行）、
 * DATETIME 列的非空计数（SQLite 空串在迁移时按 NULL 写入，因此比较非空条数）。
 * 字节总量用 SQLite `LENGTH(CAST(col AS BLOB))` 对 MySQL `LENGTH(col)`：
 * 文本里的 NUL 不会让 SQLite 的字符 LENGTH() 提前截断，能真实反映是否丢内容。
 *
 * 用法：
 *   TCM_MYSQL_URL=mysql://user:pass@host:3306/db node scripts/verify-mysql-migration.mjs [--sqlite data/tcm.db]
 */
import Database from 'better-sqlite3';
import { argValue } from './lib/cli.mjs';
import mysql from 'mysql2/promise';
import { resolve } from 'node:path';

const sqlitePath = resolve(argValue('--sqlite', 'data/tcm.db'));
const uri = process.env.TCM_MYSQL_URL;
if (!uri) {
  console.error('缺少 TCM_MYSQL_URL');
  process.exit(1);
}

const q = (name) => `\`${name}\``;
const sq = (name) => `"${name}"`;

const source = new Database(sqlitePath, { readonly: true });
const target = await mysql.createConnection({ uri });

try {
  const tables = source.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  ).all().map((row) => row.name);
  const [targetRows] = await target.query(
    `SELECT TABLE_NAME AS name FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE()`,
  );
  const targetTables = new Set(targetRows.map((row) => row.name));

  const diffs = [];
  for (const table of tables) {
    if (!targetTables.has(table)) {
      diffs.push({ table, issue: 'missing_table' });
      continue;
    }
    const columns = source.prepare(`PRAGMA table_info(${sq(table)})`).all();
    const [mysqlColumns] = await target.query(
      `SELECT COLUMN_NAME AS name, DATA_TYPE AS dataType FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [table],
    );
    const targetTypeOf = new Map(mysqlColumns.map((column) => [column.name, column.dataType]));
    const sourceColumns = columns.map((column) => column.name).sort();
    const targetColumns = mysqlColumns.map((column) => column.name).sort();
    if (sourceColumns.join(',') !== targetColumns.join(',')) {
      diffs.push({ table, issue: 'column_mismatch' });
      continue;
    }

    const datetimeColumns = columns.filter((column) => targetTypeOf.get(column.name) === 'datetime').map((column) => column.name);
    const textColumns = columns
      .filter((column) => /TEXT/i.test(column.type) && !datetimeColumns.includes(column.name))
      .map((column) => column.name);
    const idColumn = columns.find((column) => column.name === 'id' && /INTEGER/i.test(column.type));

    const sumBytes = (expression) => textColumns.map((column) => expression(column)).join(' + ') || '0';
    // MySQL 基线会写入 version=0 的 mysql-baseline 标记；它不是从 SQLite 迁移的数据，校验时排除。
    const markerFilter = table === 'schema_migrations' ? ' WHERE version <> 0' : '';
    const sqliteRow = source.prepare(
      `SELECT COUNT(*) AS n,
              ${idColumn ? 'SUM("id")' : '0'} AS id_sum,
              (${sumBytes((column) => `SUM(LENGTH(CAST(${sq(column)} AS BLOB)))`)}) AS text_bytes
       FROM ${sq(table)}`,
    ).get();
    const [mysqlRow] = await target.query(
      `SELECT COUNT(*) AS n,
              ${idColumn ? 'SUM(id)' : '0'} AS id_sum,
              (${sumBytes((column) => `SUM(LENGTH(${q(column)}))`)}) AS text_bytes
       FROM ${q(table)}${markerFilter}`,
    );
    const expected = [Number(sqliteRow.n || 0), Number(sqliteRow.id_sum || 0), Number(sqliteRow.text_bytes || 0)];
    const actual = [Number(mysqlRow[0].n || 0), Number(mysqlRow[0].id_sum || 0), Number(mysqlRow[0].text_bytes || 0)];
    if (expected.join('|') !== actual.join('|')) {
      diffs.push({ table, issue: 'data_mismatch', expected, actual });
    }

    for (const column of datetimeColumns) {
      const sourceCount = Number(source.prepare(
        `SELECT COUNT(*) AS n FROM ${sq(table)} WHERE ${sq(column)} IS NOT NULL AND ${sq(column)} <> ''`,
      ).get().n);
      const [targetCount] = await target.query(
        `SELECT COUNT(*) AS n FROM ${q(table)} WHERE ${q(column)} IS NOT NULL${table === 'schema_migrations' ? ' AND version <> 0' : ''}`,
      );
      if (sourceCount !== Number(targetCount[0].n)) {
        diffs.push({ table, column, issue: 'datetime_count', expected: sourceCount, actual: Number(targetCount[0].n) });
      }
    }
  }

  if (diffs.length) {
    console.error(`[verify] 不一致 ${diffs.length} 项`);
    for (const diff of diffs.slice(0, 30)) console.error(JSON.stringify(diff));
    process.exit(1);
  }
  console.log(`[verify] 通过：${tables.length} 张表的行数/ID 总和/文本字节总量/日期非空计数与 SQLite 完全一致`);
} finally {
  await target.end().catch(() => undefined);
  source.close();
}
