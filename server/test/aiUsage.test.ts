/**
 * AI 用量账本测试：记账不抛错、汇总口径（窗口/按模型/按天/估算标记）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAsyncDatabase, type AsyncQueryable } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { recordAiUsage, getAiUsageSummary } from '../src/modules/ai/index.js';


function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

test('用量记账与汇总：总量/按模型/估算标记', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  await recordAiUsage({ source: 'json', model: 'deepseek-v4', kind: 'nonstream', promptTokens: 1000, completionTokens: 500, estimated: false }, adb);
  await recordAiUsage({ source: 'json', model: 'deepseek-v4', kind: 'nonstream', promptTokens: 800, completionTokens: 200, estimated: false }, adb);
  await recordAiUsage({ source: 'stream', model: 'glm-5.3', kind: 'stream', promptTokens: 300, completionTokens: 100, estimated: true }, adb);
  const summary = await getAiUsageSummary(7, adb);
  assert.equal(summary.totals.calls, 3);
  assert.equal(summary.totals.prompt_tokens, 2100);
  assert.equal(summary.totals.completion_tokens, 800);
  assert.equal(summary.totals.total_tokens, 2900);
  assert.equal(summary.totals.estimated_calls, 1);
  assert.equal(summary.by_model.length, 2);
  assert.equal(summary.by_model[0].model, 'deepseek-v4');
  assert.equal(summary.by_model[0].total_tokens, 2500);
  db.close();
});

test('用量汇总：窗口参数收口且历史数据不计入', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  await recordAiUsage({ source: 'chat', model: 'm1', kind: 'nonstream', promptTokens: 10, completionTokens: 5, estimated: false }, adb);
  // 手工把一条记录挪到 40 天前：7 天窗口不应计入
  db.prepare(`UPDATE ai_usage_log SET created_at = datetime('now','localtime','-40 days')`).run();
  const summary = await getAiUsageSummary(7, adb);
  assert.equal(summary.totals.calls, 0);
  const wide = await getAiUsageSummary(90, adb);
  assert.equal(wide.totals.calls, 1);
  db.close();
});

test('记账永不抛错：数据库不可用时静默降级', async () => {
  const broken = { run: () => { throw new Error('db closed'); } } as unknown as AsyncQueryable;
  await assert.doesNotReject(
    recordAiUsage({ source: 'x', model: 'm', kind: 'nonstream', promptTokens: 1, completionTokens: 1, estimated: false }, broken),
  );
});
