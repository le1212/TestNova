#!/usr/bin/env node
/**
 * 从 SQLite 触发器生成 MySQL 8.0 触发器（阶段 2）。
 *
 * 覆盖：19 个 RAG 脏队列触发器 + 2 个通知→飞书/企微事件触发器。
 * 关键差异处理：
 * - INSERT OR IGNORE → INSERT IGNORE
 * - datetime('now','localtime','-120 seconds') → (NOW() - INTERVAL 120 SECOND)
 * - || 字符串拼接 → CONCAT(...)
 * - SQLite `UPDATE OF col1, col2` → MySQL 无此语法：改 AFTER UPDATE + IF NOT (OLD.col <=> NEW.col …) 守卫
 * - 多语句体统一包 BEGIN … END（MySQL 触发器内不能修改本表，这些触发器只写 other 表，允许）
 *
 * 生成物：
 * - docs/mysql-triggers.sql（人工阅读）
 * - src/db/mysqlTriggers.ts（运行时语句数组；每条 CREATE 是完整语句，不要按分号拆分）
 *
 * 用法：node scripts/generate-mysql-triggers.mjs [--sqlite data/tcm.db]
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(HERE, '..');
const argValue = (flag, fallback) => {
  const index = process.argv.indexOf(flag);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const sqlitePath = resolve(SERVER, argValue('--sqlite', 'data/tcm.db'));
const db = new Database(sqlitePath, { readonly: true });

const DEDUP_OLD = /NEW\.project_id\s*\|\|\s*'\|'\s*\|\|\s*NEW\.type\s*\|\|\s*'\|'\s*\|\|\s*IFNULL\(NEW\.defect_id,\s*0\)\s*\|\|\s*'\|'\s*\|\|\s*IFNULL\(NEW\.case_id,\s*0\)\s*\|\|\s*'\|'\s*\|\|\s*NEW\.title\s*\|\|\s*'\|'\s*\|\|\s*NEW\.content/gi;
const DEDUP_NEW = "CONCAT(NEW.project_id, '|', NEW.type, '|', IFNULL(NEW.defect_id, 0), '|', IFNULL(NEW.case_id, 0), '|', NEW.title, '|', NEW.content)";

/** 顶层分号拆分（忽略括号与引号）。 */
function splitStatements(body) {
  const statements = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      if (ch === quote) {
        if (body[i + 1] === quote) i += 1;
        else quote = '';
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ';' && depth === 0) {
      const statement = body.slice(start, i).trim();
      if (statement) statements.push(statement);
      start = i + 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

function transformStatement(statement) {
  let out = statement.replace(/\bINSERT\s+OR\s+IGNORE\b/gi, 'INSERT IGNORE');
  out = out.replace(/datetime\s*\(\s*'now'\s*,\s*'localtime'\s*,\s*'-120 seconds'\s*\)/gi, '(NOW() - INTERVAL 120 SECOND)');
  out = out.replace(DEDUP_OLD, DEDUP_NEW);
  if (/\|\|/.test(out)) throw new Error(`触发器语句仍含 ||：${out.slice(0, 120)}`);
  return `  ${out};`;
}

const triggers = db.prepare(`SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name`).all();
const created = [];
const drops = [];

for (const trigger of triggers) {
  const match = trigger.sql.match(
    /^CREATE\s+TRIGGER\s+"?([A-Za-z_]\w*)"?\s+(BEFORE|AFTER)\s+(INSERT|UPDATE(?:\s+OF\s+([\w\s,]+))?|DELETE)\s+ON\s+"?([A-Za-z_]\w*)"?\s+BEGIN([\s\S]*)\bEND\s*$/i,
  );
  if (!match) throw new Error(`无法解析触发器 ${trigger.name}`);
  const [, name, timing, eventSpec, updateColumns, table, rawBody] = match;
  const updateOf = updateColumns
    ? updateColumns.split(',').map((column) => column.trim()).filter(Boolean)
    : [];
  const statements = splitStatements(rawBody).map(transformStatement);
  let body = statements.join('\n');
  if (updateOf.length) {
    const guard = updateOf.map((column) => `OLD.\`${column}\` <=> NEW.\`${column}\``).join(' AND ');
    body = `  IF NOT (${guard}) THEN\n${body}\n  END IF;`;
  }
  const event = eventSpec.toUpperCase().startsWith('UPDATE') ? 'UPDATE' : eventSpec.toUpperCase();
  drops.push(`DROP TRIGGER IF EXISTS \`${name}\``);
  created.push(`CREATE TRIGGER \`${name}\` ${timing} ${event} ON \`${table}\` FOR EACH ROW\nBEGIN\n${body}\nEND`);
}

db.close();

const statements = [...drops, ...created];
const runtimeModule = [
  '// 自动生成，勿手改：node scripts/generate-mysql-triggers.mjs（与 docs/mysql-triggers.sql 同源）',
  `export const MYSQL_TRIGGER_COUNT = ${triggers.length};`,
  'export const MYSQL_TRIGGER_STATEMENTS: readonly string[] = [',
  ...statements.map((statement) => `  ${JSON.stringify(statement)},`),
  '];',
  '',
].join('\n');
writeFileSync(resolve(SERVER, 'src/db/mysqlTriggers.ts'), runtimeModule);

const doc = [
  '-- MySQL 8.0 触发器（由 server/scripts/generate-mysql-triggers.mjs 从 SQLite 触发器生成，勿手改）',
  `-- 共 ${triggers.length} 个；每条 CREATE TRIGGER 是完整语句（内含分号），执行时不要按分号拆分`,
  '-- 执行顺序：数据迁移完成后再应用，避免导入历史数据时触发脏队列/历史通知事件',
  '',
  statements.join(';\n\n'),
  ';',
  '',
].join('\n');
writeFileSync(resolve(SERVER, '../docs/mysql-triggers.sql'), doc);

console.log(`[mysql-triggers] ${triggers.length} 个触发器 → docs/mysql-triggers.sql 与 src/db/mysqlTriggers.ts`);
