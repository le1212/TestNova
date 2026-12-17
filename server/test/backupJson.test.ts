import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { backupTableNames, clearDerivedQueueTables, decodeBackupRow, decodeBackupValue, encodeBackupRow, streamJsonBackup, DERIVED_QUEUE_TABLES } from '../src/modules/settings/index.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

test('encodeBackupRow：向量列不导出，状态改写为待重建，其余列保持原值', () => {
  const row = {
    id: 7,
    project_id: 3,
    content: '登录页校验',
    content_hash: 'hash-7',
    embedding: '[0.1,0.2]',
    embedding_vec: Buffer.from([1, 2, 3, 4]),
    embedding_model: 'BAAI/bge-m3',
    embedding_status: 'ready',
    embedding_error: '上次失败原因',
  };
  const encoded = encodeBackupRow('ai_chunks', row);
  assert.equal('embedding' in encoded, false, '历史 JSON 向量列不导出');
  assert.equal('embedding_vec' in encoded, false, '二进制向量列不导出');
  assert.equal(encoded.embedding_status, 'pending', '缺少向量的分块必须是待重建状态');
  assert.equal(encoded.embedding_error, null);
  assert.equal(encoded.content, '登录页校验');
  assert.equal(encoded.embedding_model, 'BAAI/bge-m3');
});

test('encodeBackupRow：非派生表整行原样导出', () => {
  const row = { id: 1, name: '用例库', steps: '打开页面' };
  assert.deepEqual(encodeBackupRow('cases', row), row);
});

test('decodeBackupValue：Buffer 的 JSON 形状还原为 Buffer，其余值原样通过', () => {
  const restored = decodeBackupValue({ type: 'Buffer', data: [1, 2, 3] });
  assert.ok(Buffer.isBuffer(restored));
  assert.deepEqual([...(restored as Buffer)], [1, 2, 3]);
  assert.deepEqual(decodeBackupValue([1, 2, 3]), [1, 2, 3]);
  assert.equal(decodeBackupValue('文字'), '文字');
  assert.equal(decodeBackupValue(12), 12);
  assert.equal(decodeBackupValue(null), null);
  assert.deepEqual(decodeBackupValue({ type: 'Buffer' }), { type: 'Buffer' }, '缺少 data 时不误判为 Buffer');
  assert.deepEqual(decodeBackupValue({ 名称: '值' }), { 名称: '值' });
});

test('decodeBackupRow：逐列解码，普通列不受影响', () => {
  const decoded = decodeBackupRow({ id: 2, embedding_vec: { type: 'Buffer', data: [9, 8] }, content: '正文' });
  assert.ok(Buffer.isBuffer(decoded.embedding_vec));
  assert.equal(decoded.id, 2);
  assert.equal(decoded.content, '正文');
});

test('streamJsonBackup：流式输出与恢复接口同形状，向量列缺席且状态为待重建', async () => {
  const db = createDatabase();
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role) VALUES (1, 'owner', 'x', '负责人', 'admin')`).run();
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, 'P')`).run();
  db.prepare(`INSERT INTO ai_chunks (project_id, source_type, source_id, source_key, title, content, content_hash, embedding_vec, embedding_model, embedding_status)
    VALUES (1, 'requirement', 1, 'k1', '标题', '正文内容', 'h1', ?, 'BAAI/bge-m3', 'ready')`).run(Buffer.from([1, 2, 3, 4]));

  const chunks: string[] = [];
  await streamJsonBackup(async (chunk) => { chunks.push(chunk); }, db);
  const parsed = JSON.parse(chunks.join('')) as Record<string, Array<Record<string, unknown>>>;

  assert.deepEqual(backupTableNames(db).includes('ai_chunks'), true);
  assert.equal(parsed.ai_chunks.length, 1);
  assert.equal(parsed.ai_chunks[0].content, '正文内容');
  assert.equal('embedding_vec' in parsed.ai_chunks[0], false);
  assert.equal(parsed.ai_chunks[0].embedding_status, 'pending');
  assert.equal(parsed.users[0].username, 'owner', '与向量无关的表照常导出');
  // 分块写入而非一次性大字符串：证明导出是流式的
  assert.ok(chunks.length > 3, '输出应分多次写出');
  assert.equal(chunks[0], '{\n');
  db.close();
});

test('streamJsonBackup：空库也能产出合法 JSON', async () => {
  const db = createDatabase();
  const chunks: string[] = [];
  await streamJsonBackup(async (chunk) => { chunks.push(chunk); }, db);
  const parsed = JSON.parse(chunks.join('')) as Record<string, unknown[]>;
  assert.ok(Array.isArray(parsed.users));
  db.close();
});

test('backupTableNames：触发器维护的派生队列表不进入备份', () => {
  const db = createDatabase();
  const names = backupTableNames(db);
  for (const table of DERIVED_QUEUE_TABLES) {
    assert.equal(names.includes(table), false, `${table} 不应出现在备份表清单中`);
  }
  assert.equal(names.includes('cases'), true, '业务表照常备份');
  db.close();
});

test('clearDerivedQueueTables：清空触发器维护的队列表，业务表不受影响', () => {
  const db = createDatabase();
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role) VALUES (1, 'owner', 'x', '负责人', 'admin')`).run();
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, 'P')`).run();
  // 写业务表会经触发器自动写入派生队列
  db.prepare(`INSERT INTO cases (id, project_id, title, steps, expected) VALUES (1, 1, '用例', '步骤', '预期')`).run();
  const dirtyBefore = db.prepare(`SELECT COUNT(*) AS n FROM ai_chunk_dirty`).get() as { n: number };
  assert.ok(dirtyBefore.n > 0, '触发器应已写入派生队列');

  const cleared = clearDerivedQueueTables(db);
  assert.ok(cleared >= 1);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ai_chunk_dirty`).get() as { n: number }).n, 0, '派生队列应被清空');
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM cases`).get() as { n: number }).n, 1, '业务数据不受影响');
  db.close();
});

test('派生队列表清单覆盖全部触发器写入目标', () => {
  // 触发器写入的表在恢复时无法整表回写（会与触发器刚插入的行撞唯一约束），必须全部登记在
  // DERIVED_QUEUE_TABLES 里。将来新增触发器若指向业务表，这条断言会失败，提醒人工确认取舍。
  const db = createDatabase();
  const triggers = db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger'`).all() as { name: string; sql: string }[];
  const targets = new Set<string>();
  for (const trigger of triggers) {
    for (const match of trigger.sql.matchAll(/INSERT\s+(?:OR\s+\w+\s+)?INTO\s+([A-Za-z_][A-Za-z0-9_]*)/gi)) {
      targets.add(match[1]);
    }
  }
  assert.ok(targets.size > 0, '应能从建表语句中解析出触发器写入目标');
  const undeclared = [...targets].filter((name) => !DERIVED_QUEUE_TABLES.includes(name));
  assert.deepEqual(undeclared, [], `触发器写入了未登记为派生队列的表：${undeclared.join(', ')}`);
  db.close();
});
