/** 企业微信机器人域分层回归：列表、创建校验、创建、删除。 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-wecom-'));
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { wecomRouter } = await import('../src/routes/wecom.js');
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
const { baseUrl, close } = await startTestServer([wecomRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/wecom${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

test('企业微信机器人：列表、webhook 校验、创建与删除', async () => {
  const listed = await request('/robots');
  assert.equal(listed.status, 200);
  const listBody = await listed.json() as any;
  assert.ok(Array.isArray(listBody.items));
  assert.ok(listBody.outbox);

  const invalid = await request('/robots', {
    method: 'POST',
    body: JSON.stringify({ name: '无效机器人', webhook_url: 'https://example.com/hook' }),
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json() as any).error, 'invalid_webhook');

  const created = await request('/robots', {
    method: 'POST',
    body: JSON.stringify({
      name: '分层测试机器人',
      webhook_url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=layered-test',
    }),
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.ok(createdBody.id > 0);
  assert.equal(createdBody.scope, 'all');

  const removed = await request(`/robots/${createdBody.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json() as any).ok, true);
});
