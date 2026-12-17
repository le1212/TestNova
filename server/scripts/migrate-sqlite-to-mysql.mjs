#!/usr/bin/env node
/**
 * SQLite → MySQL 数据迁移（MySQL 迁移阶段 2）。
 *
 * 前提：目标库已执行 docs/mysql-schema.sql（表结构等价性已验证）。
 * 行为：
 * - 默认拒绝非空目标库；--truncate 时逐表 DELETE（不用 TRUNCATE：被外键引用的表会失败）
 * - 逐表流式读取（.iterate()），批次 INSERT，显式保留主键 ID
 * - SQLite 的空字符串日期按 NULL 写入 DATETIME；其余值原样绑定；BLOB 保持 Buffer
 * - 会话内关闭外键检查加速导入；导入后做行数核对与全量外键孤儿校验
 *
 * 用法：
 *   TCM_MYSQL_URL=mysql://user:pass@host:3306/db node scripts/migrate-sqlite-to-mysql.mjs [--sqlite data/tcm.db] [--batch 200] [--truncate] [--tables a,b]
 */
import Database from 'better-sqlite3';
import { argValue } from './lib/cli.mjs';
import mysql from 'mysql2/promise';
import { resolve } from 'node:path';

const sqlitePath = resolve(argValue('--sqlite', 'data/tcm.db'));
const batchSize = Math.max(1, Number(argValue('--batch', '200')) || 200);
const truncate = process.argv.includes('--truncate');
const onlyTables = argValue('--tables', '')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean);
const uri = process.env.TCM_MYSQL_URL;

if (!uri) {
  console.error('缺少 TCM_MYSQL_URL');
  process.exit(1);
}

const q = (name) => `\`${name}\``;
/** 统一日期值：ISO-8601（含 Z/偏移）转目标库时区（+08:00）墙钟时间，去掉小数秒。 */
function normalizeDateValue(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const iso = trimmed.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i);
  if (!iso) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return `${trimmed} 00:00:00`;
    return trimmed;
  }
  const [, date, time, , zone] = iso;
  if (!zone) return `${date} ${time}`;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return `${date} ${time}`;
  const shifted = new Date(parsed.getTime() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
}


const sq = (name) => `"${name}"`;

const source = new Database(sqlitePath, { readonly: true });
const target = await mysql.createConnection({ uri, multipleStatements: false });

