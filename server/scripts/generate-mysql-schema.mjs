#!/usr/bin/env node
/**
 * 从现有 SQLite 最终结构生成 MySQL 8.0 基线 DDL（MySQL 迁移阶段 2）。
 *
 * 只读打开 SQLite 库（默认 server/data/tcm.db），读取 sqlite_master 的最终结构，
 * 输出可在空库执行的 MySQL DDL。它不是"再写一份 schema"：生成的 SQL 仅作为 MySQL
 * 新库基线/结构对照物，SQLite 迁移文件保持 append-only 不动。
 *
 * 映射规则（逐条对应 inventory 里的方言清单）：
 * - INTEGER → BIGINT；INTEGER PRIMARY KEY AUTOINCREMENT → BIGINT AUTO_INCREMENT + 表级主键
 * - REAL → DOUBLE；BLOB → LONGBLOB
 * - TEXT 参与索引/唯一键/主键/外键 → VARCHAR（按 3072 字节索引预算收窄，上限 512）；其余 → LONGTEXT
 * - TEXT 且默认值为 datetime('now','localtime') → DATETIME DEFAULT CURRENT_TIMESTAMP
 * - 字符串默认值：LONGTEXT 用表达式默认 DEFAULT ('x')（MySQL 8.0.13+），VARCHAR 用普通默认
 * - 列内 UNIQUE / REFERENCES 提升为表级唯一键 / 外键约束
 * - 部分索引（WHERE ...）丢弃 WHERE（MySQL 无部分索引；唯一索引的多 NULL 语义等价）
 * - 表达式索引（COALESCE(...)）输出 MySQL 函数索引语法 (expr)
 * - 标识符统一反引号（key/value 等是 MySQL 保留字）
 * - 触发器不生成（RAG/事件触发器需按 MySQL 语法单独重写）
 *
 * 用法：
 *   node scripts/generate-mysql-schema.mjs [--sqlite data/tcm.db] [--out ../docs/mysql-schema.sql]
 */
import Database from 'better-sqlite3';
import { argValue } from './lib/cli.mjs';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(HERE, '..');

const sqlitePath = resolve(SERVER, argValue('--sqlite', 'data/tcm.db'));
const outPath = resolve(SERVER, argValue('--out', '../docs/mysql-schema.sql'));
const db = new Database(sqlitePath, { readonly: true });

/** utf8mb4 索引键字节上限（InnoDB DYNAMIC）。 */
const MAX_KEY_BYTES = 3072;
const MAX_VARCHAR = 512;
const MIN_VARCHAR = 64;

