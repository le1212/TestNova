/** 性能测试域分层回归：场景 CRUD 与引擎状态走 service → repository。 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-performance-'));
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { performanceRouter } = await import('../src/routes/performance.js');
const { signToken } = await import('../src/auth.js');
const { startTestServer } = await import('./helpers/testServer.js');

const admin = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = 'admin'`).get() as any;
const project = db.prepare(`SELECT id FROM projects ORDER BY id LIMIT 1`).get() as { id: number };
const token = signToken({
  id: admin.id,
  username: admin.username,
  display_name: admin.display_name,
  role: admin.role,
  session_version: admin.session_version || 1,
});
const { baseUrl, close } = await startTestServer([performanceRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/performance${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

test('性能测试：引擎状态、场景创建/更新/删除', async () => {
  const status = await request('/k6-status');
  assert.equal(status.status, 200);
  assert.equal(typeof (await status.json() as any).available, 'boolean');

  const created = await request('/scenarios', {
    method: 'POST',
    body: JSON.stringify({
      project_id: project.id,
      name: `分层性能场景 ${Date.now()}`,
      script: 'export default function () {}',
      options: {},
    }),
  });
  assert.equal(created.status, 200);
  const scenario = (await created.json() as any).scenario;
  assert.ok(scenario.id > 0);

  const list = await request(`/scenarios?project_id=${project.id}`);
  assert.equal(list.status, 200);
  assert.ok((await list.json() as any).scenarios.some((row: any) => row.id === scenario.id));

  const updated = await request(`/scenarios/${scenario.id}`, {
    method: 'PUT',
    body: JSON.stringify({ description: 'updated' }),
  });
  assert.equal(updated.status, 200);

  const removed = await request(`/scenarios/${scenario.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json() as any).ok, true);
});

test('性能测试：项目访客可读但无 performance.write 时不能写或触发压测', async () => {
  const created = await request('/scenarios', {
    method: 'POST',
    body: JSON.stringify({ project_id: project.id, name: `访客只读场景 ${Date.now()}`, script: 'export default function () {}', options: {} }),
  });
  assert.equal(created.status, 200);
  const scenarioId = Number((await created.json() as any).scenario.id);
  const guestRole = db.prepare(`SELECT id FROM roles WHERE code = 'project_guest'`).get() as { id: number };
  const guestId = Number(db.prepare(
    `INSERT INTO users(username, password_hash, display_name, role, status) VALUES (?, 'x', '只读访客', 'member', 'active')`,
  ).run(`performance_guest_${Date.now()}`).lastInsertRowid);
  db.prepare(`INSERT INTO project_members(user_id, project_id, role_id) VALUES (?, ?, ?)`).run(guestId, project.id, guestRole.id);
  const guestToken = signToken({ id: guestId, username: 'performance_guest', display_name: '只读访客', role: 'member', session_version: 1 });
  const guestRequest = (path: string, init: RequestInit = {}) => request(path, {
    ...init,
    headers: { ...(init.headers || {}), authorization: `Bearer ${guestToken}` },
  });

  const list = await guestRequest(`/scenarios?project_id=${project.id}`);
  assert.equal(list.status, 200);
  assert.ok((await list.json() as any).scenarios.some((row: any) => row.id === scenarioId));

  const denied = { error: 'permission_denied', message: '缺少权限：performance.write' };
  for (const [path, init] of [
    ['/scenarios', { method: 'POST', body: JSON.stringify({ project_id: project.id, name: '越权场景', script: 'export default function () {}' }) }],
    [`/scenarios/${scenarioId}`, { method: 'PUT', body: JSON.stringify({ description: '越权修改' }) }],
    [`/scenarios/${scenarioId}`, { method: 'DELETE' }],
    ['/runs', { method: 'POST', body: JSON.stringify({ scenario_id: scenarioId }) }],
  ] as Array<[string, RequestInit]>) {
    const response = await guestRequest(path, init);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), denied);
  }
  const stillActive = db.prepare(`SELECT status FROM performance_scenarios WHERE id = ?`).get(scenarioId) as { status: string };
  assert.equal(stillActive.status, 'active');

  const testerRole = db.prepare(`SELECT id FROM roles WHERE code = 'tester'`).get() as { id: number };
  const testerId = Number(db.prepare(
    `INSERT INTO users(username, password_hash, display_name, role, status) VALUES (?, 'x', '测试工程师', 'member', 'active')`,
  ).run(`performance_tester_${Date.now()}`).lastInsertRowid);
  db.prepare(`INSERT INTO project_members(user_id, project_id, role_id) VALUES (?, ?, ?)`).run(testerId, project.id, testerRole.id);
  const testerToken = signToken({ id: testerId, username: 'performance_tester', display_name: '测试工程师', role: 'member', session_version: 1 });
  const allowed = await request('/scenarios', {
    method: 'POST',
    headers: { authorization: `Bearer ${testerToken}` },
    body: JSON.stringify({ project_id: project.id, name: `测试工程师场景 ${Date.now()}`, script: 'export default function () {}', options: {} }),
  });
  assert.equal(allowed.status, 200);
});

test('运行详情返回场景名：抽屉不回退显示场景 ID', async () => {
  const scenarioResponse = await request('/scenarios', {
    method: 'POST',
    body: JSON.stringify({ project_id: project.id, name: `详情场景 ${Date.now()}`, script: 'export default function () {}', options: {} }),
  });
  const scenario = (await scenarioResponse.json() as any).scenario;
  const scenarioId = Number(scenario.id);
  const runId = Number(db.prepare(
    `INSERT INTO performance_runs(scenario_id, project_id, created_by_user_id) VALUES (?, ?, ?)`,
  ).run(scenarioId, project.id, admin.id).lastInsertRowid);

  const response = await request(`/runs/${runId}`);
  assert.equal(response.status, 200);
  assert.equal(((await response.json() as any).run).scenario_name, scenario.name);
});

test('运行列表窗口与全量聚合口径：>50 条时窗口截断、stats/latest_runs 全量', async () => {
  const aggregateProjectId = Number(db.prepare(
    `INSERT INTO projects(name, code) VALUES ('性能聚合隔离项目', ?)`,
  ).run(`PERF-AGG-${Date.now()}`).lastInsertRowid);
  db.prepare(`INSERT INTO project_members(project_id, user_id, role_id) SELECT ?, ?, id FROM roles WHERE code = 'project_admin'`)
    .run(aggregateProjectId, admin.id);
  const agg = await request('/scenarios', {
    method: 'POST',
    body: JSON.stringify({ project_id: aggregateProjectId, name: `聚合口径场景 ${Date.now()}`, script: 'export default function () {}', options: {} }),
  });
  const scenarioId = Number((await agg.json() as any).scenario.id);
  for (let index = 1; index <= 60; index += 1) {
    const status = index === 60 ? 'failed' : 'passed';
    db.prepare(
      `INSERT INTO performance_runs(scenario_id, project_id, status, exit_code, duration_ms, created_by_user_id)
       VALUES (?, ?, ?, 0, 1000, NULL)`,
    ).run(scenarioId, aggregateProjectId, status);
  }

  const list = await request(`/runs?project_id=${aggregateProjectId}`);
  assert.equal(list.status, 200);
  const body = await list.json() as any;
  // 窗口：默认/显式 limit=50，列表只含最近 50 条
  assert.equal(body.runs.length, 50);
  // 全量聚合：total=60、failed 含窗口外的第 60 条（failed）——KPI 不受窗口截断影响
  assert.equal(body.total, 60);
  assert.equal(body.stats.total, 60);
  assert.equal(body.stats.failed, 1, '窗口外的 failed 运行必须计入全量 stats');

  // 场景卡片最近一次运行：latest_runs 按 GROUP BY MAX(id) 全量下发，不依赖 50 条窗口
  const scenarios = await request(`/scenarios?project_id=${aggregateProjectId}`);
  assert.equal(scenarios.status, 200);
  const scenarioBody = await scenarios.json() as any;
  const latestRun = scenarioBody.latest_runs[scenarioId];
  assert.ok(latestRun, '刚运行过的场景必须有 latest_run（即使其运行已跌出 50 条窗口）');
  assert.equal(latestRun.status, 'failed');
  assert.equal(latestRun.scenario_id, scenarioId);
});
