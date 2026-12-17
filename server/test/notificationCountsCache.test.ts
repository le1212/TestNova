/**
 * 通知计数缓存回归：并发合并、TTL 失效、写入/偏好失效、跨用户与跨偏好隔离。
 * 使用隔离内存库与可控查询门闩，不启动 HTTP 服务，也不触碰生产数据库。
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const workDir = mkdtempSync(join(tmpdir(), 'tcm-notification-cache-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const raw = await import('better-sqlite3');
const Database = raw.default;
const originalPrepare = Database.prototype.prepare;
const observedSql: string[] = [];
Database.prototype.prepare = function (sql: string) {
  observedSql.push(sql);
  return originalPrepare.call(this, sql);
};
const { db, asyncDb } = await import('../src/db/index.js');
const countsCache = await import('../src/modules/notifications/services/notificationCounts.js');
const notifications = await import('../src/modules/notifications/services/notifications.js');
const preferenceRepository = await import('../src/modules/notifications/repositories/notificationPreferences.js');
const repository = await import('../src/modules/notifications/repositories/notifications.js');
const { updateNotificationPreferencesAsync } = await import('../src/modules/notifications/services/notificationPreferences.js');

after(() => {
  Database.prototype.prepare = originalPrepare;
  db.close();
});

const userId = 900001;
const otherUserId = 900002;
const projectId = Number((db.prepare('SELECT id FROM projects ORDER BY id LIMIT 1').get() as { id: number }).id);
const mutedProjectId = Number((db.prepare('SELECT id FROM projects ORDER BY id LIMIT 1 OFFSET 1').get() as { id: number } | undefined)?.id || projectId);

db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role) VALUES (?, 'cache_user_a', 'x', '缓存用户A', 'member')`).run(userId);
db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role) VALUES (?, 'cache_user_b', 'x', '缓存用户B', 'member')`).run(otherUserId);

const noMute = { mutedTypes: [], mutedProjectIds: [] };
const mutedDigest = { mutedTypes: ['quality_digest'], mutedProjectIds: [] };
const mutedProject = { mutedTypes: [], mutedProjectIds: [projectId] };

function clearUserNotifications(id: number): void {
  db.prepare('DELETE FROM notifications WHERE user_id = ?').run(id);
  db.prepare('DELETE FROM notification_preferences WHERE user_id = ?').run(id);
  countsCache.invalidateNotificationCounts(id);
}

function countsWith(database: typeof asyncDb, userIdValue: number, preferences: { mutedTypes: string[]; mutedProjectIds: number[] }) {
  return countsCache.getNotificationCountsCached(userIdValue, preferences, database);
}

test('分类计数缓存：同键复用、到期重查与在途合并', async () => {
  clearUserNotifications(userId);
  await notifications.createNotification({ userId, projectId, type: 'assignment', title: '缓存合并' });
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const database = {
    get: async <T,>(sql: string, params: readonly unknown[]) => {
      calls += 1;
      if (calls === 1) await gate;
      return asyncDb.get<T>(sql, params);
    },
    all: asyncDb.all.bind(asyncDb),
    run: asyncDb.run.bind(asyncDb),
  };

  const first = countsWith(database, userId, noMute);
  const second = countsWith(database, userId, noMute);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1, '同键并发只允许一次查询');
  release();
  const [firstCounts, secondCounts] = await Promise.all([first, second]);
  assert.deepEqual(firstCounts, { all: 1, unread: 1, defect: 0, collab: 0, system: 1 });
  assert.deepEqual(secondCounts, firstCounts);

  assert.deepEqual(await countsWith(database, userId, noMute), firstCounts);
  assert.equal(calls, 1, 'TTL 内命中缓存');
  const originalNow = Date.now;
  const start = originalNow();
  Date.now = () => start + countsCache.NOTIFICATION_COUNTS_TTL_MS + 1;
  try {
    await countsWith(database, userId, noMute);
  } finally {
    Date.now = originalNow;
  }
  assert.equal(calls, 2, 'TTL 到期重新查询');
});

test('容量回收不得重置在途用户代次：失效后旧查询完成不能回写缓存', async () => {
  countsCache.resetNotificationCountsCacheForTests();
  const pendingUserId = 910001;
  db.prepare(`INSERT OR IGNORE INTO users (id, username, password_hash, display_name, role) VALUES (?, 'cache_pending_user', 'x', '在途缓存用户', 'member')`).run(pendingUserId);
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const database = {
    get: async <T,>(sql: string, params: readonly unknown[]) => {
      calls += 1;
      if (calls === 1) await gate;
      return asyncDb.get<T>(sql, params);
    },
    all: asyncDb.all.bind(asyncDb),
    run: asyncDb.run.bind(asyncDb),
  };

  try {
    const pending = countsWith(database, pendingUserId, noMute);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);

    countsCache.invalidateNotificationCounts(pendingUserId);
    // 填满代次表，使后续失效触发容量回收；旧 promise 已不在 pendingCounts 中。
    for (let id = 920000; id < 925000; id += 1) countsCache.invalidateNotificationCounts(id);
    assert.equal(calls, 1);

    release();
    await pending;
    assert.equal(calls, 1, '旧在途结果完成后不得再次查询或成为新缓存');
    const next = await countsWith(database, pendingUserId, noMute);
    assert.equal(calls, 2, '失效后必须重新查询数据库');
    assert.deepEqual(next, { all: 0, unread: 0, defect: 0, collab: 0, system: 0 });
  } finally {
    release();
    db.prepare('DELETE FROM users WHERE id = ?').run(pendingUserId);
    countsCache.resetNotificationCountsCacheForTests();
  }
});

test('通知写入、已读/未读、删除、清空与偏好更新后失效', async () => {
  clearUserNotifications(userId);
  db.prepare('DELETE FROM notification_reminder_dismissals WHERE user_id = ?').run(userId);
  const firstId = await notifications.createNotification({ userId, projectId, type: 'quality_digest', title: '失效一' });
  const secondId = await notifications.createNotification({ userId, projectId, type: 'quality_digest', title: '失效二' });
  assert.equal((await countsWith(asyncDb, userId, noMute)).all, 2);

  await notifications.createNotification({ userId, projectId, type: 'quality_digest', title: '失效三' });
  assert.equal((await countsWith(asyncDb, userId, noMute)).all, 3, '写入后重新计数');

  await notifications.markNotificationRead(userId, firstId);
  assert.equal((await countsWith(asyncDb, userId, noMute)).unread, 2, '已读后重新计数');
  await notifications.markNotificationUnread(userId, firstId);
  assert.equal((await countsWith(asyncDb, userId, noMute)).unread, 3, '未读后重新计数');

  await updateNotificationPreferencesAsync(userId, { muted_types: ['quality_digest'] });
  assert.equal((await countsWith(asyncDb, userId, mutedDigest)).all, 0, '偏好更新后按新过滤重新计数');
  assert.equal((await countsWith(asyncDb, userId, noMute)).all, 3, '无静音过滤仍保留全部计数');

  await notifications.deleteNotification(userId, secondId);
  assert.equal((await countsWith(asyncDb, userId, noMute)).all, 2, '删除后重新计数');
  assert.equal((await countsWith(asyncDb, userId, mutedDigest)).all, 0, '删除后类型静音版本也失效');
  await updateNotificationPreferencesAsync(userId, { muted_types: [] });
  const rowsBeforeClear = db.prepare('SELECT id, read_at FROM notifications WHERE user_id = ? ORDER BY id').all(userId);
  assert.equal(rowsBeforeClear.length, 2, '偏好更新只标记已读，不删除通知');
  const firstRemainingId = Number((rowsBeforeClear[0] as { id: number }).id);
  await notifications.markNotificationUnread(userId, firstRemainingId);
  assert.equal((await countsWith(asyncDb, userId, noMute)).unread, 1, '恢复未读后缓存同步');
  assert.deepEqual(rowsBeforeClear.map((row) => (row as { read_at: string | null }).read_at !== null), [true, true], '偏好更新已将两条通知标为已读');
  const cleared = await notifications.clearReadNotifications(userId);
  assert.equal(cleared, 1, '清空新恢复为未读前的已读记录后保留一条');
  const rowsAfterClear = db.prepare('SELECT id, read_at FROM notifications WHERE user_id = ? ORDER BY id').all(userId);
  assert.deepEqual(rowsAfterClear.map((row) => (row as { read_at: string | null }).read_at !== null), [false], '清空后保留未读');
  assert.equal((await countsWith(asyncDb, userId, noMute)).all, 1, '清空已读后重新计数');

  await notifications.markAllNotificationsRead(userId);
  assert.equal((await countsWith(asyncDb, userId, noMute)).unread, 0, '全部已读后重新计数');
});

test('计数缓存跨用户隔离：同偏好不得复用他人结果', async () => {
  clearUserNotifications(userId);
  clearUserNotifications(otherUserId);
  await notifications.createNotification({ userId, projectId, type: 'quality_digest', title: '仅用户A' });
  await notifications.createNotification({ userId, projectId, type: 'quality_digest', title: '仅用户A二' });
  await notifications.createNotification({ userId: otherUserId, projectId, type: 'quality_digest', title: '仅用户B' });

  const [a, b] = await Promise.all([
    countsWith(asyncDb, userId, noMute),
    countsWith(asyncDb, otherUserId, noMute),
  ]);
  assert.equal(a.all, 2);
  assert.equal(b.all, 1);
  await notifications.createNotification({ userId: otherUserId, projectId, type: 'quality_digest', title: '仅用户B二' });
  assert.equal((await countsWith(asyncDb, userId, noMute)).all, 2, '用户B写入不得改变用户A缓存');
  assert.equal((await countsWith(asyncDb, otherUserId, noMute)).all, 2, '用户B缓存独立失效');
});

test('计数缓存按完整过滤偏好隔离，失效清除该用户全部偏好版本', async () => {
  clearUserNotifications(userId);
  await notifications.createNotification({ userId, projectId, type: 'quality_digest', title: '类型静音' });
  await notifications.createNotification({ userId, projectId, type: 'annotation', title: '项目静音' });

  const all = await countsWith(asyncDb, userId, noMute);
  const byType = await countsWith(asyncDb, userId, mutedDigest);
  const byProject = await countsWith(asyncDb, userId, mutedProject);
  assert.equal(all.all, 2);
  assert.equal(byType.all, 1);
  assert.equal(byProject.all, 0);

  await notifications.createNotification({ userId, projectId: null, type: 'annotation', title: '系统级保留' });
  assert.equal((await countsWith(asyncDb, userId, mutedProject)).all, 1, '写入后项目静音版本也失效');
  assert.equal((await countsWith(asyncDb, userId, mutedDigest)).all, 2, '写入后类型静音版本也失效');
});

test('poll 复用已加载偏好，无新通知时响应契约不变', async () => {
  clearUserNotifications(userId);
  const id = await notifications.createNotification({ userId, projectId, type: 'quality_digest', title: '轮询偏好' });
  const first = await notifications.pollNotifications(userId, 0);
  const second = await notifications.pollNotifications(userId, id);
  assert.equal(first.items.length, 1);
  assert.deepEqual(second, {
    unread: 1,
    counts: { all: 1, unread: 1, defect: 0, collab: 0, system: 1 },
    toast_enabled: true,
    latest_id: id,
    items: [],
  });
});

test('到期提醒批量检查：不按候选数逐条查询，且跨用户提醒互不影响', async () => {
  clearUserNotifications(userId);
  clearUserNotifications(otherUserId);
  const suffix = Date.now().toString(36);
  const defectIds: number[] = [];
  for (let index = 0; index < 4; index += 1) {
    defectIds.push(Number(db.prepare(`
      INSERT INTO defects (project_id, defect_no, title, description, status, severity, priority, reporter_user_id, assignee_user_id, target_fix_date)
      VALUES (?, ?, '批量提醒', '', 'new', 'medium', 'P2', ?, ?, date('now','localtime'))
    `).run(projectId, `BUG-CACHE-${suffix}-${index}`, userId, userId).lastInsertRowid));
  }
  const queryStart = observedSql.length;
  await notifications.listNotifications(userId, { page: 1, pageSize: 30, category: 'all', keyword: '', beforeId: null });
  const queries = observedSql.slice(queryStart);
  const singleExistingQueries = queries.filter((sql) => /FROM notifications WHERE user_id = \? AND defect_id = \? AND type = \?/.test(sql));
  const singleDismissalQueries = queries.filter((sql) => /FROM notification_reminder_dismissals\s+WHERE user_id = \? AND defect_id = \?/.test(sql));
  assert.equal(singleExistingQueries.length, 0, '批量路径不得逐候选调用单条查询');
  assert.equal(singleDismissalQueries.length, 0, '批量路径不得逐候选调用单条查询');
  const reminders = db.prepare(`SELECT defect_id FROM notifications WHERE user_id = ? AND type IN ('overdue', 'due_soon')`).all(userId) as Array<{ defect_id: number }>;
  assert.deepEqual(reminders.map((row) => row.defect_id).sort((a, b) => a - b), [...defectIds].sort((a, b) => a - b));

  const otherOnly = db.prepare(`SELECT 1 FROM notifications WHERE user_id = ? LIMIT 1`).get(otherUserId);
  assert.equal(otherOnly, undefined, '用户A提醒生成不得写入用户B');
  db.prepare('DELETE FROM defects WHERE defect_no LIKE ?').run(`BUG-CACHE-${suffix}-%`);
});
