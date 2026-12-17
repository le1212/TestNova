/**
 * 小域分层回归：workspace 与 reports 路由经 services → repositories 后的 GET 契约。
 * 只验证状态码与响应结构，业务口径由各域自己的测试覆盖。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-small-'));
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { default: workspaceRouter } = await import('../src/routes/workspace.js');
const { reportsRouter } = await import('../src/routes/reports.js');
const { signToken } = await import('../src/auth.js');
const { startTestServer } = await import('./helpers/testServer.js');

const admin = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = 'admin'`).get() as any;
assert.ok(admin, '种子数据必须包含 admin');
const adminToken = signToken({
  id: admin.id,
  username: admin.username,
  display_name: admin.display_name,
  role: admin.role,
  session_version: admin.session_version || 1,
});

const { baseUrl, close } = await startTestServer([workspaceRouter, reportsRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}`, ...(init.headers || {}) },
  });
}

test('GET /api/workspace/my 返回工作台聚合结构', async () => {
  const response = await request('/api/workspace/my');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json() as any;
  assert.equal(typeof body.my_cases_count, 'number');
  assert.equal(typeof body.my_defects_count, 'number');
  assert.equal(typeof body.defect_total, 'number');
  assert.ok(Array.isArray(body.my_defects));
  assert.ok(Array.isArray(body.my_cases));
  assert.ok(Array.isArray(body.trend));
  assert.ok(Array.isArray(body.activity));
  assert.ok(Array.isArray(body.focus_items));
  assert.equal(body.scope.project_id, null);
  assert.equal(body.scope.project_name, '全部项目');
  assert.equal(body.scope.range, 'week');

  const invalid = await request('/api/workspace/my?project_id=not-a-number');
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'invalid_project_id', message: '项目参数无效' });

  const missing = await request('/api/workspace/my?project_id=999999');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'project_not_found', message: '项目不存在或无权访问' });
});

test('GET /api/reports 返回项目报告列表结构', async () => {
  const missingProject = await request('/api/reports');
  assert.equal(missingProject.status, 400);
  assert.deepEqual(await missingProject.json(), { error: '缺少项目 ID' });

  const project = db.prepare(`SELECT id FROM projects ORDER BY id LIMIT 1`).get() as { id: number } | undefined;
  assert.ok(project, '种子数据必须包含演示项目');
  db.prepare(
    `INSERT INTO reports (project_id, name, summary, content, created_by, updated_at)
     VALUES (?, '分层回归报告', 'summary', 'content', '管理员', datetime('now','localtime'))`,
  ).run(project.id);

  const response = await request(`/api/reports?project_id=${project.id}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.ok(Array.isArray(body));
  assert.ok(body.length >= 1);
  const row = body.find((item: any) => item.name === '分层回归报告');
  assert.ok(row, '列表必须包含刚写入的报告');
  assert.equal(row.project_id, undefined, '列表不返回正文与 project_id');
  assert.equal(row.version_name, null);
  assert.equal(row.round_name, null);
});

test('报告写接口保持原有状态码与响应体', async () => {
  const project = db.prepare(`SELECT id FROM projects ORDER BY id LIMIT 1`).get() as { id: number } | undefined;
  assert.ok(project);

  const created = await request('/api/reports', {
    method: 'POST',
    body: JSON.stringify({ project_id: project.id, name: '接口回归报告', content: '正文' }),
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(typeof createdBody.id, 'number');

  const detail = await request(`/api/reports/${createdBody.id}`);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json() as any;
  assert.equal(detailBody.name, '接口回归报告');

  const updated = await request(`/api/reports/${createdBody.id}`, {
    method: 'PUT',
    body: JSON.stringify({ name: '接口回归报告（改）', content: '正文改' }),
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ok: true });

  const removed = await request(`/api/reports/${createdBody.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { ok: true });

  const missing = await request(`/api/reports/${createdBody.id}`);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: '报告不存在' });

  const generateMissing = await request('/api/reports/generate', { method: 'POST', body: '{}' });
  assert.equal(generateMissing.status, 400);
  assert.deepEqual(await generateMissing.json(), { error: '缺少项目或版本 ID' });
});
