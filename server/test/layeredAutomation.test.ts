/**
 * 分层架构回归：automation 域经 routes → services → repositories 走完整 HTTP 链路。
 * 覆盖场景列表、创建场景（含首个版本）、运行记录列表（按种子项目）。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）+ startTestServer + admin token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-automation-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { automationRouter } = await import('../src/modules/automation/routes.js');
const { signToken } = await import('../src/auth.js');
const { startTestServer } = await import('./helpers/testServer.js');

const admin = db.prepare(
  `SELECT id, username, display_name, role, session_version FROM users WHERE username = 'admin'`,
).get() as {
  id: number;
  username: string;
  display_name: string;
  role: string;
  session_version: number | null;
};
assert.ok(admin, '种子数据必须包含 admin');
const adminToken = signToken({
  id: admin.id,
  username: admin.username,
  display_name: admin.display_name,
  role: admin.role,
  session_version: admin.session_version || 1,
});

const project = db.prepare(`SELECT id FROM projects ORDER BY id LIMIT 1`).get() as { id: number } | undefined;
assert.ok(project, '种子数据必须包含演示项目');
const projectId = project.id;

const { baseUrl, close } = await startTestServer([automationRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}`, ...(init.headers || {}) },
  });
}

test('场景列表走分层链路', async () => {
  const listed = await request(`/api/automation/scenarios?project_id=${projectId}`);
  assert.equal(listed.status, 200);
  const rows = await listed.json() as unknown[];
  assert.ok(Array.isArray(rows));
});

test('创建场景写入首个版本并可回读', async () => {
  const created = await request('/api/automation/scenarios', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      name: '分层场景回归',
      description: 'layered automation',
      format: 'steps',
      source: JSON.stringify([{ action: 'goto', value: 'https://example.com' }]),
      timeout_ms: 30000,
    }),
  });
  assert.equal(created.status, 201);
  const body = await created.json() as Record<string, unknown>;
  assert.ok(Number(body.id) > 0);
  assert.equal(body.name, '分层场景回归');
  assert.equal(body.format, 'steps');
  assert.equal(body.revision_no, 1);
  assert.equal(typeof body.source, 'string');

  const listed = await request(`/api/automation/scenarios?project_id=${projectId}`);
  assert.equal(listed.status, 200);
  const rows = await listed.json() as Array<Record<string, unknown>>;
  const scenario = rows.find((row) => Number(row.id) === Number(body.id));
  assert.ok(scenario, '新建场景必须出现在列表');
  assert.equal(scenario.name, '分层场景回归');
  assert.equal(scenario.owner_name, admin.display_name);
  assert.equal(Number(scenario.case_count), 0);
  assert.equal(Number(scenario.revision_no), 1);

  const detail = await request(`/api/automation/scenarios/${body.id}`);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json() as Record<string, unknown>;
  assert.equal(detailBody.revision_id, body.revision_id);
  assert.equal(detailBody.source, body.source);
});

test('运行记录列表走分层链路', async () => {
  const inserted = db.prepare(
    `INSERT INTO automation_scenario_runs (project_id, trigger_type, status, total_count) VALUES (?, 'batch', 'queued', 0)`,
  ).run(projectId);
  const runId = Number(inserted.lastInsertRowid);

  const listed = await request(`/api/automation/runs?project_id=${projectId}`);
  assert.equal(listed.status, 200);
  const rows = await listed.json() as Array<Record<string, unknown>>;
  const run = rows.find((row) => Number(row.id) === runId);
  assert.ok(run, '新建运行必须出现在运行记录列表');
  assert.equal(run.trigger_type, 'batch');
  assert.equal(run.status, 'queued');
  assert.equal(Number(run.total_count), 0);
  assert.equal(run.creator_name, null);

  const detail = await request(`/api/automation/runs/${runId}`);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json() as Record<string, unknown>;
  assert.equal(Number(detailBody.id), runId);
});

test('环境与定时任务走分层链路', async () => {
  const environment = await request('/api/automation/environments', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      name: '分层环境',
      base_url: 'https://example.com/',
      variables: { token: 'secret' },
    }),
  });
  assert.equal(environment.status, 200);
  const environmentBody = await environment.json() as Record<string, unknown>;
  assert.equal(environmentBody.base_url, 'https://example.com');
  assert.deepEqual(environmentBody.variable_keys, ['token']);

  const scenario = await request('/api/automation/scenarios', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      name: '定时用场景',
      format: 'steps',
      source: JSON.stringify([{ action: 'goto', value: 'https://example.com' }]),
    }),
  });
  const scenarioId = Number((await scenario.json() as Record<string, unknown>).id);

  const created = await request('/api/automation/schedules', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      name: '分层定时任务',
      scenario_ids: [scenarioId],
      environment: '分层环境',
      schedule_kind: 'daily',
      schedule_config: { time: '09:00' },
    }),
  });
  assert.equal(created.status, 201);

  const listed = await request(`/api/automation/schedules?project_id=${projectId}`);
  assert.equal(listed.status, 200);
  const rows = await listed.json() as Array<Record<string, unknown>>;
  const schedule = rows.find((row) => row.name === '分层定时任务');
  assert.ok(schedule, '新建定时任务必须出现在列表');
  assert.deepEqual(schedule.scenario_ids, [scenarioId]);
  assert.equal(schedule.scenario_count, 1);
  assert.deepEqual(schedule.scenario_names, ['定时用场景']);
  assert.equal(schedule.schedule_describe, '每天 09:00');
  assert.equal(schedule.run_status, null);
});

test('缺少 project_id 时保持既有 404 响应', async () => {
  const missing = await request('/api/automation/scenarios');
  assert.equal(missing.status, 404);
});
