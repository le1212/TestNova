/**
 * 异步数据层（MySQL 迁移阶段 1）：查询正确性、事务提交/回滚、事务隔离。
 * 隔离是这一层存在的理由——SQLite 单连接，异步事务如果不排队外部查询，
 * 其他请求会读到未提交数据甚至被回滚带走。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';

function setup() {
  const raw = new Database(':memory:');
  raw.exec('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT NOT NULL)');
  return { raw, adb: createAsyncDatabase(raw) };
}

test('查询：run/get/all 与同步驱动结果一致', async () => {
  const { adb, raw } = setup();
  const inserted = await adb.run('INSERT INTO t (v) VALUES (?)', ['a']);
  assert.equal(inserted.changes, 1);
  assert.equal(inserted.lastInsertRowid, 1);

  const row = await adb.get<{ id: number; v: string }>('SELECT id, v FROM t WHERE id = ?', [1]);
  assert.deepEqual(row, { id: 1, v: 'a' });

  const rows = await adb.all<{ v: string }>('SELECT v FROM t ORDER BY id');
  assert.deepEqual(rows.map((item) => item.v), ['a']);
  raw.close();
});

test('查询：参数绑定不拼接 SQL', async () => {
  const { adb, raw } = setup();
  const tricky = `x'); DROP TABLE t; --`;
  await adb.run('INSERT INTO t (v) VALUES (?)', [tricky]);
  const row = await adb.get<{ v: string }>('SELECT v FROM t');
  assert.equal(row?.v, tricky);
  assert.equal((await adb.all('SELECT id FROM t')).length, 1);
  raw.close();
});

test('事务：提交后数据可见', async () => {
  const { adb, raw } = setup();
  await adb.tx(async (tx) => {
    await tx.run('INSERT INTO t (v) VALUES (?)', ['x']);
    await tx.run('INSERT INTO t (v) VALUES (?)', ['y']);
  });
  assert.equal((await adb.all('SELECT id FROM t')).length, 2);
  raw.close();
});

test('事务：抛错时整体回滚', async () => {
  const { adb, raw } = setup();
  await assert.rejects(
    adb.tx(async (tx) => {
      await tx.run('INSERT INTO t (v) VALUES (?)', ['x']);
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal((await adb.all('SELECT id FROM t')).length, 0);
  raw.close();
});

test('事务隔离：事务进行中的外部查询排队等提交', async () => {
  const { adb, raw } = setup();
  const startedAt = Date.now();
  let outsideFinishedAt = 0;

  const txDone = adb.tx(async (tx) => {
    await tx.run('INSERT INTO t (v) VALUES (?)', ['inside']);
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  const outsideQuery = (async () => {
    const rows = await adb.all<{ v: string }>('SELECT v FROM t');
    outsideFinishedAt = Date.now() - startedAt;
    return rows;
  })();

  const [, rows] = await Promise.all([txDone, outsideQuery]);
  assert.ok(outsideFinishedAt >= 100, `外部查询必须等事务结束，实际 ${outsideFinishedAt}ms`);
  assert.deepEqual(rows.map((item) => item.v), ['inside'], '外部查询只能看到已提交数据');
  raw.close();
});

test('事务隔离：事务回滚后外部查询看不到中间写入', async () => {
  const { adb, raw } = setup();
  const txDone = adb.tx(async (tx) => {
    await tx.run('INSERT INTO t (v) VALUES (?)', ['discarded']);
    await new Promise((resolve) => setTimeout(resolve, 60));
    throw new Error('rollback');
  });
  const probe = (async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return adb.all<{ v: string }>('SELECT v FROM t');
  })();

  await assert.rejects(txDone, /rollback/);
  const rows = await probe;
  assert.deepEqual(rows, [], '事务内写入已被回滚，外部查询拿到空表');
  raw.close();
});

test('嵌套事务：明确报错而不是静默降级', async () => {
  const { adb, raw } = setup();
  await assert.rejects(
    adb.tx(async () => {
      await adb.tx(async () => undefined);
    }),
    /不支持嵌套事务/,
  );
  raw.close();
});

test('并发外部查询：全部完成且结果正确', async () => {
  const { adb, raw } = setup();
  await adb.run('INSERT INTO t (v) VALUES (?)', ['seed']);
  const results = await Promise.all(
    Array.from({ length: 20 }, () => adb.get<{ c: number }>('SELECT COUNT(*) AS c FROM t')),
  );
  assert.ok(results.every((row) => row?.c === 1));
  raw.close();
});