const q = (name) => `\`${name}\``;
const unquote = (name) => name.trim().replace(/^["'`]|["'`]$/g, '');

/** 顶层逗号切分：忽略括号与引号内的逗号。 */
function splitTopLevel(text) {
  const items = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        if (text[i + 1] === quote) i += 1;
        else quote = '';
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ',' && depth === 0) {
      items.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) items.push(tail);
  return items;
}

/** 从 openParenIndex 处的 '(' 找到匹配的 ')'（跳过引号内容）。 */
function matchingParen(text, openParenIndex) {
  let depth = 0;
  let quote = '';
  for (let i = openParenIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        if (text[i + 1] === quote) i += 1;
        else quote = '';
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function bodyOf(sql, table) {
  const open = sql.indexOf('(', sql.indexOf(table) + table.length);
  const close = sql.lastIndexOf(')');
  return sql.slice(open + 1, close);
}

function keyColumns(item) {
  return item.slice(item.indexOf('(') + 1, item.lastIndexOf(')'))
    .split(',')
    .map((column) => unquote(column.trim()));
}

const COLUMN_RE = /^["'`]?([A-Za-z_]\w*)["'`]?\s+(INTEGER|TEXT|REAL|NUMERIC|BLOB|BOOLEAN)\b([\s\S]*)$/i;
const FK_RE = /\bREFERENCES\s+"?([A-Za-z_]\w*)"?\s*\(\s*"?([A-Za-z_]\w*)"?\s*\)((?:\s+ON\s+(?:DELETE|UPDATE)\s+(?:CASCADE|SET\s+NULL|SET\s+DEFAULT|RESTRICT|NO\s+ACTION))*)/i;
const DATETIME_DEFAULT_RE = /\bDEFAULT\s+\(?\s*datetime\s*\(\s*'now'\s*,\s*'localtime'\s*\)\s*\)?/i;
const DEFAULT_RE = /\bDEFAULT\s+(\(?\s*'((?:''|[^'])*)'\s*\)?|[-+]?\d+(?:\.\d+)?|\bNULL\b)/i;

const tables = db.prepare(
  `SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid`,
).all();
const indexRows = db.prepare(
  `SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'`,
).all();
const triggers = db.prepare(`SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name`).all();

/** table → items（表体顶层片段）。 */
const tableItems = new Map();
/** table → 列 → 原始类型。 */
const columnTypes = new Map();
/** table → 列集合：参与索引/主键/唯一键/外键。 */
const indexedColumns = new Map();
/** table → 列 → VARCHAR 长度上限（由索引字节预算收窄）。 */
const textLengths = new Map();

function markIndexed(table, column) {
  if (!indexedColumns.has(table)) indexedColumns.set(table, new Set());
  indexedColumns.get(table).add(unquote(column));
}
function columnTypeOf(table, column) {
  return columnTypes.get(table)?.get(unquote(column)) || '';
}

for (const table of tables) {
  const items = splitTopLevel(bodyOf(table.sql, table.name));
  tableItems.set(table.name, items);
  const types = new Map();
  for (const item of items) {
    const match = item.match(COLUMN_RE);
    if (match) types.set(match[1], match[2].toUpperCase());
  }
  columnTypes.set(table.name, types);
}

/** 解析 CREATE INDEX：返回 { name, table, unique, parts:[{column}|{expr}], partial }。 */
function parseIndex(row) {
  const onMatch = row.sql.match(/ON\s+"?([A-Za-z_]\w*)"?\s*\(/i);
  if (!onMatch) return null;
  const open = onMatch.index + onMatch[0].length - 1;
  const close = matchingParen(row.sql, open);
  if (close < 0) return null;
  const inner = row.sql.slice(open + 1, close);
  const parts = splitTopLevel(inner).map((part) => {
    const plain = part.match(/^["'`]?([A-Za-z_]\w*)["'`]?(\s+(?:ASC|DESC))?$/i);
    if (plain) return { column: unquote(plain[1]), direction: plain[2] ? ` ${plain[2].trim().toUpperCase()}` : '' };
    return { expr: part.trim() };
  });
  return {
    name: row.name,
    table: onMatch[1],
    unique: /^CREATE\s+UNIQUE\s+INDEX/i.test(row.sql),
    parts,
    partial: /\s+WHERE\s+/i.test(row.sql.slice(close + 1)),
  };
}

const indexes = indexRows.map(parseIndex).filter(Boolean);
const partialIndexes = indexes.filter((index) => index.partial).map((index) => index.name);

/** 收集每张表的"键组"（主键/唯一键/索引），用于按 3072 字节预算分配 VARCHAR 长度。 */
const keyGroups = new Map();
function addKeyGroup(table, columns) {
  if (!columns.length) return;
  if (!keyGroups.has(table)) keyGroups.set(table, []);
  keyGroups.get(table).push({ columns });
}

for (const [table, items] of tableItems) {
  for (const item of items) {
    if (/^PRIMARY\s+KEY\s*\(/i.test(item) || /^UNIQUE\s*\(/i.test(item)) {
      const columns = keyColumns(item).map(unquote);
      columns.forEach((column) => markIndexed(table, column));
      addKeyGroup(table, columns);
      continue;
    }
    const match = item.match(COLUMN_RE);
    if (!match) continue;
    if (/\bPRIMARY\s+KEY\b/i.test(match[3]) || /\bUNIQUE\b/i.test(match[3]) || FK_RE.test(match[3])) {
      markIndexed(table, match[1]);
      addKeyGroup(table, [match[1]]);
    }
  }
}
for (const index of indexes) {
  const columns = index.parts.filter((part) => part.column).map((part) => part.column);
  columns.forEach((column) => markIndexed(index.table, column));
  addKeyGroup(index.table, columns);
}

/**
 * 分配 VARCHAR 长度：同一列可能出现在多个复合索引里，取最紧的预算值。
 * 非文本列按 8 字节计（BIGINT/DATETIME/DOUBLE 都在此量级），每个文本列 4 字节/字符。
 */
for (const [table, groups] of keyGroups) {
  for (const group of groups) {
    const textColumns = group.columns.filter((column) => columnTypeOf(table, column) === 'TEXT');
    if (!textColumns.length) continue;
    const others = group.columns.length - textColumns.length;
    const budget = MAX_KEY_BYTES - others * 8 - 16;
    const perColumn = Math.max(MIN_VARCHAR, Math.min(MAX_VARCHAR, Math.floor(budget / (4 * textColumns.length))));
    for (const column of textColumns) {
      if (!textLengths.has(table)) textLengths.set(table, new Map());
      const current = textLengths.get(table).get(column) ?? MAX_VARCHAR;
      textLengths.get(table).set(column, Math.min(current, perColumn));
    }
  }
}

const tableConstraints = [];
const createTables = [];

function mapColumnType(table, column, rawType, isAuto, isIndexed, datetimeDefault) {
  if (rawType === 'INTEGER') return isAuto ? 'BIGINT NOT NULL AUTO_INCREMENT' : 'BIGINT';
  if (rawType === 'REAL') return 'DOUBLE';
  if (rawType === 'NUMERIC') return 'DECIMAL(20,6)';
  if (rawType === 'BLOB') return 'LONGBLOB';
  if (rawType === 'BOOLEAN') return 'TINYINT(1)';
  if (rawType === 'TEXT') {
    if (datetimeDefault) return 'DATETIME';
    const length = textLengths.get(table)?.get(column) ?? MAX_VARCHAR;
    return isIndexed ? `VARCHAR(${length})` : 'LONGTEXT';
  }
  return rawType;
}

for (const table of tables) {
  const items = tableItems.get(table.name);
  const columnDefs = [];
  const uniqueKeys = [];
  const foreignKeys = [];
  const primaryKeys = [];
  let tablePrimaryKey = null;

  for (const item of items) {
    if (/^PRIMARY\s+KEY\s*\(/i.test(item)) {
      tablePrimaryKey = `PRIMARY KEY (${keyColumns(item).map(q).join(', ')})`;
      continue;
    }
    if (/^UNIQUE\s*\(/i.test(item)) {
      const columns = keyColumns(item);
      uniqueKeys.push({ columns, name: `uk_${table.name}_${uniqueKeys.length + 1}`.slice(0, 64) });
      continue;
    }
    if (/^(CHECK|CONSTRAINT|FOREIGN\s+KEY)\b/i.test(item)) {
      tableConstraints.push({ table: table.name, sql: item });
      continue;
    }
    const match = item.match(COLUMN_RE);
    if (!match) {
      console.warn(`[mysql-schema] 跳过无法识别的列定义：${table.name} :: ${item.slice(0, 80)}`);
      continue;
    }
    const [, name, , rest] = match;
    if (/\bPRIMARY\s+KEY\b/i.test(rest)) primaryKeys.push(name);
    if (/\bUNIQUE\b/i.test(rest)) uniqueKeys.push({ columns: [name], name: `uk_${table.name}_${name}`.slice(0, 64) });
    columnDefs.push({ name, rawType: match[2].toUpperCase(), rest });
  }

  const columnLines = [];
  for (const { name, rawType, rest: originalRest } of columnDefs) {
    let rest = originalRest;
    const isAuto = /\bPRIMARY\s+KEY\s+AUTOINCREMENT\b/i.test(rest);
    rest = rest.replace(/\bPRIMARY\s+KEY\s+AUTOINCREMENT\b/i, '').replace(/\bPRIMARY\s+KEY\b/i, '');

    if (/\bUNIQUE\b/i.test(rest)) rest = rest.replace(/\bUNIQUE\b/i, '');
    const fkMatch = rest.match(FK_RE);
    if (fkMatch) {
      rest = rest.replace(fkMatch[0], '');
      foreignKeys.push({
        name: `fk_${table.name}_${name}`.slice(0, 64),
        column: name,
        refTable: fkMatch[1],
        refColumn: fkMatch[2],
        actions: fkMatch[3].replace(/\s+/g, ' ').trim(),
      });
    }

    const datetimeDefault = DATETIME_DEFAULT_RE.test(rest);
    if (datetimeDefault) rest = rest.replace(DATETIME_DEFAULT_RE, '');
    const defaultMatch = rest.match(DEFAULT_RE);
    let defaultValue = null;
    if (defaultMatch) {
      rest = rest.replace(defaultMatch[0], '');
      defaultValue = defaultMatch[0].replace(/^DEFAULT\s+/i, '').trim();
    }
    rest = rest.replace(/\bCOLLATE\s+[A-Za-z_]\w*/gi, '');

    // 列内 CHECK：SQLite 允许写在列定义上，MySQL 同样支持列级 CHECK，原样保留。
    const inlineChecks = [];
    for (;;) {
      const checkAt = rest.search(/\bCHECK\s*\(/i);
      if (checkAt < 0) break;
      const openParen = rest.indexOf('(', checkAt);
      const closeParen = matchingParen(rest, openParen);
      if (closeParen < 0) break;
      inlineChecks.push(rest.slice(checkAt, closeParen + 1).replace(/\s+/g, ' ').trim());
      rest = rest.slice(0, checkAt) + rest.slice(closeParen + 1);
    }

    const notNull = /\bNOT\s+NULL\b/i.test(rest);
    const indexed = indexedColumns.get(table.name)?.has(name) || false;
    const type = mapColumnType(table.name, name, rawType, isAuto, indexed, datetimeDefault);

    let defaultSql = '';
    if (datetimeDefault) {
      defaultSql = ' DEFAULT CURRENT_TIMESTAMP';
    } else if (defaultValue && !/^NULL$/i.test(defaultValue)) {
      defaultSql = type === 'LONGTEXT' || type === 'LONGBLOB' ? ` DEFAULT (${defaultValue})` : ` DEFAULT ${defaultValue}`;
    }
    const nullSql = isAuto ? '' : notNull ? ' NOT NULL' : '';
    const checkSql = inlineChecks.length ? ` ${inlineChecks.join(' ')}` : '';
    columnLines.push(`  ${q(name)} ${type}${nullSql}${defaultSql}${checkSql}`);
  }

  const constraints = [
    ...(tablePrimaryKey ? [tablePrimaryKey] : primaryKeys.map((name) => `PRIMARY KEY (${q(name)})`)),
    ...uniqueKeys.map((key) => `UNIQUE KEY ${q(key.name)} (${key.columns.map(q).join(', ')})`),
    ...foreignKeys.map((fk) => `CONSTRAINT ${q(fk.name)} FOREIGN KEY (${q(fk.column)}) REFERENCES ${q(fk.refTable)} (${q(fk.refColumn)})${fk.actions ? ` ${fk.actions}` : ''}`),
    ...tableConstraints.filter((item) => item.table === table.name).map((item) => item.sql),
  ];
  const lines = [...columnLines, ...constraints.map((constraint) => `  ${constraint}`)];
  createTables.push(
    `CREATE TABLE IF NOT EXISTS ${q(table.name)} (\n${lines.join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;`,
  );
}

const indexSql = indexes.map((index) => {
  const parts = index.parts.map((part) => {
    if (part.column) return `${q(part.column)}${part.direction}`;
    return `(${part.expr})`; // MySQL 函数索引必须再包一层括号
  });
  return `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${q(index.name)} ON ${q(index.table)} (${parts.join(', ')});`;
});

const displaySqlitePath = sqlitePath.startsWith(SERVER) ? sqlitePath.slice(SERVER.length + 1) : sqlitePath;
const header = [
  '-- MySQL 8.0 基线（由 server/scripts/generate-mysql-schema.mjs 从 SQLite 最终结构生成，勿手改）',
  `-- 源库：${displaySqlitePath}`,
  `-- 表 ${tables.length} / 索引 ${indexSql.length} / 触发器跳过 ${triggers.length}（需按 MySQL 语法单独重写）`,
  `-- 部分索引已丢弃 WHERE：${partialIndexes.length ? partialIndexes.join(', ') : '无'}`,
  '',
  'SET NAMES utf8mb4;',
  'SET FOREIGN_KEY_CHECKS = 0;',
  '',
];
const footer = ['', 'SET FOREIGN_KEY_CHECKS = 1;', ''];
const sql = [...header, ...createTables, '', ...indexSql, ...footer].join('\n');
writeFileSync(outPath, sql);

// 运行时基线模块：生产环境不依赖 docs/ 目录，bootstrap 直接 import 该字符串。
const baselineModulePath = join(SERVER, 'src', 'db', 'mysqlBaseline.ts');
const baselineModule = [
  '// 自动生成，勿手改：node scripts/generate-mysql-schema.mjs（与 docs/mysql-schema.sql 同源）',
  `export const MYSQL_BASELINE_TABLES = ${tables.length};`,
  `export const MYSQL_BASELINE_INDEXES = ${indexSql.length};`,
  `export const MYSQL_BASELINE_TRIGGERS = ${triggers.length};`,
  `export const MYSQL_BASELINE_SQL = ${JSON.stringify(sql)};`,
  '',
].join('\n');
writeFileSync(baselineModulePath, baselineModule);
db.close();

console.log(`[mysql-schema] 已生成 ${outPath} 与 ${baselineModulePath}`);
console.log(`[mysql-schema] 表 ${tables.length}，索引 ${indexSql.length}，部分索引归一 ${partialIndexes.length}，触发器待重写 ${triggers.length}`);
if (triggers.length) console.log('[mysql-schema] 待重写触发器：', triggers.map((item) => item.name).join(', '));
