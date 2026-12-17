/**
 * MySQL 适配层联调（MySQL 迁移阶段 2 预置）。
 *
 * 默认跳过：只有设置 TCM_TEST_MYSQL_URL（如 mysql://user:pass@host:3306/db）才执行，
 * 避免 npm run verify 依赖外部数据库。测试只操作随机命名的临时表，结束即清理。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMysqlDatabase, openMysqlPool } from '../src/db/mysql.js';

const uri = process.env.TCM_TEST_MYSQL_URL;
const skip = uri ? false : '未设置 TCM_TEST_MYSQL_URL，跳过 MySQL 适配层联调';

test('MySQL 适配层：查询口径/事务提交回滚/嵌套拒绝/事务外隔离', { skip }, async () => {
  const pool = openMysqlPool(uri!, 4);
  const adb = createMysqlDatabase(pool);
  const table = `mysql_adapter_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await adb.run(`CREATE TABLE ${table} (id INT AUTO_INCREMENT PRIMARY KEY, v VARCHAR(64) NOT NULL)`);

    // 查询：run/get/all 与 SQLite 适配层同形
    const inserted = await adb.run(`INSERT INTO ${table} (v) VALUES (?)`, ['a']);
    assert.equal(inserted.changes, 1);
    assert.equal(inserted.lastInsertRowid, 1);
    const row = await adb.get<{ id: number; v: string }>(`SELECT id, v FROM ${table} WHERE id = ?`, [1]);
    assert.deepEqual(row, { id: 1, v: 'a' });

    // 同值 UPDATE：changes 按匹配行数（FOUND_ROWS），否则 not_found 判定会误报
    const same = await adb.run(`UPDATE ${table} SET v = ? WHERE id = ?`, ['a', 1]);
    assert.equal(same.changes, 1);

    // 参数绑定不拼接 SQL
    const tricky = `x'); DROP TABLE ${table}; --`;
    await adb.run(`INSERT INTO ${table} (v) VALUES (?)`, [tricky]);
    assert.equal((await adb.all(`SELECT id FROM ${table}`)).length, 2);

    // 事务提交
    await adb.tx(async (tx) => {
      await tx.run(`INSERT INTO ${table} (v) VALUES (?)`, ['tx1']);
      await tx.run(`INSERT INTO ${table} (v) VALUES (?)`, ['tx2']);
    });
    assert.equal((await adb.all(`SELECT id FROM ${table} WHERE v LIKE 'tx%'`)).length, 2);

    // 事务回滚
    await assert.rejects(
      adb.tx(async (tx) => {
        await tx.run(`INSERT INTO ${table} (v) VALUES (?)`, ['rollback']);
        throw new Error('boom');
      }),
      /boom/,
    );
    assert.equal((await adb.all(`SELECT id FROM ${table} WHERE v = ?`, ['rollback'])).length, 0);

    // 嵌套事务拒绝（与 SQLite 适配层同一约束）
    await assert.rejects(
      adb.tx(async () => {
        await adb.tx(async () => undefined);
      }),
      /不支持嵌套事务/,
    );

    // 事务外查询走另一条连接：读不到未提交数据
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const pending = adb.tx(async (tx) => {
      await tx.run(`INSERT INTO ${table} (v) VALUES (?)`, ['uncommitted']);
      await gate;
    });
    await adb.run(`INSERT INTO ${table} (v) VALUES (?)`, ['outside']);
    assert.equal((await adb.all(`SELECT id FROM ${table} WHERE v = ?`, ['uncommitted'])).length, 0);
    release();
    await pending;
    assert.equal((await adb.all(`SELECT id FROM ${table} WHERE v = ?`, ['uncommitted'])).length, 1);
  } finally {
    await adb.run(`DROP TABLE IF EXISTS ${table}`).catch(() => undefined);
    await pool.end();
  }
});

test('MySQL 方言翻译：upsert/changes 口径/DO NOTHING/INSERT IGNORE/datetime/||', { skip }, async () => {
  const pool = openMysqlPool(uri!, 4);
  const adb = createMysqlDatabase(pool);
  const table = `mysql_dialect_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await adb.run(`CREATE TABLE ${table} (id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, v VARCHAR(64) NOT NULL UNIQUE, n BIGINT NOT NULL DEFAULT 0, created_at DATETIME NULL)`);

    // ON CONFLICT DO UPDATE：插入 1，同值冲突更新在 SQLite 也返回 1（MySQL affectedRows=2 需归一）
    const first = await adb.run(`INSERT INTO ${table} (v, n, created_at) VALUES (?, ?, datetime('now','localtime')) ON CONFLICT(v) DO UPDATE SET n = excluded.n`, ['a', 1]);
    assert.equal(first.changes, 1);
    const updated = await adb.run(`INSERT INTO ${table} (v, n) VALUES (?, ?) ON CONFLICT(v) DO UPDATE SET n = excluded.n`, ['a', 2]);
    assert.equal(updated.changes, 1);

    const row = await adb.get<{ n: number; created_at: string }>(`SELECT n, created_at FROM ${table} WHERE v = ?`, ['a']);
    assert.equal(Number(row?.n), 2);
    assert.match(String(row?.created_at), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    // ON CONFLICT DO NOTHING：冲突时 changes 保持 0（与 SQLite 一致）
    const nothing = await adb.run(`INSERT INTO ${table} (v, n) VALUES (?, ?) ON CONFLICT(v) DO NOTHING`, ['a', 9]);
    assert.equal(nothing.changes, 0);
    assert.equal((await adb.run(`INSERT INTO ${table} (v, n) VALUES (?, ?) ON CONFLICT(v) DO NOTHING`, ['c', 4])).changes, 1);

    // INSERT OR IGNORE：重复键插入 changes=0，新键 changes=1
    assert.equal((await adb.run(`INSERT OR IGNORE INTO ${table} (v, n) VALUES (?, ?)`, ['a', 9])).changes, 0);
    assert.equal((await adb.run(`INSERT OR IGNORE INTO ${table} (v, n) VALUES (?, ?)`, ['b', 3])).changes, 1);

    // || 必须按 SQLite 语义做字符串拼接（连接池已开启 PIPES_AS_CONCAT）
    const concat = await adb.get<{ s: string }>(`SELECT 'a' || 'b' AS s`);
    assert.equal(concat?.s, 'ab');
  } finally {
    await adb.run(`DROP TABLE IF EXISTS ${table}`).catch(() => undefined);
    await pool.end();
  }
});
