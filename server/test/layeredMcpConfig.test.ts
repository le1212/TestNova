/** MCP 配置域分层回归：路由 → 服务 → 仓储的 CRUD。 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-mcp-config-'));
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { mcpRouter } = await import('../src/modules/mcp/routes.js');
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
const { baseUrl, close } = await startTestServer([mcpRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/mcp${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

test('MCP 配置：列表、创建（禁用态免连接）、切换与删除', async () => {
  const listed = await request('/');
  assert.equal(listed.status, 200);
  assert.ok(Array.isArray(await listed.json()));

  const created = await request('/', {
    method: 'POST',
    body: JSON.stringify({ name: '分层测试 MCP', url: 'http://127.0.0.1:9', transport_type: 'http', enabled: false }),
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.ok(createdBody.id > 0);

  const rows = await (await request('/')).json() as any[];
  assert.ok(rows.some((row) => row.id === createdBody.id && row.name === '分层测试 MCP'));

  const toggled = await request(`/${createdBody.id}/toggle`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(toggled.status, 200);
  assert.equal((await toggled.json() as any).ok, true);

  const removed = await request(`/${createdBody.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json() as any).ok, true);
});
