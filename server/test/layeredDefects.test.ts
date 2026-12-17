/**
 * defects 域分层回归：路由 → 服务 → 仓储 走完整 HTTP 链路。
 * 覆盖缺陷列表、创建、详情、评论列表；隔离库 + startTestServer + admin token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-defects-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { defectsRouter } = await import('../src/modules/defects/routes.js');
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
  .run('缺陷分层测试项目', 'LYR').lastInsertRowid);

const { baseUrl, close } = await startTestServer([defectsRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}`, ...(init.headers || {}) },
  });
}

let createdId = 0;

test('POST /api/defects 创建缺陷并生成项目编号', async () => {
  const response = await request('/api/defects', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      title: '登录按钮点击无响应',
      description: '在登录页连续点击登录按钮三次后无响应',
      severity: 'high',
      priority: 'P1',
      step: '打开登录页',
    }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  createdId = Number(body.id);
  assert.ok(createdId > 0);
  assert.equal(body.project_id, projectId);
  assert.equal(body.title, '登录按钮点击无响应');
  assert.equal(body.status, 'new');
  assert.equal(body.defect_no, 'BUG-LYR-00001');
  assert.deepEqual(body.labels, []);
  assert.equal(body.project_name, '缺陷分层测试项目');
  assert.ok(body.snapshot && typeof body.snapshot === 'object');
  assert.deepEqual(body.attachments, []);
});

test('GET /api/defects 返回分页列表与行映射', async () => {
  const response = await request(`/api/defects?project_id=${projectId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.total, 1);
  assert.equal(body.page, 1);
  assert.equal(body.page_size, 50);
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].id, createdId);
  assert.equal(body.rows[0].defect_no, 'BUG-LYR-00001');
  assert.equal(body.rows[0].reporter_name, admin.display_name);
  assert.deepEqual(body.rows[0].labels, []);
  assert.equal(body.rows[0].case_count, 0);
  assert.equal(body.rows[0].execution_count, 0);
});

test('GET /api/defects/:id 返回详情聚合', async () => {
  const response = await request(`/api/defects/${createdId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.id, createdId);
  assert.equal(body.title, '登录按钮点击无响应');
  assert.equal(body.project_code, 'LYR');
  assert.equal(body.severity, 'high');
  assert.equal(body.priority, 'P1');
  assert.deepEqual(body.cases, []);
  assert.deepEqual(body.comments, []);
  assert.equal(body.current_node.status, 'new');
  assert.equal(Number(body.current_node.assignee_user_id), admin.id);
});

test('GET /api/defects/:id/comments 返回评论列表', async () => {
  const created = await request(`/api/defects/${createdId}/comments`, {
    method: 'POST',
    body: JSON.stringify({ content: '已复现，补充浏览器信息' }),
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(createdBody.comments.length, 1);
  assert.equal(createdBody.comments[0].content, '已复现，补充浏览器信息');

  const response = await request(`/api/defects/${createdId}/comments`);
  assert.equal(response.status, 200);
  const rows = await response.json() as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].content, '已复现，补充浏览器信息');
  assert.equal(rows[0].user_id, admin.id);
  assert.deepEqual(rows[0].attachments, []);
});

test('GET /api/defects 缺少项目 ID 返回 400', async () => {
  const response = await request('/api/defects');
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: '缺少项目 ID' });
});

test('GET /api/defects/overview 与 /board 返回统计口径', async () => {
  const overview = await request(`/api/defects/overview?project_id=${projectId}`);
  assert.equal(overview.status, 200);
  const overviewBody = await overview.json() as any;
  assert.equal(overviewBody.open, 1);
  assert.equal(overviewBody.unassigned, 1);
  assert.equal(overviewBody.mine, 0);
  assert.equal(overviewBody.deleted, 0);
  assert.equal(overviewBody.by_status.new, 1);

  const board = await request(`/api/defects/board?project_id=${projectId}`);
  assert.equal(board.status, 200);
  const boardBody = await board.json() as any;
  assert.equal(boardBody.columns.new.rows.length, 1);
  assert.equal(boardBody.columns.new.rows[0].id, createdId);

  const gate = await request(`/api/defects/quality-gate?project_id=${projectId}`);
  assert.equal(gate.status, 200);
  const gateBody = await gate.json() as any;
  assert.equal(gateBody.pass, false);
  assert.equal(gateBody.blockers.p0p1, 1);
  assert.equal(gateBody.blockers.overdue, 0);
  assert.equal(gateBody.blockers.pending_verification, 0);
});

test('GET /api/defects/analytics 返回聚合结果', async () => {
  const response = await request(`/api/defects/analytics?project_id=${projectId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.counters.total, 1);
  assert.equal(body.counters.overdue, 0);
  assert.deepEqual(body.by_status, [{ value: 'new', count: 1 }]);
  assert.equal(body.trend.length, 1);
  assert.equal(body.trend[0].created, 1);
});

test('GET /api/defects/export 返回 CSV 附件', async () => {
  const response = await request(`/api/defects/export?project_id=${projectId}&format=csv`);
  assert.equal(response.status, 200);
  assert.match(String(response.headers.get('content-type')), /text\/csv/);
  assert.match(String(response.headers.get('content-disposition')), /attachment/);
  assert.match(await response.text(), /登录按钮点击无响应/);
});

test('POST /api/defects 无 bug.create 权限的项目成员被拒', async () => {
  const { seedRbac } = await import('../src/rbac.js');
  seedRbac(db);
  const guestRole = db.prepare(`SELECT id FROM roles WHERE code = 'project_guest'`).get() as { id: number } | undefined;
  assert.ok(guestRole, '内置访客角色必须存在');
  const guestId = Number(db.prepare(
    `INSERT INTO users(username, password_hash, display_name, role, status) VALUES ('lyr_guest', 'x', '只读访客', 'member', 'active')`,
  ).run().lastInsertRowid);
  db.prepare(`INSERT INTO project_members(user_id, project_id, role_id) VALUES (?, ?, ?)`)
    .run(guestId, projectId, guestRole.id);
  const guestToken = signToken({
    id: guestId,
    username: 'lyr_guest',
    display_name: '只读访客',
    role: 'member',
    session_version: 1,
  });

  const response = await fetch(`${baseUrl}/api/defects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${guestToken}` },
    body: JSON.stringify({ project_id: projectId, title: '越权建单' }),
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'permission_denied', permission: 'bug.create' });
  const count = db.prepare(`SELECT COUNT(*) AS n FROM defects WHERE title = '越权建单'`).get() as { n: number };
  assert.equal(count.n, 0);
});



test('GET /api/defects/:id/neighbors 与队列默认排序一致（优先级分桶后按 id 倒序）', async () => {
  // 队列默认排序：开放状态 → 优先级 → 逾期 → 计划日期 → id DESC（不是纯 id）。
  // createdId 是 P1，新建两条用 P1/P0 构造明确的上下邻居：
  //   队列 = top(P0) → middle(P1, id 更新) → createdId(P1, id 更旧)
  const makeDefect = async (title: string, priority: string): Promise<number> => {
    const response = await request('/api/defects', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, title, priority }),
    });
    assert.equal(response.status, 200);
    return Number((await response.json() as any).id);
  };
  const topId = await makeDefect('相邻导航-最高优先级', 'P0');
  const middleId = await makeDefect('相邻导航-中间', 'P1');

  const middle = await request(`/api/defects/${middleId}/neighbors`);
  assert.equal(middle.status, 200);
  const middleBody = await middle.json() as any;
  assert.equal(middleBody.prev.id, topId, '上一条应按优先级排在更前');
  assert.match(middleBody.prev.defect_no, /^BUG-LYR-/);
  assert.equal(middleBody.next.id, createdId, '同优先级内按 id 倒序');

  // 队首没有 prev，队尾没有 next
  const top = await (await request(`/api/defects/${topId}/neighbors`)).json() as any;
  assert.equal(top.prev, null);
  assert.equal(top.next.id, middleId);
  const oldest = await (await request(`/api/defects/${createdId}/neighbors`)).json() as any;
  assert.equal(oldest.next, null);

  // 不存在的缺陷与跨项目同形 404（守卫契约）
  const missing = await request('/api/defects/999999/neighbors');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'defect_not_found' });

  // 未带 token 一律 401
  const anonymous = await fetch(`${baseUrl}/api/defects/${middleId}/neighbors`);
  assert.equal(anonymous.status, 401);
});
