/**
 * MySQL 触发器联调：需要一个已执行基线（tables/indexes）的空库。
 * 验证 RAG 脏队列 insert/update 守卫、通知→飞书/企微事件与 120 秒去重。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMysqlDatabase, openMysqlPool } from '../src/db/mysql.js';
import { applyMysqlTriggers } from '../src/db/mysqlBootstrap.js';

const uri = process.env.TCM_TEST_MYSQL_TRIGGER_URL;
const skip = uri ? false : '未设置 TCM_TEST_MYSQL_TRIGGER_URL（需要已 bootstrap 的空库），跳过触发器联调';

test('MySQL 触发器：脏队列守卫 + 通知事件 + 去重', { skip }, async () => {
  const pool = openMysqlPool(uri!, 2);
  const db = createMysqlDatabase(pool);
  const suffix = Date.now().toString(36);
  const projectCode = `TRG_${suffix}`;
  const username = `trg_probe_${suffix}`;
  const chatId = `trg_chat_${suffix}`;
  let projectId = 0;
  let caseId = 0;
  let userId = 0;
  try {
    const first = await applyMysqlTriggers(db);
    assert.equal(first, 21);
    const second = await applyMysqlTriggers(db);
    assert.equal(second, 21, '应用应幂等（DROP IF EXISTS + CREATE）');

    const project = await db.run('INSERT INTO projects (name, code) VALUES (?, ?)', ['触发器探测', projectCode]);
    projectId = project.lastInsertRowid;

    const caseRow = await db.run(
      `INSERT INTO cases (project_id, module_id, requirement_point_id, title, priority, type, tags, precondition, steps, expected, author, status)
       VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [projectId, '触发用例', 'P2', '功能', '[]', '', '["1"]', 'ok', 'probe', 'active'],
    );
    caseId = caseRow.lastInsertRowid;

    const dirtyCount = async () => Number((await db.get(
      `SELECT COUNT(*) AS n FROM ai_chunk_dirty WHERE project_id = ? AND source_type = 'case' AND source_id = ?`,
      [projectId, caseId],
    ) as { n: number }).n);
    assert.equal(await dirtyCount(), 1, 'INSERT cases 应置脏');

    await db.run('DELETE FROM ai_chunk_dirty WHERE project_id = ?', [projectId]);
    await db.run('UPDATE cases SET author = ? WHERE id = ?', ['other', caseId]);
    assert.equal(await dirtyCount(), 0, '更新非索引列不应置脏（UPDATE OF 守卫）');

    await db.run('UPDATE cases SET title = ? WHERE id = ?', ['触发用例2', caseId]);
    assert.equal(await dirtyCount(), 1, '更新标题应置脏');

    const user = await db.run('INSERT INTO users (username, password_hash, display_name) VALUES (?, ?, ?)', [username, 'x', '触发探测']);
    userId = user.lastInsertRowid;

    await db.run(
      `INSERT INTO feishu_bindings (scope, project_id, chat_type, chat_id, chat_name, enabled) VALUES ('all', NULL, 'group', ?, '', 1)`,
      [chatId],
    );
    await db.run(
      `INSERT INTO wecom_robots (name, webhook_url, scope, project_id, enabled) VALUES ('探测', 'https://qyapi.weixin.qq.com/probe', 'all', NULL, 1)`,
    );

    const insertNotification = () => db.run(
      `INSERT INTO notifications (user_id, project_id, type, title, content) VALUES (?, ?, 'defect_assigned', '触发事件', '内容')`,
      [userId, projectId],
    );
    await insertNotification();
    await insertNotification();
    const feishuEvents = Number((await db.get('SELECT COUNT(*) AS n FROM feishu_events WHERE project_id = ?', [projectId]) as { n: number }).n);
    const wecomEvents = Number((await db.get('SELECT COUNT(*) AS n FROM wecom_events WHERE project_id = ?', [projectId]) as { n: number }).n);
    assert.equal(feishuEvents, 1, '重复通知在 120 秒内只生成一条飞书事件');
    assert.equal(wecomEvents, 1, '重复通知在 120 秒内只生成一条企微事件');
  } finally {
    if (projectId) {
      await db.run('DELETE FROM feishu_events WHERE project_id = ?', [projectId]).catch(() => undefined);
      await db.run('DELETE FROM wecom_events WHERE project_id = ?', [projectId]).catch(() => undefined);
      await db.run('DELETE FROM notifications WHERE project_id = ?', [projectId]).catch(() => undefined);
      await db.run('DELETE FROM ai_chunk_dirty WHERE project_id = ?', [projectId]).catch(() => undefined);
      await db.run('DELETE FROM cases WHERE project_id = ?', [projectId]).catch(() => undefined);
      await db.run('DELETE FROM projects WHERE id = ?', [projectId]).catch(() => undefined);
    }
    await db.run('DELETE FROM feishu_bindings WHERE chat_id = ?', [chatId]).catch(() => undefined);
    await db.run("DELETE FROM wecom_robots WHERE webhook_url = 'https://qyapi.weixin.qq.com/probe'").catch(() => undefined);
    if (userId) await db.run('DELETE FROM users WHERE id = ?', [userId]).catch(() => undefined);
    await pool.end();
  }
});
