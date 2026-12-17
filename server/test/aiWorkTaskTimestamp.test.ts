/**
 * AI 工作会话消息时间：前端传 ISO 8601（2026-12-10T05:16:56.660Z），生产 MySQL 的 DATETIME 列
 * 在严格模式下直接拒绝该格式；写库前必须转本地墙钟格式（YYYY-MM-DD HH:mm:ss）。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-ai-time-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { seedRbac } = await import('../src/rbac.js');
const { toWallClock } = await import('../src/db/time.js');
const { saveAiWorkTask } = await import('../src/modules/ai/services/aiWorkTasks.js');

seedRbac(db);
const projectId = Number(db.prepare(`INSERT INTO projects(name) VALUES ('AI 时间项目')`).run().lastInsertRowid);
const userId = Number(db.prepare(`INSERT INTO users(username, password_hash, display_name, role, status) VALUES ('ai_time_user', 'x', '时间用户', 'member', 'active')`).run().lastInsertRowid);
const taskId = Number(db.prepare(`INSERT INTO ai_work_tasks (project_id, owner_user_id, created_by, title, mode, status) VALUES (?, ?, 'tester', '时间会话', 'copilot', 'running')`).run(projectId, userId).lastInsertRowid);

test('toWallClock：ISO 时间转本地墙钟格式，空值与非法值回退', () => {
  const iso = '2026-12-10T05:16:56.660Z';
  const result = toWallClock(iso);
  assert.match(result, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(result, new Date(iso).toLocaleString('sv-SE'));
  assert.equal(toWallClock('', '2026-01-02 03:04:05'), '2026-01-02 03:04:05');
  assert.equal(toWallClock(undefined, '2026-01-02 03:04:05'), '2026-01-02 03:04:05');
  assert.equal(toWallClock('not-a-date', '2026-01-02 03:04:05'), '2026-01-02 03:04:05');
  // 已是墙钟格式的历史值原样保留（会话分支复制路径）
  assert.equal(toWallClock('2026-01-02 03:04:05', 'ignored'), '2026-01-02 03:04:05');
});

test('保存会话消息：ISO createdAt 落库为 DATETIME 兼容格式', async () => {
  await saveAiWorkTask(taskId, userId, {
    status: 'completed',
    messages: [
      { role: 'user', content: '你好', createdAt: '2026-12-10T05:16:56.660Z' },
      { role: 'assistant', content: '在的', createdAt: '2026-12-10T05:16:57.120Z' },
    ],
  });
  const rows = db.prepare(`SELECT role, created_at FROM ai_work_messages WHERE task_id = ? ORDER BY id`).all(taskId) as Array<{ role: string; created_at: string }>;
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.match(row.created_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, `${row.role} 的 created_at 必须是墙钟格式`);
  }
});
