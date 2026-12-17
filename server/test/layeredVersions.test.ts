/**
 * versions 域分层回归：路由 → 服务 → 仓储 走完整 HTTP 链路。
 * 覆盖版本列表（最近一轮/累计口径）、创建（含默认协作成员）、详情与成员列表。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）+ startTestServer + admin token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-versions-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { versionsRouter } = await import('../src/routes/versions.js');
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

const suffix = Date.now().toString(36);
const projectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES (?, ?)`)
  .run('版本分层测试项目', `VER-${suffix}`).lastInsertRowid);
const moduleId = Number(db.prepare(`INSERT INTO modules(project_id, name) VALUES (?, ?)`)
  .run(projectId, '登录模块').lastInsertRowid);
const insertCase = db.prepare(`INSERT INTO cases(project_id, module_id, title, priority, status) VALUES (?, ?, ?, ?, 'active')`);
const casePassed = Number(insertCase.run(projectId, moduleId, '正确登录', 'P0').lastInsertRowid);
const caseFailed = Number(insertCase.run(projectId, moduleId, '密码错误提示', 'P1').lastInsertRowid);
const versionId = Number(db.prepare(`INSERT INTO versions(project_id, name, code, owner) VALUES (?, ?, ?, ?)`)
  .run(projectId, 'v1.0.0', 'REL-1', '测试组').lastInsertRowid);
const addVersionCase = db.prepare(`INSERT INTO version_cases(version_id, case_id) VALUES (?, ?)`);
addVersionCase.run(versionId, casePassed);
addVersionCase.run(versionId, caseFailed);
const roundId = Number(db.prepare(`INSERT INTO rounds(version_id, name, created_by, status) VALUES (?, ?, ?, ?)`)
  .run(versionId, '第 1 轮', '管理员', 'running').lastInsertRowid);
const insertRecord = db.prepare(
  `INSERT INTO exec_records(case_id, version_id, round_id, executor, result, note) VALUES (?, ?, ?, ?, ?, ?)`,
);
insertRecord.run(casePassed, versionId, roundId, '管理员', 'passed', '');
insertRecord.run(caseFailed, versionId, roundId, '管理员', 'failed', '登录失败');

const { baseUrl, close } = await startTestServer([versionsRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}`, ...(init.headers || {}) },
  });
}

test('GET /api/versions 返回版本列表与最近一轮/累计口径', async () => {
  const response = await request(`/api/versions?project_id=${projectId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any[];
  assert.equal(body.length, 1);

  const row = body[0];
  assert.equal(row.id, versionId);
  assert.equal(row.name, 'v1.0.0');
  assert.equal(row.code, 'REL-1');
  assert.equal(row.project_id, projectId);
  assert.equal(row.case_count, 2);

  assert.equal(row.latest_round_id, roundId);
  assert.equal(row.latest_round_name, '第 1 轮');
  assert.equal(row.latest_round_status, 'running');
  assert.equal(row.latest_round_case_count, 0);
  assert.equal(row.exec_count, 2);
  assert.equal(row.pass_count, 1);
  assert.equal(row.fail_count, 1);
  assert.equal(row.skip_count, 0);
  assert.equal(row.blocked_count, 0);
  assert.equal(row.open_fail_count, 1);
  assert.equal(row.round_count, 1);

  assert.equal(row.rounds.length, 1);
  assert.equal(row.rounds[0].id, roundId);
  assert.equal(row.open_defect_count, 0);
  assert.equal(typeof row.last_activity_at, 'string');

  assert.equal(row.cum_exec_count, 2);
  assert.equal(row.cum_pass_count, 1);
  assert.equal(row.cum_fail_count, 1);
  assert.equal(row.cum_skip_count, 0);
  assert.equal(row.cum_blocked_count, 0);
});

let createdVersionId = 0;

test('POST /api/versions 创建版本并写入默认协作成员', async () => {
  const response = await request('/api/versions', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, name: 'v2.0.0-新建', code: 'REL-2', owner: '测试组' }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(typeof body.id, 'number');
  createdVersionId = body.id;

  const row = db.prepare(`SELECT * FROM versions WHERE id = ?`).get(createdVersionId) as any;
  assert.equal(row.project_id, projectId);
  assert.equal(row.name, 'v2.0.0-新建');
  assert.equal(row.code, 'REL-2');
  assert.equal(row.created_by_user_id, admin.id);

  const member = db.prepare(`SELECT * FROM version_members WHERE version_id = ?`).get(createdVersionId) as any;
  assert.equal(member.user_id, admin.id);

  const invalid = await request('/api/versions', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId }),
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: '项目与版本名称必填' });
});

test('GET /api/versions/:id 返回版本详情与两套执行结果口径', async () => {
  const response = await request(`/api/versions/${versionId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any;

  assert.equal(body.version.id, versionId);
  assert.equal(body.version.name, 'v1.0.0');
  assert.equal(body.cases.length, 2);
  assert.deepEqual(body.cases.map((row: any) => row.id).sort((a: number, b: number) => a - b), [casePassed, caseFailed].sort((a, b) => a - b));
  assert.equal(body.cases[0].assignee_user_id, null);

  assert.equal(body.rounds.length, 1);
  assert.equal(body.rounds[0].id, roundId);
  assert.equal(body.rounds[0].case_count, 0);
  assert.equal(body.rounds[0].exec_count, 2);
  assert.equal(body.rounds[0].pass_count, 1);
  assert.equal(body.rounds[0].fail_count, 1);

  assert.equal(body.latest_round_id, roundId);
  assert.equal(body.latest_records.length, 2);
  assert.equal(body.version_latest_records.length, 2);
  assert.deepEqual(body.assignments, []);

  const missing = await request('/api/versions/999999');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: '版本不存在' });
});

test('GET /api/versions/:id/members 返回协作成员与候选用户', async () => {
  const response = await request(`/api/versions/${createdVersionId}/members`);
  assert.equal(response.status, 200);
  const body = await response.json() as any;

  assert.equal(body.members.length, 1);
  assert.equal(body.members[0].user_id, admin.id);
  assert.equal(body.members[0].role, 'admin');
  assert.ok(body.candidates.some((row: any) => row.user_id === admin.id));

  const missing = await request('/api/versions/999999/members');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: '版本不存在' });
});
