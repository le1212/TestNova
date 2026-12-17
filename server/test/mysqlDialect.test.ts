/**
 * SQLite → MySQL 方言翻译：只覆盖可安全对应的构造。
 * 这里锁死翻译结果与 kind（upsert / insert_ignore / replace），避免回归时静默改变语义。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { translateSqliteSql } from '../src/db/mysqlDialect.js';

test('datetime/date now：localtime 与 UTC 变体都翻译', () => {
  assert.equal(
    translateSqliteSql("UPDATE t SET updated_at = datetime('now','localtime')").sql,
    'UPDATE t SET updated_at = NOW()',
  );
  assert.equal(translateSqliteSql("SELECT datetime('now')").sql, 'SELECT NOW()');
  assert.equal(translateSqliteSql("SELECT date('now','localtime')").sql, 'SELECT CURDATE()');
});

test('ON CONFLICT DO UPDATE：转 ON DUPLICATE KEY UPDATE，excluded 转 VALUES', () => {
  const translated = translateSqliteSql(
    `INSERT INTO t (a, b, n) VALUES (?, ?, ?) ON CONFLICT(a, b) DO UPDATE SET n = excluded.n, b = excluded.b`,
  );
  assert.equal(translated.kind, 'upsert');
  assert.equal(
    translated.sql,
    `INSERT INTO t (a, b, n) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE n = VALUES(n), b = VALUES(b)`,
  );
});

test('ON CONFLICT DO UPDATE：函数式冲突目标（COALESCE）括号平衡', () => {
  const translated = translateSqliteSql(
    `INSERT INTO t (round_id, case_id, endpoint_id, n) VALUES (?, ?, ?, ?)
     ON CONFLICT(round_id, case_id, COALESCE(endpoint_id, 0)) DO UPDATE SET n = excluded.n`,
  );
  assert.equal(translated.kind, 'upsert');
  assert.match(translated.sql, /ON DUPLICATE KEY UPDATE n = VALUES\(n\)/);
  assert.ok(!translated.sql.includes('COALESCE(endpoint_id, 0)) DO UPDATE'));
});

test('ON CONFLICT DO NOTHING：简单目标用首列自赋值', () => {
  const translated = translateSqliteSql(
    `INSERT INTO org_members(org_id, user_id, role_id) VALUES (?, ?, ?) ON CONFLICT(org_id, user_id, role_id) DO NOTHING`,
  );
  assert.equal(translated.kind, 'insert_ignore');
  assert.equal(translated.sql.trim(), 'INSERT IGNORE INTO org_members(org_id, user_id, role_id) VALUES (?, ?, ?)');
});

test('ON CONFLICT DO NOTHING：函数式目标回退到 INSERT 首列', () => {
  const translated = translateSqliteSql(
    `INSERT INTO t (round_id, case_id, endpoint_id) VALUES (?, ?, ?)
     ON CONFLICT(round_id, COALESCE(endpoint_id, 0)) DO NOTHING`,
  );
  assert.equal(translated.kind, 'insert_ignore');
  assert.match(translated.sql, /^INSERT IGNORE INTO t \(round_id, case_id, endpoint_id\)/);
});

test('INSERT OR IGNORE / INSERT OR REPLACE 与 COLLATE NOCASE', () => {
  const ignore = translateSqliteSql('INSERT OR IGNORE INTO t (a) VALUES (?)');
  assert.equal(ignore.kind, 'insert_ignore');
  assert.equal(ignore.sql, 'INSERT IGNORE INTO t (a) VALUES (?)');

  const replace = translateSqliteSql('INSERT OR REPLACE INTO t (a) VALUES (?)');
  assert.equal(replace.kind, 'replace');
  assert.equal(replace.sql, 'REPLACE INTO t (a) VALUES (?)');

  assert.equal(
    translateSqliteSql("SELECT * FROM t WHERE name COLLATE NOCASE = ?").sql,
    'SELECT * FROM t WHERE name COLLATE utf8mb4_general_ci = ?',
  );
});

test('普通 SQL 不改写', () => {
  const translated = translateSqliteSql('SELECT id, title FROM cases WHERE project_id = ? AND deleted_at IS NULL');
  assert.equal(translated.kind, 'plain');
  assert.equal(translated.sql, 'SELECT id, title FROM cases WHERE project_id = ? AND deleted_at IS NULL');
});

test('julianday：比较/秒差/暂停时长/天数转换', () => {
  assert.equal(
    translateSqliteSql(`SELECT 1 FROM defects d WHERE julianday('now','localtime') - julianday(d.created_at) > 14`).sql,
    'SELECT 1 FROM defects d WHERE TIMESTAMPDIFF(SECOND, d.created_at, NOW()) > 14 * 86400',
  );
  assert.equal(
    translateSqliteSql(`SELECT (julianday(d.first_response_at) - julianday(d.created_at)) * 86400 AS s`).sql,
    'SELECT TIMESTAMPDIFF(SECOND, d.created_at, d.first_response_at) AS s',
  );
  assert.equal(
    translateSqliteSql(`SELECT (julianday(d.resolved_at) - julianday(d.created_at) - COALESCE(d.sla_paused_seconds, 0) / 86400.0) * 86400 AS s`).sql,
    'SELECT (TIMESTAMPDIFF(SECOND, d.created_at, d.resolved_at) - COALESCE(d.sla_paused_seconds, 0)) AS s',
  );
  assert.equal(
    translateSqliteSql(`SELECT CAST((julianday('now','localtime') - julianday(d.created_at)) AS INTEGER) AS age_days`).sql,
    'SELECT FLOOR(TIMESTAMPDIFF(SECOND, d.created_at, NOW()) / 86400) AS age_days',
  );
  assert.equal(
    translateSqliteSql(`SELECT CAST(julianday('now') - julianday('2026-12-01') AS INTEGER) + 1 AS n`).sql,
    "SELECT FLOOR(TIMESTAMPDIFF(SECOND, '2026-12-01', NOW()) / 86400) + 1 AS n",
  );
});

test('date 表达式与 json_each 成员判断', () => {
  const dateSql = translateSqliteSql(
    `SELECT 1 WHERE date('2026-11-01') < date('2026-12-01', '+' || (CAST(julianday('now') - julianday('2026-12-01') AS INTEGER) + 1) || ' days')`,
  ).sql;
  assert.equal(
    dateSql,
    "SELECT 1 WHERE DATE('2026-11-01') < DATE_ADD(DATE('2026-12-01'), INTERVAL ((FLOOR(TIMESTAMPDIFF(SECOND, '2026-12-01', NOW()) / 86400) + 1)) DAY)",
  );
  assert.equal(
    translateSqliteSql(`SELECT 1 FROM cases c WHERE EXISTS (SELECT 1 FROM json_each(c.tags) WHERE json_each.value = ?)`).sql,
    'SELECT 1 FROM cases c WHERE JSON_CONTAINS(c.tags, JSON_QUOTE(?))',
  );
  // MySQL 没有 json_array_length，必须翻译成 JSON_LENGTH，否则 MCP 配置列表运行时 500；
  // 非数组（对象/标量）在 SQLite 下返回 0，MySQL JSON_LENGTH 语义不同，必须用 JSON_TYPE 对齐。
  assert.equal(
    translateSqliteSql(
      `SELECT COALESCE(json_array_length(c.tools_json), 0) AS tool_count FROM mcp_configs m LEFT JOIN mcp_capabilities c ON c.mcp_id = m.id`,
    ).sql,
    `SELECT COALESCE(IF(JSON_TYPE(c.tools_json) = 'ARRAY', JSON_LENGTH(c.tools_json), 0), 0) AS tool_count FROM mcp_configs m LEFT JOIN mcp_capabilities c ON c.mcp_id = m.id`,
  );
});

test('date/datetime 常量修饰符、start of month、weekday 与嵌套 CAST', () => {
  assert.equal(
    translateSqliteSql(`SELECT date('now', '-13 days')`).sql,
    'SELECT DATE_ADD(CURDATE(), INTERVAL -13 DAY)',
  );
  assert.equal(
    translateSqliteSql(`SELECT date(date, '+1 day') FROM dates`).sql,
    'SELECT DATE_ADD(DATE(date), INTERVAL +1 DAY) FROM dates',
  );
  assert.equal(
    translateSqliteSql(`SELECT datetime('now','localtime','+24 hours')`).sql,
    'SELECT DATE_ADD(NOW(), INTERVAL +24 HOUR)',
  );
  assert.equal(
    translateSqliteSql(`SELECT date('now','start of month')`).sql,
    'SELECT DATE_SUB(CURDATE(), INTERVAL DAYOFMONTH(CURDATE()) - 1 DAY)',
  );
  assert.equal(
    translateSqliteSql(`SELECT date('now','-6 days','weekday 1')`).sql,
    'SELECT DATE_ADD(DATE_SUB(CURDATE(), INTERVAL 6 DAY), INTERVAL (7 - WEEKDAY(DATE_SUB(CURDATE(), INTERVAL 6 DAY)) + 1) % 7 DAY)',
  );
  assert.equal(
    translateSqliteSql(`SELECT CAST(JSON_EXTRACT(x, '$.a') AS INTEGER) FROM t`).sql,
    "SELECT CAST(JSON_EXTRACT(x, '$.a') AS SIGNED) FROM t",
  );
});
