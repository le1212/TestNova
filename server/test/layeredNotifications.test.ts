/**
 * 分层架构回归：notifications 域经 routes → services → repositories 走完整 HTTP 链路。
 * 覆盖列表、分类计数、标记已读与清空已读四条主路径。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）+ startTestServer + 独立 token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-notifications-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { notificationsRouter } = await import('../src/modules/notifications/routes.js');
const { signToken } = await import('../src/auth.js');
const { createNotification } = await import('../src/modules/notifications/public.js');
const { startTestServer } = await import('./helpers/testServer.js');

const admin = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = 'admin'`).get() as any;
assert.ok(admin, '种子数据必须包含 admin');
const project = db.prepare(`SELECT id, name FROM projects ORDER BY id LIMIT 1`).get() as { id: number; name: string } | undefined;
assert.ok(project, '种子数据必须包含项目');

const username = `layered_notif_${Date.now().toString(36)}`;
db.prepare(`INSERT INTO users (username, password_hash, display_name, role, status) VALUES (?, 'x', ?, 'member', 'active')`)
  .run(username, '分层通知测试员');
const user = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = ?`).get(username) as any;
const userId = Number(user.id);

const token = signToken({
  id: user.id,
  username: user.username,
  display_name: user.display_name,
  role: user.role,
  session_version: user.session_version || 1,
});

const { baseUrl, close } = await startTestServer([notificationsRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/notifications${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

const suffix = Date.now().toString(36);
const defectId = Number(db.prepare(`
  INSERT INTO defects (project_id, defect_no, title, description, status, severity, priority, reporter_user_id, assignee_user_id)
  VALUES (?, ?, ?, '', 'new', 'medium', 'P2', ?, ?)
`).run(project!.id, `BUG-LAYERED-${suffix}`, '分层通知测试缺陷', admin.id, admin.id).lastInsertRowid);

let defectNotificationId = 0;

test('通知列表：走分层链路返回分页与数据库行', async () => {
  defectNotificationId = await createNotification({
    userId,
    projectId: project!.id,
    defectId,
    type: 'assignment',
    title: '分层链接缺陷通知',
    content: '指派给你',
  });
  await createNotification({
    userId,
    projectId: project!.id,
    type: 'annotation',
    title: '分层链接协作通知',
    content: '有人回复',
  });
  await createNotification({
    userId,
    projectId: project!.id,
    type: 'quality_digest',
    title: '分层链接系统通知',
    content: '摘要',
  });

  const response = await request('/?page=1&page_size=30');
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.total, 3);
  assert.equal(body.page, 1);
  assert.equal(body.page_size, 30);
  assert.equal(body.rows.length, 3);
  assert.equal(body.rows[0].project_name, project!.name);
  assert.ok(body.rows.some((row: any) => row.id === defectNotificationId));
});

test('分类计数：缺陷/协作/系统与列表筛选共用同一口径', async () => {
  const all = await (await request('/?page=1&page_size=30')).json() as any;
  assert.deepEqual(all.counts, { all: 3, unread: 3, defect: 1, collab: 1, system: 1 });

  const defect = await (await request('/?page=1&page_size=30&category=defect')).json() as any;
  assert.equal(defect.total, 1);
  assert.equal(defect.category, 'defect');
  assert.equal(defect.rows[0].type, 'assignment');

  const collab = await (await request('/?page=1&page_size=30&category=collab')).json() as any;
  assert.equal(collab.total, 1);
  assert.equal(collab.rows[0].type, 'annotation');

  const system = await (await request('/?page=1&page_size=30&category=system')).json() as any;
  assert.equal(system.total, 1);
  assert.equal(system.rows[0].type, 'quality_digest');
});

test('标记已读：PATCH 后行状态与未读计数同步', async () => {
  const read = await request(`/${defectNotificationId}/read`, { method: 'PATCH' });
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), { ok: true });

  const body = await (await request('/?page=1&page_size=30')).json() as any;
  assert.equal(body.counts.unread, 2);
  const row = body.rows.find((item: any) => item.id === defectNotificationId);
  assert.ok(row);
  assert.ok(row.read_at);

  const missing = await request('/999999/read', { method: 'PATCH' });
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: '通知不存在' });
});

test('清空已读：只删除已读通知并保留未读', async () => {
  const cleared = await request('/clear-read', { method: 'POST' });
  assert.equal(cleared.status, 200);
  const clearedBody = await cleared.json() as any;
  assert.deepEqual({ ok: clearedBody.ok, count: clearedBody.count }, { ok: true, count: 1 });

  const body = await (await request('/?page=1&page_size=30')).json() as any;
  assert.equal(body.total, 2);
  assert.equal(body.counts.unread, 2);
  assert.equal(body.rows.some((item: any) => item.id === defectNotificationId), false);
});
