import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { defectAttachments } from '../src/db/migrations/030-defect-attachments.js';

test('defect attachments migration creates the table and backfills snapshot attachments', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, '项目')`).run();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (7, 'tester', 'x')`).run();
  db.prepare(`INSERT INTO defects (id, project_id, defect_no, title, reporter_user_id, created_at, snapshot) VALUES (1, 1, 'BUG-1', '有附件', 7, '2026-09-01 10:00:00', ?)`)
    .run(JSON.stringify({ attachments: [{ stored_name: '175_a1_截图.png', name: '截图.png', mime: 'image/png', size: 1024 }, { name: '没有 stored_name 的脏数据' }] }));
  db.prepare(`INSERT INTO defects (id, project_id, defect_no, title, created_at, snapshot) VALUES (2, 1, 'BUG-2', '无附件', '2026-09-01 10:00:00', '{}')`).run();

  defectAttachments.up(db);

  const rows = db.prepare(`SELECT defect_id, storage_key, filename, mime, size, uploaded_by_user_id, created_at FROM defect_attachments ORDER BY id`).all();
  assert.deepEqual(rows, [
    { defect_id: 1, storage_key: '175_a1_截图.png', filename: '截图.png', mime: 'image/png', size: 1024, uploaded_by_user_id: 7, created_at: '2026-09-01 10:00:00' },
  ]);

  // 幂等：重复执行不产生重复行（CREATE IF NOT EXISTS + 一次性迁移语义）
  defectAttachments.up(db);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM defect_attachments`).get().n, 1);
});
