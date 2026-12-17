/**
 * 组织协作层回归测试：覆盖路由 → 服务 → 仓储分层后的组织 CRUD、成员权限与项目归属。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-organizations-'));
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { organizationsRouter } = await import('../src/modules/organizations/routes.js');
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

const { baseUrl, close } = await startTestServer([organizationsRouter]);
const base = `${baseUrl}/api/organizations`;
after(close);

function request(path: string, token = adminToken, init: RequestInit = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

function uniqueCode(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

test('组织 CRUD：创建、重复编码、更新与删除', async () => {
  const code = uniqueCode('ORG');
  const created = await request('/', adminToken, {
    method: 'POST',
    body: JSON.stringify({ name: '分层架构测试组织', code, description: 'repository/service 分层回归' }),
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(createdBody.organization.code, code);
  assert.equal(createdBody.organization.name, '分层架构测试组织');
  const orgId = Number(createdBody.organization.id);

  const duplicate = await request('/', adminToken, {
    method: 'POST',
    body: JSON.stringify({ name: '重复组织', code }),
  });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json() as any).error, 'duplicate_code');

  const listed = await request('/', adminToken);
  assert.equal(listed.status, 200);
  const listBody = await listed.json() as any;
  assert.ok(listBody.organizations.some((row: any) => row.id === orgId));

  const detail = await request(`/${orgId}`, adminToken);
  assert.equal(detail.status, 200);
  assert.equal((await detail.json() as any).organization.id, orgId);

  const updated = await request(`/${orgId}`, adminToken, {
    method: 'PUT',
    body: JSON.stringify({ name: '分层架构测试组织（已更新）', description: 'updated' }),
  });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json() as any).organization.name, '分层架构测试组织（已更新）');

  const removed = await request(`/${orgId}`, adminToken, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json() as any).ok, true);

  const missing = await request(`/${orgId}`, adminToken);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json() as any).error, 'org_not_found');
});

test('组织成员：org_admin 可批量添加并按角色聚合展示', async () => {
  const org = await request('/', adminToken, {
    method: 'POST',
    body: JSON.stringify({ name: '成员测试组织', code: uniqueCode('ORG-MEMBER') }),
  });
  const orgId = Number((await org.json() as any).organization.id);

  const username = `org_tester_${Date.now().toString(36)}`;
  const inserted = db.prepare(`INSERT INTO users (username, password_hash, display_name, role, status) VALUES (?, 'x', '组织测试员', 'member', 'active')`).run(username);
  const testerId = Number(inserted.lastInsertRowid);
  const tester = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE id = ?`).get(testerId) as any;
  const testerToken = signToken({
    id: tester.id,
    username: tester.username,
    display_name: tester.display_name,
    role: tester.role,
    session_version: tester.session_version || 1,
  });

  const orgAdminRole = db.prepare(`SELECT id FROM roles WHERE scope = 'org' AND code = 'org_admin' AND enabled = 1`).get() as { id: number } | undefined;
  assert.ok(orgAdminRole, '种子数据必须包含 org_admin 角色');
  db.prepare(`INSERT INTO org_members (org_id, user_id, role_id) VALUES (?, ?, ?)`).run(orgId, testerId, orgAdminRole.id);

  const batch = await request(`/${orgId}/members/batch`, testerToken, {
    method: 'POST',
    body: JSON.stringify({ user_ids: [admin.id], role_code: 'org_admin' }),
  });
  assert.equal(batch.status, 200);
  const batchBody = await batch.json() as any;
  assert.equal(batchBody.ok, true);
  assert.equal(batchBody.total, 1);

  const members = await request(`/${orgId}/members`, testerToken);
  assert.equal(members.status, 200);
  const memberRows = (await members.json() as any).members;
  assert.ok(memberRows.some((row: any) => row.user_id === testerId));
  assert.ok(memberRows.some((row: any) => row.user_id === admin.id));

  const roles = await request(`/${orgId}/roles`, testerToken);
  assert.equal(roles.status, 200);
  assert.ok((await roles.json() as any).roles.some((row: any) => row.code === 'org_admin'));
});

test('组织删除守卫：仍有活跃项目时拒绝删除', async () => {
  const org = await request('/', adminToken, {
    method: 'POST',
    body: JSON.stringify({ name: '项目归属测试组织', code: uniqueCode('ORG-PROJECT') }),
  });
  const orgId = Number((await org.json() as any).organization.id);
  const projectCode = uniqueCode('PRJ');
  db.prepare(`INSERT INTO projects (name, code, status, org_id) VALUES ('组织项目', ?, 'active', ?)`).run(projectCode, orgId);

  const removed = await request(`/${orgId}`, adminToken, { method: 'DELETE' });
  assert.equal(removed.status, 400);
  const body = await removed.json() as any;
  assert.equal(body.error, 'org_in_use');
  assert.match(body.message, /1 个项目/);
});
