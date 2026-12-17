import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test, { beforeEach } from 'node:test';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { rbac } from '../src/db/migrations/014-rbac.js';
import { seedRbac } from '../src/rbac.js';
import { registerCapability, resetCapabilitiesForTest } from '../src/ai/capabilities/registry.js';
import { CapabilityError, cancelJob, consumeJob, createJob, latestJob, readCapability, readJob, runCapability } from '../src/ai/capabilities/runner.js';
import type { AiCapabilityDefinition } from '../src/ai/capabilities/types.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  rbac.up(db);
  seedRbac(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role, status) VALUES (1, 'member', 'x', 'member', 'active'), (2, 'outsider', 'x', 'member', 'active')`).run();
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, 'P')`).run();
  const role = db.prepare(`SELECT id FROM roles LIMIT 1`).get() as { id: number };
  db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 1, ?)`).run(role.id);
  return db;
}

const echoCapability: AiCapabilityDefinition = {
  id: 'test-echo',
  label: '测试回声',
  description: 'echo',
  inputSchema: {
    type: 'object',
    properties: { project_id: { type: 'integer' }, query: { type: 'string' } },
    required: ['query'],
  },
  run: async (ctx) => ({ data: { echo: ctx.payload.query, projectId: ctx.projectId } }),
};

let db: Database.Database;
let adb: ReturnType<typeof createAsyncDatabase>;
let audits: { action: string; detail: string; projectId: number }[];

function context(userKey = 1) {
  return {
    projectId: 0,
    userKey,
    userName: `user-${userKey}`,
    database: adb,
    payload: {},
    audit: (action: string, detail: string, projectId: number) => { audits.push({ action, detail, projectId }); },
  };
}

beforeEach(() => {
  resetCapabilitiesForTest();
  db = createDatabase();
  adb = createAsyncDatabase(db);
  audits = [];
});

test('runs a capability after validating input and project membership', async () => {
  registerCapability(echoCapability);
  const result = await runCapability('test-echo', { project_id: 1, query: 'hello' }, context());
  assert.deepEqual(result.data, { echo: 'hello', projectId: 1 });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].projectId, 1);
  assert.match(audits[0].detail, /test-echo/);
});

test('rejects missing required input before touching the model', async () => {
  registerCapability(echoCapability);
  await assert.rejects(
    () => runCapability('test-echo', { project_id: 1 }, context()),
    (error: unknown) => error instanceof CapabilityError && error.status === 400 && error.code === 'invalid_input',
  );
});

test('rejects wrong input types and unknown capabilities', async () => {
  registerCapability(echoCapability);
  await assert.rejects(
    () => runCapability('test-echo', { project_id: '1', query: 'x' }, context()),
    (error: unknown) => error instanceof CapabilityError && error.status === 400,
  );
  await assert.rejects(
    () => runCapability('missing', {}, context()),
    (error: unknown) => error instanceof CapabilityError && error.status === 404 && error.code === 'capability_not_found',
  );
});

test('non-members cannot execute capabilities', async () => {
  registerCapability(echoCapability);
  await assert.rejects(
    () => runCapability('test-echo', { project_id: 1, query: 'x' }, context(2)),
    (error: unknown) => error instanceof CapabilityError && error.status === 404 && error.code === 'project_not_found',
  );
});

test('resource-based project resolution works without project_id in the payload', async () => {
  registerCapability({
    ...echoCapability,
    id: 'test-resolved',
    resolveProjectId: () => 1,
  });
  const result = await runCapability('test-resolved', { query: 'ok' }, context());
  assert.deepEqual(result.data, { echo: 'ok', projectId: 1 });
});

test('read returns cached results and rejects capabilities without a reader', async () => {
  registerCapability(echoCapability);
  await assert.rejects(
    () => readCapability('test-echo', { project_id: 1, query: 'x' }, context()),
    (error: unknown) => error instanceof CapabilityError && error.status === 405,
  );

  registerCapability({
    ...echoCapability,
    id: 'test-cached',
    read: async (ctx) => ({ data: { cachedFor: ctx.projectId }, cached: true }),
  });
  const result = await readCapability('test-cached', { project_id: 1, query: 'x' }, context());
  assert.deepEqual(result.data, { cachedFor: 1 });
  assert.equal(result.cached, true);
});

const jobCapability: AiCapabilityDefinition = {
  id: 'test-job',
  label: '测试任务',
  description: 'job',
  inputSchema: {
    type: 'object',
    properties: { project_id: { type: 'integer' } },
    required: ['project_id'],
  },
  resolveProjectId: (input) => Number(input.project_id ?? 1),
  job: {
    create: async () => ({ data: { task_id: 123 } }),
    read: async (ctx) => ({ data: { task_id: ctx.payload.task_id, status: 'running' } }),
    cancel: async () => ({ data: { ok: true } }),
    consume: async () => ({ data: { ok: true } }),
    latest: async () => ({ data: { task: null } }),
  },
};

test('job capabilities create, read, cancel and consume through the same runner', async () => {
  registerCapability(jobCapability);
  const created = await createJob('test-job', { project_id: 1 }, context());
  assert.deepEqual(created.data, { task_id: 123 });
  assert.equal(audits.length, 1);

  const read = await readJob('test-job', { task_id: 123 }, context());
  assert.deepEqual(read.data, { task_id: 123, status: 'running' });

  await assert.rejects(
    () => readJob('test-job', {}, context()),
    (error: unknown) => error instanceof CapabilityError && error.status === 400,
  );
  assert.deepEqual((await cancelJob('test-job', { task_id: 123 }, context())).data, { ok: true });
  assert.deepEqual((await consumeJob('test-job', { task_id: 123 }, context())).data, { ok: true });
  assert.deepEqual((await latestJob('test-job', { project_id: 1 }, context())).data, { task: null });
});

test('sync execution of a job capability is rejected', async () => {
  registerCapability(jobCapability);
  await assert.rejects(
    () => runCapability('test-job', { project_id: 1 }, context()),
    (error: unknown) => error instanceof CapabilityError && error.status === 405 && error.code === 'capability_is_job',
  );
});
