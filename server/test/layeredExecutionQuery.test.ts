/** 执行记录查询域分层回归：/records 与统计端点走 service → repository。 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-execution-query-'));
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { executionRouter } = await import('../src/modules/execution/routes.js');
const { signToken } = await import('../src/auth.js');
const { startTestServer } = await import('./helpers/testServer.js');

const admin = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = 'admin'`).get() as any;
const token = signToken({
  id: admin.id,
  username: admin.username,
  display_name: admin.display_name,
  role: admin.role,
  session_version: admin.session_version || 1,
});
const project = db.prepare(`SELECT id FROM projects ORDER BY id LIMIT 1`).get() as { id: number };
const { baseUrl, close } = await startTestServer([executionRouter]);
after(close);

function request(path: string): Promise<Response> {
  return fetch(`${baseUrl}/api/execution${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
}

test('执行记录查询：/records 返回分页结构', async () => {
  const res = await request('/records?page=1&page_size=10');
  assert.equal(res.status, 200);
  const body = await res.json() as any;
  assert.equal(body.page, 1);
  assert.equal(body.page_size, 10);
  assert.ok(Array.isArray(body.rows));
  assert.ok(Array.isArray(body.summary));
  assert.equal(typeof body.total, 'number');
});

test('执行统计：按项目返回 result/module 聚合', async () => {
  const res = await request(`/stats/project/${project.id}`);
  assert.equal(res.status, 200);
  const body = await res.json() as any;
  assert.ok(Array.isArray(body.by_result));
  assert.ok(Array.isArray(body.by_module));
});
