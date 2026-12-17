import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { aiRuntimeControls } from '../src/db/migrations/101-ai-runtime-controls.js';
import { createAsyncDatabase } from '../src/db/async.js';
import {
  createApprovalRequest,
  decideApproval,
  expireStaleApprovals,
  getApproval,
  resetApprovalWaitersForTest,
} from '../src/ai/approvals.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  aiRuntimeControls.up(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'owner', 'x', 'member'), (2, 'other', 'x', 'member')`).run();
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, 'P')`).run();
  db.prepare(
    `INSERT INTO ai_work_tasks (id, project_id, owner_user_id, title, mode) VALUES (1, 1, 1, 'task', 'copilot')`
  ).run();
  return db;
}

function ticketInput(db: Database.Database, overrides: Record<string, unknown> = {}) {
  return {
    projectId: 1,
    ownerUserId: 1,
    ownerName: 'owner',
    taskId: 1,
    toolName: 'delete_cases',
    toolInput: { case_ids: [1, 2] },
    risk: 'destructive' as const,
    ...overrides,
  };
}

test('approval can be approved by its owner and only once', async () => {
  resetApprovalWaitersForTest();
  const raw = createDatabase();
  const db = createAsyncDatabase(raw);
  const ticket = await createApprovalRequest(ticketInput(db), db);

  const forbidden = await decideApproval(ticket.id, 2, true, '', 'other', db);
  assert.deepEqual(forbidden, { ok: false, error: 'forbidden' });

  const decided = await decideApproval(ticket.id, 1, true, '确认删除', 'owner', db);
  assert.equal(decided.ok, true);
  assert.deepEqual(await ticket.outcome, { approved: true, reason: '确认删除' });

  const row = await getApproval(ticket.id, 1, db);
  assert.equal(row?.status, 'approved');
  assert.equal(row?.decided_by_user_id, 1);

  const again = await await decideApproval(ticket.id, 1, false, '', 'owner', db);
  assert.equal(again.ok, false);
  assert.equal(again.error, 'not_pending');
});

test('denied approval resolves as not approved', async () => {
  resetApprovalWaitersForTest();
  const raw = createDatabase();
  const db = createAsyncDatabase(raw);
  const ticket = await createApprovalRequest(ticketInput(db), db);

  assert.equal((await decideApproval(ticket.id, 1, false, '范围不对', 'owner', db)).ok, true);
  assert.deepEqual(await ticket.outcome, { approved: false, reason: '范围不对' });
  assert.equal((await getApproval(ticket.id, 1, db))?.status, 'denied');
});

test('aborted requests cancel pending approvals instead of hanging', async () => {
  resetApprovalWaitersForTest();
  const raw = createDatabase();
  const db = createAsyncDatabase(raw);
  const ctrl = new AbortController();
  const ticket = await createApprovalRequest(ticketInput(db, { signal: ctrl.signal }), db);

  ctrl.abort();
  assert.deepEqual(await ticket.outcome, { approved: false, reason: 'request_aborted' });
  assert.equal((await getApproval(ticket.id, 1, db))?.status, 'cancelled');
});

test('stale pending approvals expire on sweep and cannot be decided afterwards', async () => {
  resetApprovalWaitersForTest();
  const raw = createDatabase();
  const db = createAsyncDatabase(raw);
  raw.prepare(
    `INSERT INTO ai_tool_approvals (id, project_id, owner_user_id, owner_name, tool_name, tool_input, risk, status)
     VALUES ('11111111-1111-1111-1111-111111111111', 1, 1, 'owner', 'delete_cases', '{}', 'destructive', 'pending')`
  ).run();

  assert.equal(await expireStaleApprovals(db), 1);
  assert.equal((await getApproval('11111111-1111-1111-1111-111111111111', 1, db))?.status, 'expired');
  const decided = await decideApproval('11111111-1111-1111-1111-111111111111', 1, true, '', 'owner', db);
  assert.equal(decided.ok, false);
  assert.equal(decided.error, 'not_pending');
});

test('approval records are scoped to their owner', async () => {
  resetApprovalWaitersForTest();
  const raw = createDatabase();
  const db = createAsyncDatabase(raw);
  const ticket = await createApprovalRequest(ticketInput(db), db);
  assert.equal(await getApproval(ticket.id, 2, db), undefined);
  assert.equal((await getApproval(ticket.id, 1, db))?.tool_name, 'delete_cases');
  await decideApproval(ticket.id, 1, false, '', 'owner', db);
});
