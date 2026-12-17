/**
 * 接口测试路由权限门禁：非成员 404 同形、项目访客只读（403）、
 * 按资源 ID 寻址的用例/历史读写归属校验（跨项目与不存在完全同形）。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-api-route-auth-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { seedRbac } = await import('../src/rbac.js');
const { signToken } = await import('../src/auth.js');
const { apitestRouter } = await import('../src/modules/apitest/routes.js');
const { apitestDefinitionsRouter } = await import('../src/modules/apitest/routes/definitions.js');

seedRbac(db);

const projectA = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('接口权限项目A', 'AUTH-A')`).run().lastInsertRowid);
const projectB = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('接口权限项目B', 'AUTH-B')`).run().lastInsertRowid);

function addUser(username: string): number {
  return Number(db.prepare(`INSERT INTO users(username, display_name, password_hash, role) VALUES (?, ?, 'x', 'member')`).run(username, username).lastInsertRowid);
}
function grantProjectRole(userId: number, projectId: number, roleCode: string): void {
  const role = db.prepare(`SELECT id FROM roles WHERE code = ?`).get(roleCode) as { id: number };
  db.prepare(`INSERT INTO project_members(project_id, user_id, role_id) VALUES (?, ?, ?)`).run(projectId, userId, role.id);
}

const testerId = addUser('tester_a');
const guestId = addUser('guest_a');
const outsiderId = addUser('outsider_x');
grantProjectRole(testerId, projectA, 'tester');
grantProjectRole(guestId, projectA, 'project_guest');

// 夹具：项目 B 的用例与历史（用于跨项目按 ID 寻址的越权验证）
const foreignCase = Number(db.prepare(`INSERT INTO api_cases(project_id, name, method, url) VALUES (?, 'B用例', 'GET', '/b')`).run(projectB).lastInsertRowid);
const foreignHistory = Number(db.prepare(`INSERT INTO api_history(project_id, case_id, name, method, url, status) VALUES (?, ?, 'B历史', 'GET', '/b', 200)`).run(projectB, foreignCase).lastInsertRowid);
// 夹具：项目 A 自己的历史（成员可读、访客不可删）
const ownHistory = Number(db.prepare(`INSERT INTO api_history(project_id, case_id, name, method, url, status) VALUES (?, NULL, 'A历史', 'GET', '/a', 200)`).run(projectA).lastInsertRowid);
// 夹具：项目 A/B 的接口定义（跨项目改定义必须与不存在同形）
function addDefinition(projectId: number, name: string, path: string): number {
  return Number(db.prepare(`INSERT INTO api_definitions(project_id, name, method, path, status, content_hash) VALUES (?, ?, 'GET', ?, 'active', '')`)
    .run(projectId, name, path).lastInsertRowid);
}
const ownDefinition = addDefinition(projectA, 'A定义', '/a');
const foreignDefinition = addDefinition(projectB, 'B定义', '/b');

const { startTestServer } = await import('./helpers/testServer.js');
const { baseUrl, close } = await startTestServer([apitestRouter, apitestDefinitionsRouter]);
after(close);

function headers(userId: number): Record<string, string> {
  return { Authorization: `Bearer ${signToken({ id: userId, username: 'u', display_name: 'u', role: 'member' })}`, 'Content-Type': 'application/json' };
}

test('项目访问：非成员 404 同形，成员可读，访客不可写（403 带权限码）', async () => {
  const denied = await fetch(`${baseUrl}/api/apitest/cases?project_id=${projectA}`, { headers: headers(outsiderId) });
  assert.equal(denied.status, 404, '非成员读用例必须按项目不存在处理');
  assert.equal((await denied.json() as any).error, 'project_not_found');

  const read = await fetch(`${baseUrl}/api/apitest/cases?project_id=${projectA}`, { headers: headers(guestId) });
  assert.equal(read.status, 200, '项目访客可以读');

  const guestWrite = await fetch(`${baseUrl}/api/apitest/cases`, {
    method: 'POST',
    headers: headers(guestId),
    body: JSON.stringify({ project_id: projectA, name: '访客用例', url: '/x' }),
  });
  assert.equal(guestWrite.status, 403, '只读角色不得写用例');
  assert.equal((await guestWrite.json() as any).permission, 'case.write');

  const testerWrite = await fetch(`${baseUrl}/api/apitest/cases`, {
    method: 'POST',
    headers: headers(testerId),
    body: JSON.stringify({ project_id: projectA, name: '测试工程师用例', url: '/x' }),
  });
  assert.equal(testerWrite.status, 200, 'tester 角色持有 case.write，应可写');
  assert.ok(Number((await testerWrite.json() as any).id) > 0);
});

test('按用例 ID 寻址：跨项目改/删与用例不存在完全同形（404 case_not_found）', async () => {
  const foreignUpdate = await fetch(`${baseUrl}/api/apitest/cases/${foreignCase}`, {
    method: 'PUT',
    headers: headers(testerId),
    body: JSON.stringify({ name: '越权改名', url: '/x' }),
  });
  assert.equal(foreignUpdate.status, 404);
  assert.equal((await foreignUpdate.json() as any).error, 'case_not_found', '跨项目修改不得泄露用例存在性');

  const foreignDelete = await fetch(`${baseUrl}/api/apitest/cases/${foreignCase}`, { method: 'DELETE', headers: headers(testerId) });
  assert.equal(foreignDelete.status, 404);
  assert.equal((await foreignDelete.json() as any).error, 'case_not_found');

  const missingDelete = await fetch(`${baseUrl}/api/apitest/cases/999999`, { method: 'DELETE', headers: headers(testerId) });
  assert.equal(missingDelete.status, 404, '不存在的用例同为 404');
  assert.equal((await missingDelete.json() as any).error, 'case_not_found', '两种情形错误码必须一致');

  // 越权尝试不得落库
  const untouched = db.prepare(`SELECT name FROM api_cases WHERE id = ?`).get(foreignCase) as { name: string };
  assert.equal(untouched.name, 'B用例');
});

test('按定义 ID 寻址：跨项目改定义与定义不存在完全同形（404 definition_not_found），访客不可派生用例', async () => {
  const foreignUpdate = await fetch(`${baseUrl}/api/apitest/definitions/${foreignDefinition}`, {
    method: 'PUT',
    headers: headers(testerId),
    body: JSON.stringify({ name: '越权改定义' }),
  });
  assert.equal(foreignUpdate.status, 404);
  assert.equal((await foreignUpdate.json() as any).error, 'definition_not_found', '跨项目改定义不得泄露定义存在性');

  const missingUpdate = await fetch(`${baseUrl}/api/apitest/definitions/999999`, {
    method: 'PUT',
    headers: headers(testerId),
    body: JSON.stringify({ name: '不存在' }),
  });
  assert.equal(missingUpdate.status, 404);
  assert.equal((await missingUpdate.json() as any).error, 'definition_not_found', '两种情形错误码必须一致');

  const guestSpawn = await fetch(`${baseUrl}/api/apitest/definitions/${ownDefinition}/spawn-case`, {
    method: 'POST',
    headers: headers(guestId),
    body: '{}',
  });
  assert.equal(guestSpawn.status, 403, '只读角色不得从定义派生用例');
  assert.equal((await guestSpawn.json() as any).permission, 'case.write');

  const testerSpawn = await fetch(`${baseUrl}/api/apitest/definitions/${ownDefinition}/spawn-case`, {
    method: 'POST',
    headers: headers(testerId),
    body: '{}',
  });
  assert.equal(testerSpawn.status, 200, 'tester 可派生用例');
  assert.equal((await testerSpawn.json() as any).case.name, 'A定义');
});

test('按历史 ID 寻址：跨项目读取/删除同形 404，访客删除本项目历史 403，成员删除成功', async () => {
  const foreignRead = await fetch(`${baseUrl}/api/apitest/history/${foreignHistory}`, { headers: headers(testerId) });
  assert.equal(foreignRead.status, 404, '跨项目读请求历史必须按不存在处理');
  assert.equal((await foreignRead.json() as any).error, '历史记录不存在');

  const foreignDelete = await fetch(`${baseUrl}/api/apitest/history/${foreignHistory}`, { method: 'DELETE', headers: headers(testerId) });
  assert.equal(foreignDelete.status, 404);
  assert.equal((await foreignDelete.json() as any).error, 'history_not_found');

  const ownRead = await fetch(`${baseUrl}/api/apitest/history/${ownHistory}`, { headers: headers(testerId) });
  assert.equal(ownRead.status, 200, '本项目成员可读历史详情');

  const guestDelete = await fetch(`${baseUrl}/api/apitest/history/${ownHistory}`, { method: 'DELETE', headers: headers(guestId) });
  assert.equal(guestDelete.status, 403, '只读角色不得删除历史');

  const testerDelete = await fetch(`${baseUrl}/api/apitest/history/${ownHistory}`, { method: 'DELETE', headers: headers(testerId) });
  assert.equal(testerDelete.status, 200);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM api_history WHERE id = ?`).get(ownHistory)!.n, 0);
});
