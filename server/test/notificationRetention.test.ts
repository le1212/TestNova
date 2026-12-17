/**
 * 通知留存策略：只清理已读且超过保留期的通知，未读与近期已读必须保留。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import {
  getNotificationRetentionDays,
  runNotificationRetention,
  saveNotificationRetentionDays,
} from '../src/modules/notifications/public.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role) VALUES (1, 'admin', 'x', '管理员', 'admin')`).run();
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, 'P')`).run();
  return db;
}

test('通知留存：只删除超过保留期的已读通知', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  assert.equal(await getNotificationRetentionDays(adb), 90, '未配置时默认保留 90 天');
  await saveNotificationRetentionDays(30, adb);
  assert.equal(await getNotificationRetentionDays(adb), 30);

  db.prepare(`
    INSERT INTO notifications (user_id, project_id, type, title, content, read_at, created_at) VALUES
      (1, 1, 'quality_digest', '旧已读', '', datetime('now','localtime','-40 day'), datetime('now','localtime','-40 day')),
      (1, 1, 'quality_digest', '新已读', '', datetime('now','localtime','-1 day'), datetime('now','localtime','-1 day')),
      (1, 1, 'quality_digest', '旧未读', '', NULL, datetime('now','localtime','-40 day'))
  `).run();

  assert.equal(await runNotificationRetention(adb), 1);
  const titles = (db.prepare(`SELECT title FROM notifications ORDER BY id`).all() as Array<{ title: string }>).map((row) => row.title);
  assert.deepEqual(titles, ['新已读', '旧未读']);

  await saveNotificationRetentionDays(0, adb);
  db.prepare(`UPDATE notifications SET created_at = datetime('now','localtime','-100 day') WHERE title = '新已读'`).run();
  assert.equal(await runNotificationRetention(adb), 0, '0 表示不自动清理');
  db.close();
});

test('通知留存：非法天数拒绝保存', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  await assert.rejects(saveNotificationRetentionDays(-1, adb));
  await assert.rejects(saveNotificationRetentionDays(3651, adb));
  db.close();
});
