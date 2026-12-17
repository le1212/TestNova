/**
 * 通知中心回归测试（真实 HTTP + 临时库）：
 * - 成员加入通知不再因 defect_id=0 触发外键失败；
 * - 到期提醒删除/清空已读后当天不复活；
 * - 分类计数、搜索、分页口径一致；
 * - 轮询水位线一次超过 20 条时不丢通知。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-notifications-'));
process.chdir(workDir);

const { db, asyncDb } = await import('../src/db/index.js');
const { notificationsRouter } = await import('../src/modules/notifications/routes.js');
const { signToken } = await import('../src/auth.js');
const { createNotification } = await import('../src/modules/notifications/public.js');
const { notifyUser } = await import('../src/modules/defects/index.js');
const { scanRoundSchedules } = await import('../src/services/roundSchedule.js');

const admin = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = 'admin'`).get() as any;
assert.ok(admin, '种子数据必须包含 admin');
const project = db.prepare(`SELECT id FROM projects ORDER BY id LIMIT 1`).get() as { id: number } | undefined;
assert.ok(project, '种子数据必须包含项目');

let tester = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = 'notif_tester'`).get() as any;
if (!tester) {
  db.prepare(`INSERT INTO users (username, password_hash, display_name, role, status) VALUES ('notif_tester', 'x', '通知测试员', 'member', 'active')`).run();
  tester = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = 'notif_tester'`).get() as any;
}
const testerId = Number(tester.id);

const token = signToken({ id: tester.id, username: tester.username, display_name: tester.display_name, role: tester.role, session_version: tester.session_version || 1 });
const { startTestServer } = await import('./helpers/testServer.js');
const { baseUrl, close } = await startTestServer([notificationsRouter]);
const base = `${baseUrl}/api/notifications`;

after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

function clearTesterNotifications(): void {
  db.prepare(`DELETE FROM notification_reminder_dismissals WHERE user_id = ?`).run(testerId);
  db.prepare(`DELETE FROM notifications WHERE user_id = ?`).run(testerId);
}

function clearTesterDefects(): void {
  db.prepare(`DELETE FROM defects WHERE defect_no LIKE 'BUG-NOTIF-%'`).run();
}

function insertDefect(no: string, targetFixDate: string | null): number {
  return Number(db.prepare(`
    INSERT INTO defects (project_id, defect_no, title, description, status, severity, priority, reporter_user_id, assignee_user_id, target_fix_date)
    VALUES (?, ?, ?, '', 'new', 'medium', 'P2', ?, ?, ?)
  `).run(project!.id, no, `通知测试缺陷 ${no}`, admin.id, testerId, targetFixDate).lastInsertRowid);
}

function rowsOf(body: any): any[] {
  return body.rows || [];
}

test('成员加入通知：defect_id=0 归一为空，不再触发外键失败', async () => {
  clearTesterNotifications();
  await notifyUser(testerId, project!.id, 0, 'project_member', '你已被加入项目', '测试');
  const row = db.prepare(`SELECT defect_id, type FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1`).get(testerId) as any;
  assert.equal(row.type, 'project_member');
  assert.equal(row.defect_id, null);
});

test('到期提醒：删除后当天不复活，次日语义保留', async () => {
  clearTesterDefects();
  clearTesterNotifications();
  const defectId = insertDefect('BUG-NOTIF-DEL', new Date().toLocaleDateString('sv-SE'));
  const first = await request('/?page=1&page_size=30');
  const reminder = rowsOf(await first.json()).find((row) => row.defect_id === defectId);
  assert.ok(reminder, '应生成到期提醒');
  const removed = await request(`/${reminder.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const second = await (await request('/?page=1&page_size=30')).json();
  assert.equal(rowsOf(second).some((row) => row.defect_id === defectId), false, '删除后当天不应重新生成');
  const dismissed = db.prepare(`SELECT 1 FROM notification_reminder_dismissals WHERE user_id = ? AND defect_id = ? AND dismissed_on = date('now','localtime')`).get(testerId, defectId);
  assert.ok(dismissed, '应留下当天墓碑');
});

test('清空已读：已读提醒当天不复活', async () => {
  clearTesterDefects();
  clearTesterNotifications();
  const defectId = insertDefect('BUG-NOTIF-READ', new Date().toLocaleDateString('sv-SE'));
  const first = await (await request('/?page=1&page_size=30')).json();
  const reminder = rowsOf(first).find((row) => row.defect_id === defectId);
  assert.ok(reminder, '应生成到期提醒');
  const read = await request(`/${reminder.id}/read`, { method: 'PATCH' });
  assert.equal(read.status, 200);
  const cleared = await request('/clear-read', { method: 'POST' });
  assert.equal(cleared.status, 200);
  const second = await (await request('/?page=1&page_size=30')).json();
  assert.equal(rowsOf(second).some((row) => row.defect_id === defectId), false, '清空已读后当天不应重新生成');
});

test('轮次到期提醒：删除后当天扫描不重建', async () => {
  clearTesterDefects();
  clearTesterNotifications();
  const versionId = Number(db.prepare(`INSERT INTO versions (project_id, name, code, created_by_user_id) VALUES (?, '轮次通知版本', 'ROUND-NOTIF', ?)`).run(project!.id, testerId).lastInsertRowid);
  const roundId = Number(db.prepare(`INSERT INTO rounds (version_id, name, status, end_at) VALUES (?, '轮次通知测试', 'running', date('now','localtime'))`).run(versionId).lastInsertRowid);
  assert.equal(await scanRoundSchedules(asyncDb), 1);
  const reminder = db.prepare(`SELECT id FROM notifications WHERE user_id = ? AND round_id = ? AND type = 'round_due_soon'`).get(testerId, roundId) as { id: number };
  assert.ok(reminder, '应生成轮次到期提醒');
  const removed = await request(`/${reminder.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(await scanRoundSchedules(asyncDb), 0, '当天删除后不应在下一轮扫描重建');
});

test('通知偏好：免打扰类型/项目过滤列表与计数，toast_enabled 生效', async () => {
  clearTesterDefects();
  clearTesterNotifications();
  const roleId = (db.prepare(`SELECT id FROM roles WHERE code = 'project_admin' LIMIT 1`).get() as { id: number } | undefined)?.id;
  if (roleId) {
    db.prepare(`INSERT OR IGNORE INTO project_members (project_id, user_id, role_id) VALUES (?, ?, ?)`).run(project!.id, testerId, roleId);
  }
  await createNotification({ userId: testerId, projectId: project!.id, type: 'quality_digest', title: '应被类型免打扰', content: '' });
  await createNotification({ userId: testerId, projectId: project!.id, type: 'annotation', title: '应被项目免打扰', content: '' });
  await createNotification({ userId: testerId, projectId: null, type: 'annotation', title: '系统级通知保留', content: '' });

  const saved = await request('/preferences', {
    method: 'PUT',
    body: JSON.stringify({ toast_enabled: false, muted_types: ['quality_digest'], muted_project_ids: [project!.id] }),
  });
  assert.equal(saved.status, 200);
  const preferences = await (await request('/preferences')).json();
  assert.equal(preferences.toast_enabled, false);
  assert.deepEqual(preferences.muted_types, ['quality_digest']);

  const body = await (await request('/?page=1&page_size=30')).json();
  assert.equal(body.toast_enabled, false);
  assert.equal(body.total, 1, '类型与项目免打扰都应从列表剔除');
  assert.equal(body.counts.all, 1);
  assert.equal(body.counts.unread, 1);
  assert.equal(rowsOf(body)[0].title, '系统级通知保留');

  const poll = await (await request('/poll?after_id=0')).json();
  assert.equal(poll.toast_enabled, false);
  assert.equal(poll.items.length, 1);

  await request('/preferences', { method: 'PUT', body: JSON.stringify({ toast_enabled: true, muted_types: [], muted_project_ids: [] }) });
});

test('标记未读：已读通知恢复未读并计入角标', async () => {
  clearTesterDefects();
  clearTesterNotifications();
  const id = await createNotification({ userId: testerId, projectId: project!.id, type: 'quality_digest', title: '未读回归', content: '' });
  await request(`/${id}/read`, { method: 'PATCH' });
  const unread = await request(`/${id}/unread`, { method: 'POST' });
  assert.equal(unread.status, 200);
  const body = await (await request('/?page=1&page_size=30')).json();
  assert.equal(body.counts.unread, 1);
  assert.equal(rowsOf(body)[0].read_at, null);
});

test('分类计数与搜索：缺陷/协作/系统口径一致', async () => {
  clearTesterDefects();
  clearTesterNotifications();
  const defectId = insertDefect('BUG-NOTIF-CAT', null);
  await createNotification({ userId: testerId, projectId: project!.id, defectId, type: 'assignment', title: '缺陷指派通知', content: '指派给你' });
  await createNotification({ userId: testerId, projectId: project!.id, type: 'annotation', title: '批注讨论通知', content: '有人回复' });
  await createNotification({ userId: testerId, projectId: project!.id, type: 'case_comment', title: '用例留言通知', content: '留言' });
  await createNotification({ userId: testerId, projectId: project!.id, type: 'quality_digest', title: '质量摘要通知', content: '摘要' });
  const assignment = db.prepare(`SELECT id FROM notifications WHERE user_id = ? AND type = 'assignment' ORDER BY id DESC LIMIT 1`).get(testerId) as { id: number };
  await request(`/${assignment.id}/read`, { method: 'PATCH' });

  const body = await (await request('/?page=1&page_size=30')).json();
  assert.equal(body.total, 4);
  assert.deepEqual(body.counts, { all: 4, unread: 3, defect: 1, collab: 2, system: 1 });

  const defectOnly = await (await request('/?page=1&page_size=30&category=defect')).json();
  assert.equal(defectOnly.total, 1);
  assert.equal(rowsOf(defectOnly)[0].type, 'assignment');

  const search = await (await request('/?page=1&page_size=30&keyword=' + encodeURIComponent('批注讨论'))).json();
  assert.equal(search.total, 1);
  assert.equal(rowsOf(search)[0].type, 'annotation');

  const wildcard = await (await request('/?page=1&page_size=30&keyword=' + encodeURIComponent('%'))).json();
  assert.equal(wildcard.total, 0, '百分号按字面量搜索，不应命中全部');
});

test('分页与轮询水位线：一次 25 条新通知分两批取完不丢', async () => {
  clearTesterDefects();
  clearTesterNotifications();
  for (let index = 1; index <= 25; index++) {
    await createNotification({ userId: testerId, projectId: project!.id, type: 'quality_digest', title: `批量通知 ${index}`, content: String(index) });
  }
  const first = await (await request('/?page=1&page_size=10')).json();
  assert.equal(first.total, 25);
  assert.equal(rowsOf(first).length, 10);
  const second = await (await request('/?page=2&page_size=10')).json();
  assert.equal(rowsOf(second).length, 10);
  const cursor = rowsOf(first)[rowsOf(first).length - 1].id;
  const cursorPage = await (await request(`/?page=1&page_size=10&before_id=${cursor}`)).json();
  assert.equal(rowsOf(cursorPage).length, 10);
  assert.equal(rowsOf(cursorPage).some((row) => row.id >= cursor), false, '游标分页不应重复上一页');

  const watermark = await createNotification({ userId: testerId, projectId: project!.id, type: 'quality_digest', title: '水位线', content: '' });
  for (let index = 1; index <= 25; index++) {
    await createNotification({ userId: testerId, projectId: project!.id, type: 'quality_digest', title: `批次通知 ${index}`, content: String(index) });
  }
  const pollOne = await (await request(`/poll?after_id=${watermark}`)).json();
  assert.equal(pollOne.items.length, 20);
  const pollTwo = await (await request(`/poll?after_id=${pollOne.latest_id}`)).json();
  assert.equal(pollTwo.items.length, 5);
  const ids = new Set([...pollOne.items, ...pollTwo.items].map((item: any) => item.id));
  assert.equal(ids.size, 25);

  // 首次建立水位线取最新一批，不能把历史积压逐批弹给用户。
  const baseline = await (await request('/poll?after_id=0')).json();
  assert.equal(baseline.items.length, 20);
  assert.ok(baseline.items.every((item: any) => item.id > watermark), '基线批次应取最新通知');
});

test('深链字段：批注/轮次/版本通知可带出对应 id', async () => {
  clearTesterNotifications();
  const requirementId = Number(db.prepare(`INSERT INTO requirements (project_id, name, version) VALUES (?, '通知测试需求', 'v1')`).run(project!.id).lastInsertRowid);
  const annotationId = Number(db.prepare(`INSERT INTO requirement_annotations (requirement_id, section_id, quote) VALUES (?, 's1', '引用')`).run(requirementId).lastInsertRowid);
  const versionId = Number(db.prepare(`INSERT INTO versions (project_id, name, code) VALUES (?, '通知测试版本', 'NOTIF-V1')`).run(project!.id).lastInsertRowid);
  const roundId = Number(db.prepare(`INSERT INTO rounds (version_id, name) VALUES (?, '通知测试轮次')`).run(versionId).lastInsertRowid);
  const id = await createNotification({
    userId: testerId,
    projectId: project!.id,
    type: 'annotation',
    title: '批注深链',
    content: '',
    requirementId,
    annotationId,
    versionId,
    roundId,
  });
  const row = db.prepare(`SELECT requirement_id, annotation_id, version_id, round_id FROM notifications WHERE id = ?`).get(id) as any;
  assert.deepEqual(row, { requirement_id: requirementId, annotation_id: annotationId, version_id: versionId, round_id: roundId });
});
