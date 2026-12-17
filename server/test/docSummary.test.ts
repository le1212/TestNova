import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { buildDocSummaryContext, docSourceHash, generateDocSummary, getDocSummary, normalizeDocSummary } from '../src/ai/docSummary.js';

/**
 * 文档级理解摘要：派生式失效（文档任何变更 → source_hash 不匹配 → 待更新）、
 * 输出规整上限、以及「无摘要/过期摘要时共享上下文为空串」的优雅退化。
 * AI 调用本身不在单测范围（jsonCompletion 需要真实模型），这里只测纯逻辑。
 */
function createDatabase(): Database.Database {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  initializeSchema(database);
  runMigrations(database);
  return database;
}

test('文档变更后摘要派生为待更新，上下文优雅退化为空串', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  db.prepare(`INSERT INTO projects(id, name) VALUES(1, '项目')`).run();
  db.prepare(`INSERT INTO requirements(id, project_id, name, version, description, raw_content) VALUES(10, 1, '登录需求', 'v1.0', '登录模块', '支持账号密码登录')`).run();

  // 手工写入一份与 v1 文档一致的摘要（绕过 AI 调用，直接测派生失效与上下文）
  const doc = db.prepare(`SELECT name, version, description, raw_content FROM requirements WHERE id = 10`).get() as any;
  const hash = docSourceHash(doc);
  db.prepare(`INSERT INTO requirement_doc_summaries (requirement_id, content_json, schema_version, source_hash, status) VALUES (10, ?, 1, ?, 'completed')`)
    .run(JSON.stringify({ theme: '登录能力', background: '', terminology: [{ term: '登录', meaning: '账号密码校验' }], chapters: [], rules: ['连续失败 5 次锁定'], boundaries: [] }), hash);

  const fresh = await getDocSummary(10, adb);
  assert.equal(fresh.status, 'completed');
  assert.ok((await buildDocSummaryContext(10, 1200, adb)).includes('登录=账号密码校验'));
  assert.ok((await buildDocSummaryContext(10, 1200, adb)).includes('连续失败 5 次锁定'));

  // 文档变更（改 raw_content）→ hash 不匹配 → 待更新，上下文为空串
  db.prepare(`UPDATE requirements SET raw_content = raw_content || '；新增扫码登录' WHERE id = 10`).run();
  const stale = await getDocSummary(10, adb);
  assert.equal(stale.status, 'stale');
  assert.equal(await buildDocSummaryContext(10, 1200, adb), '');
});

test('normalizeDocSummary 收敛条数上限并兼容中英文键', () => {
  const normalized = normalizeDocSummary({
    主题: '主题A',
    terminology: Array.from({ length: 12 }, (_, i) => ({ term: `t${i}`, meaning: 'm' })),
    章节: [{ title: '登录', summary: 's' }],
    rules: Array.from({ length: 9 }, (_, i) => `r${i}`),
    boundaries: ['b1'],
  });
  assert.equal(normalized.theme, '主题A');
  assert.equal(normalized.terminology.length, 8);
  assert.equal(normalized.rules.length, 5);
  assert.equal(normalized.chapters.length, 1);
});

test('无摘要/文档不存在时返回 none 且不抛错', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  db.prepare(`INSERT INTO projects(id, name) VALUES(1, '项目')`).run();
  db.prepare(`INSERT INTO requirements(id, project_id, name) VALUES(20, 1, '空文档')`).run();
  assert.equal((await getDocSummary(20, adb)).status, 'none');
  assert.equal(await buildDocSummaryContext(20, 1200, adb), '');
  assert.equal((await getDocSummary(999, adb)).status, 'none');
});

test('generateDocSummary 对空文档直接报错并落 failed 状态', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  db.prepare(`INSERT INTO projects(id, name) VALUES(1, '项目')`).run();
  db.prepare(`INSERT INTO requirements(id, project_id, name, version, description, raw_content) VALUES(30, 1, '空', 'v1', '', '')`).run();
  await assert.rejects(() => generateDocSummary(30, null, adb), /没有可理解的内容/);
  const row = db.prepare(`SELECT status, last_error FROM requirement_doc_summaries WHERE requirement_id = 30`).get() as any;
  assert.equal(row.status, 'failed');
  assert.ok(row.last_error.includes('没有可理解的内容'));
});
