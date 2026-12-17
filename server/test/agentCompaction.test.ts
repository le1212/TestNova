import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { aiRuntimeControls } from '../src/db/migrations/101-ai-runtime-controls.js';
import {
  compactThreshold,
  estimateMessagesTokens,
  estimateTokens,
  hashPrefix,
  isCompactionStateValid,
  prepareConversation,
  resetCompactionRuntimeForTest,
  selectSummaryBoundary,
  type CompactionState,
} from '../src/ai/compaction.js';
import type { ChatMessage } from '../src/ai/types.js';
import { createAsyncDatabase } from '../src/db/async.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  aiRuntimeControls.up(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'u', 'x', 'member')`).run();
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, 'P')`).run();
  db.prepare(
    `INSERT INTO ai_work_tasks (id, project_id, owner_user_id, title, mode) VALUES (1, 1, 1, 'task', 'copilot')`
  ).run();
  return db;
}

function historyOf(count: number): ChatMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `第 ${index} 条消息，包含一些用于估算的中文内容。`,
  }));
}

function stateFor(history: ChatMessage[], upto: number, summary = '较早对话摘要'): CompactionState {
  return {
    version: 1,
    summary,
    upto,
    prefix_hash: hashPrefix(history.slice(0, upto)),
    before_tokens: 1_000,
    created_at: '2026-01-01 00:00:00',
  };
}

test('token estimation counts CJK heavier than ASCII', () => {
  assert.equal(estimateTokens('你好世界'), 4);
  assert.equal(estimateTokens('abcdefgh'), 3);
  assert.equal(estimateTokens(''), 0);
  assert.ok(estimateMessagesTokens([{ role: 'user', content: '你好', images: [{ id: 1 }] }]) >= 1_002);
});

test('summary boundary keeps recent turns and starts on a user message', () => {
  const messages = historyOf(20);
  assert.equal(selectSummaryBoundary(messages, 12), 8);
  // 切分点落在 assistant 上时向前回退到 user
  assert.equal(selectSummaryBoundary(historyOf(20), 13), 6);
  // 至少压缩 2 条、至少保留 2 条
  assert.equal(selectSummaryBoundary(historyOf(4), 10), 2);
  // 少于 4 条不压缩
  assert.equal(selectSummaryBoundary(historyOf(3), 10), 0);
});

test('prefix hash is stable and invalidates on content change', () => {
  const messages = historyOf(6);
  assert.equal(hashPrefix(messages.slice(0, 3)), hashPrefix(historyOf(6).slice(0, 3)));
  const changed = historyOf(6);
  changed[1] = { ...changed[1], content: '改写后的内容' };
  assert.notEqual(hashPrefix(messages.slice(0, 3)), hashPrefix(changed.slice(0, 3)));
});

test('compaction state validation rejects stale or out-of-range state', () => {
  const messages = historyOf(10);
  const valid = stateFor(messages, 4);
  assert.equal(isCompactionStateValid(valid, messages), true);
  assert.equal(isCompactionStateValid({ ...valid, prefix_hash: 'stale' }, messages), false);
  assert.equal(isCompactionStateValid({ ...valid, upto: 99 }, messages), false);
  assert.equal(isCompactionStateValid({ ...valid, summary: ' ' }, messages), false);
});

test('threshold reserves output tokens before applying the ratio', () => {
  assert.equal(compactThreshold({ enabled: true, contextWindow: 100_000, outputReserve: 8_000, thresholdRatio: 0.72, keepRecent: 12, minHistory: 8 }), 66_240);
});

test('a valid stored compaction replaces the old prefix with the summary', async () => {
  resetCompactionRuntimeForTest();
  const db = createDatabase();
  const history = historyOf(12);
  const state = stateFor(history, 6);
  db.prepare(`UPDATE ai_work_tasks SET context_state = ? WHERE id = 1`).run(JSON.stringify(state));

  const prepared = await prepareConversation({
    projectId: 1,
    history,
    fixedTokens: 0,
    taskId: 1,
    userKey: 1,
    conversationKey: 'test:valid',
    database: createAsyncDatabase(db),
    policy: { enabled: true },
  });

  assert.equal(prepared.compacted, true);
  assert.equal(prepared.messages.length, 1 + (history.length - 6));
  assert.equal(prepared.messages[0].isMeta, true);
  assert.match(String(prepared.messages[0].content), /较早对话摘要/);
  assert.deepEqual(prepared.messages.slice(1), history.slice(6));
});

test('stale compaction state is cleared and history stays intact', async () => {
  resetCompactionRuntimeForTest();
  const db = createDatabase();
  const history = historyOf(12);
  const stale = { ...stateFor(history, 6), prefix_hash: 'stale' };
  db.prepare(`UPDATE ai_work_tasks SET context_state = ? WHERE id = 1`).run(JSON.stringify(stale));

  const prepared = await prepareConversation({
    projectId: 1,
    history,
    fixedTokens: 0,
    taskId: 1,
    userKey: 1,
    conversationKey: 'test:stale',
    database: createAsyncDatabase(db),
    policy: { enabled: true },
  });

  assert.equal(prepared.compacted, false);
  assert.deepEqual(prepared.messages, history);
  const row = db.prepare(`SELECT context_state FROM ai_work_tasks WHERE id = 1`).get() as { context_state: string | null };
  assert.equal(row.context_state, null);
});

test('compaction can be disabled without touching history', async () => {
  resetCompactionRuntimeForTest();
  const db = createDatabase();
  const history = historyOf(12);
  db.prepare(`UPDATE ai_work_tasks SET context_state = ? WHERE id = 1`).run(JSON.stringify(stateFor(history, 6)));

  const prepared = await prepareConversation({
    projectId: 1,
    history,
    fixedTokens: 0,
    taskId: 1,
    userKey: 1,
    conversationKey: 'test:disabled',
    database: createAsyncDatabase(db),
    policy: { enabled: false },
  });

  assert.equal(prepared.compacted, false);
  assert.deepEqual(prepared.messages, history);
});

test('a tiny summarizable prefix is skipped instead of paying for a useless summary', async () => {
  resetCompactionRuntimeForTest();
  const db = createDatabase();
  const huge = '超长上下文段落。'.repeat(400);
  const history: ChatMessage[] = [
    ...historyOf(8).map((message, index) => ({ ...message, content: `短消息 ${index}` })),
    { role: 'user', content: huge },
    { role: 'assistant', content: huge },
  ];

  const prepared = await prepareConversation({
    projectId: 1,
    history,
    fixedTokens: 0,
    taskId: 1,
    userKey: 1,
    conversationKey: 'test:tiny-prefix',
    database: createAsyncDatabase(db),
    policy: { enabled: true, contextWindow: 6_000, outputReserve: 1_000, thresholdRatio: 0.3, keepRecent: 2 },
  });

  assert.equal(prepared.compacted, false);
  assert.deepEqual(prepared.messages, history);
});