try {
  const sourceTables = source.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  ).all().map((row) => row.name);
  const selected = onlyTables.length ? sourceTables.filter((name) => onlyTables.includes(name)) : sourceTables;

  const [targetRows] = await target.query(
    `SELECT TABLE_NAME AS name FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME`,
  );
  const targetTables = new Set(targetRows.map((row) => row.name));

  // 结构前置校验：表与列必须一一对应，避免"导入成功但字段少了一半"。
  for (const table of selected) {
    if (!targetTables.has(table)) throw new Error(`目标库缺少表：${table}`);
    const sourceColumns = source.prepare(`PRAGMA table_info(${sq(table)})`).all().map((row) => row.name).sort();
    const [mysqlColumns] = await target.query(
      `SELECT COLUMN_NAME AS name FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [table],
    );
    const targetColumns = mysqlColumns.map((row) => row.name).sort();
    if (sourceColumns.join(',') !== targetColumns.join(',')) {
      throw new Error(`表 ${table} 列不一致：sqlite=[${sourceColumns}] mysql=[${targetColumns}]`);
    }
  }

  if (truncate) {
    await target.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const table of selected) await target.query(`DELETE FROM ${q(table)}`);
    console.log(`[migrate] 已清空 ${selected.length} 张目标表`);
  } else {
    // information_schema.TABLE_ROWS 是估算值，逐表精确核对
    const nonEmpty = [];
    for (const table of selected) {
      const [exact] = await target.query(`SELECT COUNT(*) AS n FROM ${q(table)}`);
      if (Number(exact[0].n) === 0) continue;
      // bootstrap 会写入 version=0 的 mysql-baseline 标记；它不是业务数据，不阻止首次导入。
      if (table === 'schema_migrations') {
        const [rows] = await target.query(`SELECT version, name FROM ${q(table)}`);
        const onlyBaseline = rows.length === 1 && Number(rows[0].version) === 0 && rows[0].name === 'mysql-baseline';
        if (onlyBaseline) continue;
      }
      nonEmpty.push(`${table}=${exact[0].n}`);
    }
    if (nonEmpty.length) throw new Error(`目标表非空，拒绝导入（可用 --truncate）：${nonEmpty.slice(0, 10).join(', ')}`);
  }

  await target.query('SET FOREIGN_KEY_CHECKS = 0');
  await target.query('SET UNIQUE_CHECKS = 0');

  // 数据导入期间必须没有触发器：否则历史用例/需求会灌满脏队列，历史通知会生成飞书/企微事件。
  // 触发器在迁移完成后由 scripts/mysql-apply-triggers.ts 重新应用。
  const [existingTriggers] = await target.query(
    `SELECT TRIGGER_NAME AS name FROM information_schema.triggers WHERE TRIGGER_SCHEMA = DATABASE()`,
  );
  for (const trigger of existingTriggers) {
    await target.query(`DROP TRIGGER IF EXISTS \`${trigger.name}\``);
  }
  if (existingTriggers.length) console.log(`[migrate] 已临时移除 ${existingTriggers.length} 个触发器（迁移后需重新应用）`);

  const [datetimeRows] = await target.query(
    `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE() AND DATA_TYPE = 'datetime'`,
  );
  const datetimeColumns = new Map();
  for (const row of datetimeRows) {
    if (!datetimeColumns.has(row.tableName)) datetimeColumns.set(row.tableName, new Set());
    datetimeColumns.get(row.tableName).add(row.columnName);
  }

  const startedAt = Date.now();
  let totalRows = 0;
  const countMismatch = [];

  for (const table of selected) {
    const columns = source.prepare(`PRAGMA table_info(${sq(table)})`).all().map((row) => row.name);
    const dateColumns = datetimeColumns.get(table) || new Set();
    const [before] = await target.query(`SELECT COUNT(*) AS n FROM ${q(table)}`);
    const startCount = Number(before[0].n);

    await target.beginTransaction();
    try {
      const select = source.prepare(`SELECT ${columns.map(sq).join(', ')} FROM ${sq(table)}`);
      let batch = [];
      const flush = async () => {
        if (!batch.length) return;
        await target.query(
          `INSERT INTO ${q(table)} (${columns.map(q).join(', ')}) VALUES ?`,
          [batch],
        );
        batch = [];
      };
      for (const row of select.iterate()) {
        const values = columns.map((column) => {
          const value = row[column];
          if (value === undefined) return null;
          if (dateColumns.has(column)) return normalizeDateValue(value);
          return value;
        });
        batch.push(values);
        if (batch.length >= batchSize) await flush();
      }
      await flush();
      await target.commit();
    } catch (error) {
      await target.rollback();
      throw new Error(`表 ${table} 导入失败：${error.message}`);
    }

    const [after] = await target.query(`SELECT COUNT(*) AS n FROM ${q(table)}`);
    const sourceCount = source.prepare(`SELECT COUNT(*) AS n FROM ${sq(table)}`).get().n;
    const targetCount = Number(after[0].n) - startCount;
    if (targetCount !== Number(sourceCount)) {
      countMismatch.push({ table, source: Number(sourceCount), imported: targetCount });
    }
    totalRows += targetCount;
    if (targetCount > 0) console.log(`[migrate] ${table}: ${targetCount} 行`);
  }

  await target.query('SET UNIQUE_CHECKS = 1');
  await target.query('SET FOREIGN_KEY_CHECKS = 1');

  if (countMismatch.length) throw new Error(`行数核对失败：${JSON.stringify(countMismatch.slice(0, 10))}`);

  // 全量外键孤儿校验：按外键分组读取源结构，逐条 anti-join。
  const fkGroups = new Map();
  // 部分导入（--tables）时只校验本次导入的表，避免把未迁移表的空目标当成孤儿。
  for (const table of selected) {
    for (const fk of source.prepare(`PRAGMA foreign_key_list(${sq(table)})`).all()) {
      if (!selected.includes(fk.table)) continue;
      const key = `${table}->${fk.table}#${fk.id}`;
      if (!fkGroups.has(key)) fkGroups.set(key, { child: table, parent: fk.table, pairs: [] });
      fkGroups.get(key).pairs.push({ from: fk.from, to: fk.to });
    }
  }
  const orphans = [];
  for (const fk of fkGroups.values()) {
    const on = fk.pairs.map((pair) => `p.${q(pair.to)} = c.${q(pair.from)}`).join(' AND ');
    const childNotNull = fk.pairs.map((pair) => `c.${q(pair.from)} IS NOT NULL`).join(' AND ');
    const [rows] = await target.query(
      `SELECT COUNT(*) AS n FROM ${q(fk.child)} c LEFT JOIN ${q(fk.parent)} p ON ${on} WHERE ${childNotNull} AND p.${q(fk.pairs[0].to)} IS NULL`,
    );
    if (Number(rows[0].n) > 0) orphans.push({ child: fk.child, parent: fk.parent, count: Number(rows[0].n) });
  }
  if (orphans.length) throw new Error(`外键孤儿记录：${JSON.stringify(orphans.slice(0, 10))}`);

  console.log(`[migrate] 完成：${selected.length} 表 / ${totalRows} 行，外键孤儿 0，耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
} finally {
  await target.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => undefined);
  await target.query('SET UNIQUE_CHECKS = 1').catch(() => undefined);
  await target.end().catch(() => undefined);
  source.close();
}
