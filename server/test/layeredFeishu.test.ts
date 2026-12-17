/** 飞书机器人域分层回归：配置读取、绑定 CRUD。 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-feishu-'));
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { feishuRouter } = await import('../src/routes/feishu.js');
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
const { baseUrl, close } = await startTestServer([feishuRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/feishu${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

test('飞书机器人：配置读取、绑定创建/更新/删除', async () => {
  const config = await request('/config');
  assert.equal(config.status, 200);
  assert.equal(typeof (await config.json() as any).app_secret_configured, 'boolean');

  const listed = await request('/bindings');
  assert.equal(listed.status, 200);
  assert.ok(Array.isArray((await listed.json() as any).items));

  const created = await request('/bindings', {
    method: 'POST',
    body: JSON.stringify({ chat_id: `oc_layered_${Date.now()}`, chat_name: '分层测试群', scope: 'all' }),
  });
  assert.equal(created.status, 200);
  const binding = await created.json() as any;
  assert.ok(binding.id > 0);
  assert.equal(binding.scope, 'all');

  const updated = await request(`/bindings/${binding.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(updated.status, 200);

  const removed = await request(`/bindings/${binding.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json() as any).ok, true);
});
