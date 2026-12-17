/**
 * MySQL 基线结构冒烟（阶段 2 验收脚本）。
 *
 * 前提：目标库已执行 docs/mysql-schema.sql；通过 TCM_MYSQL_URL 提供连接串。
 * 验证点：MySQL 适配层读写、DATETIME 字符串回读、LONGTEXT 大文本、事务回滚、
 * FOUND_ROWS 的 changes 口径、外键与 CHECK 约束在 MySQL 下确实生效。
 * 只创建并清理自己的探测行（schema_probe_*）。
 *
 * 运行：TCM_MYSQL_URL=mysql://user:pass@host:3306/db npx tsx scripts/mysql-schema-smoke.ts
 */
import assert from 'node:assert/strict';
import { createMysqlDatabase, openMysqlPool } from '../src/db/mysql.js';

const uri = process.env.TCM_MYSQL_URL;
if (!uri) {
  console.error('缺少 TCM_MYSQL_URL，例如 mysql://user:pass@host:3306/db');
  process.exit(1);
}

const pool = openMysqlPool(uri, 4);
const db = createMysqlDatabase(pool);
const suffix = Date.now().toString(36);
const username = `schema_probe_${suffix}`;
const projectCode = `PROBE_${suffix}`;
let projectId = 0;

try {
  const user = await db.run(
    'INSERT INTO users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)',
    [username, 'probe', '结构探测', 'member'],
  );
  assert.equal(user.changes, 1);
  assert.ok(user.lastInsertRowid > 0);
  console.log('PASS 用户写入与自增 ID');

  const same = await db.run('UPDATE users SET display_name = ? WHERE username = ?', ['结构探测', username]);
  assert.equal(same.changes, 1, 'FOUND_ROWS 下同值更新应返回匹配行数');
  console.log('PASS 同值更新 changes 口径');

  const project = await db.run(
    'INSERT INTO projects (name, code, description, status) VALUES (?, ?, ?, ?)',
    ['结构探测项目', projectCode, '', 'active'],
  );
  projectId = project.lastInsertRowid;
  assert.ok(projectId > 0);

  await db.run(
    `INSERT INTO cases (project_id, module_id, requirement_point_id, title, priority, type, tags, precondition, steps, expected, author, status)
     VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [projectId, '标题'.repeat(100), 'P2', '功能', '[]', '', '["1"]', 'ok', 'probe', 'active'],
  );
  const caseRow = await db.get('SELECT title, created_at FROM cases WHERE project_id = ?', [projectId]) as any;
  assert.equal(String(caseRow.title).length, 200);
  assert.equal(typeof caseRow.created_at, 'string', 'DATETIME 必须按字符串回读');
  assert.match(String(caseRow.created_at), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
  console.log('PASS DATETIME 字符串回读与 200 字标题');

  const longText = 'x'.repeat(70_000);
  await db.run('INSERT INTO requirements (project_id, name, version, description, raw_content) VALUES (?, ?, ?, ?, ?)', [
    projectId, '长文本', 'v1', '', longText,
  ]);
  const req = await db.get('SELECT CHAR_LENGTH(raw_content) AS n FROM requirements WHERE project_id = ?', [projectId]) as any;
  assert.equal(Number(req.n), longText.length);
  console.log('PASS LONGTEXT 大文本');

  await assert.rejects(
    db.tx(async (tx) => {
      await tx.run('INSERT INTO projects (name, code) VALUES (?, ?)', ['回滚探测', `${projectCode}_RB`]);
      throw new Error('rollback');
    }),
    /rollback/,
  );
  const rolledBack = await db.get('SELECT COUNT(*) AS n FROM projects WHERE code = ?', [`${projectCode}_RB`]) as any;
  assert.equal(Number(rolledBack.n), 0);
  console.log('PASS 事务回滚');

  await assert.rejects(
    db.run('INSERT INTO projects (name, code, org_id) VALUES (?, ?, ?)', ['外键探测', `${projectCode}_FK`, 999999]),
    /foreign key|Cannot add or update a child row/i,
  );
  console.log('PASS 外键约束生效');

  await assert.rejects(
    db.run('INSERT INTO performance_scenarios (project_id, name, status) VALUES (?, ?, ?)', [projectId, 'CHECK 探测', 'bad']),
    /check constraint/i,
  );
  console.log('PASS CHECK 约束生效');

  // 生产 SQL 形态经方言翻译后可直接执行（julianday / date 修饰符 / json_each）
  await db.get(`SELECT CAST((julianday('now','localtime') - julianday(created_at)) AS INTEGER) AS age_days FROM defects LIMIT 1`);
  await db.get(`SELECT 1 FROM cases c WHERE EXISTS (SELECT 1 FROM json_each(c.tags) WHERE json_each.value = ?) LIMIT 1`, ['probe']);
  const dateOk = await db.get<{ ok: number }>(`SELECT date('2026-11-01') < date('2026-12-01', '+' || (CAST(julianday('now') - julianday('2026-12-01') AS INTEGER) + 1) || ' days') AS ok`);
  assert.equal(Number(dateOk?.ok), 1);
  console.log('PASS 生产 SQL 形态（julianday/date 修饰符/json_each）');

  console.log('全部通过：MySQL 基线与适配层冒烟');
} finally {
  if (projectId) {
    await db.run('DELETE FROM performance_scenarios WHERE project_id = ?', [projectId]).catch(() => undefined);
    await db.run('DELETE FROM requirements WHERE project_id = ?', [projectId]).catch(() => undefined);
    await db.run('DELETE FROM cases WHERE project_id = ?', [projectId]).catch(() => undefined);
    await db.run('DELETE FROM projects WHERE id = ?', [projectId]).catch(() => undefined);
  }
  await db.run('DELETE FROM users WHERE username = ?', [username]).catch(() => undefined);
  await pool.end();
}
