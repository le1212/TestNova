/**
 * cases 域分层回归：路由 → 服务 → 仓储 走完整 HTTP 链路。
 * 覆盖用例列表、创建、详情、/ids；隔离库 + startTestServer + admin token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-cases-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { casesRouter } = await import('../src/modules/cases/routes.js');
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

const projectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES (?, ?)`)
  .run('用例分层测试项目', 'LYR').lastInsertRowid);

const { baseUrl, close } = await startTestServer([casesRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}`, ...(init.headers || {}) },
  });
}

let createdId = 0;

test('POST /api/cases 创建用例并生成编号', async () => {
  const response = await request('/api/cases', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      title: '登录成功用例',
      priority: 'P1',
      tags: ['回归'],
      steps: ['打开登录页', '输入账号密码', '点击登录'],
      expected: '进入首页',
    }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  createdId = Number(body.id);
  assert.ok(createdId > 0);
  assert.ok(String(body.external_id || '').startsWith('LYR-'));
});

test('GET /api/cases 返回分页列表', async () => {
  const response = await request(`/api/cases?project_id=${projectId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.total, 1);
  assert.equal(body.page, 1);
  assert.equal(body.page_size, 50);
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].id, createdId);
  assert.equal(body.rows[0].title, '登录成功用例');
  assert.equal(body.rows[0].priority, 'P1');
});

test('GET /api/cases/:id 返回详情聚合', async () => {
  const response = await request(`/api/cases/${createdId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.id, createdId);
  assert.equal(body.title, '登录成功用例');
  assert.deepEqual(body.tags, ['回归']);
  assert.deepEqual(body.steps, ['打开登录页', '输入账号密码', '点击登录']);
  assert.deepEqual(body.custom, {});
  assert.deepEqual(body.endpoints, []);
  assert.deepEqual(body.history, []);
});

test('GET /api/cases/ids 与列表筛选口径一致', async () => {
  const created = await request('/api/cases', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      title: '登录失败用例',
      priority: 'P2',
      steps: ['打开登录页'],
    }),
  });
  assert.equal(created.status, 200);
  const second = await created.json() as any;

  const list = await request(`/api/cases?project_id=${projectId}&priorities=P1`);
  assert.equal(list.status, 200);
  const listBody = await list.json() as any;
  assert.deepEqual(listBody.rows.map((row: any) => row.id), [createdId]);

  const ids = await request(`/api/cases/ids?project_id=${projectId}&priorities=P1`);
  assert.equal(ids.status, 200);
  const idsBody = await ids.json() as any;
  assert.deepEqual(idsBody.ids, [createdId]);
  assert.equal(idsBody.total, 1);
  assert.equal(Number(second.id) > 0, true);
});

test('POST /api/cases/:id/comments 写入留言并可回读', async () => {
  const created = await request(`/api/cases/${createdId}/comments`, {
    method: 'POST',
    body: JSON.stringify({ content: '复现步骤补充' }),
  });
  assert.equal(created.status, 200);
  assert.deepEqual(await created.json(), { ok: true });

  const listed = await request(`/api/cases/${createdId}/comments`);
  assert.equal(listed.status, 200);
  const rows = await listed.json() as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].content, '复现步骤补充');
  assert.equal(rows[0].user_id, admin.id);
});

test('POST /api/cases/transfer 复制用例到目标项目', async () => {
  const targetProjectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES (?, ?)`)
    .run('用例分层目标项目', 'TGT').lastInsertRowid);
  const response = await request('/api/cases/transfer', {
    method: 'POST',
    body: JSON.stringify({ case_ids: [createdId], target_project_id: targetProjectId, mode: 'copy' }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.mode, 'copy');
  assert.deepEqual(body.source_ids, [createdId]);
  assert.equal(body.count, 1);

  const targetList = await request(`/api/cases?project_id=${targetProjectId}`);
  assert.equal(targetList.status, 200);
  const targetBody = await targetList.json() as any;
  assert.equal(targetBody.total, 1);
  assert.equal(targetBody.rows[0].title, '登录成功用例');
});
