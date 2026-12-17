/**
 * 场景提取后台任务：任务视图与 kind 互斥契约。
 * 提取跑在后台、结果留在任务行上，视图必须屏蔽半成品；同表承载多种任务，latest 不得串到别的 kind。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-scenario-extraction-task-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db.js');
const { seedRbac } = await import('../src/rbac.js');
const {
  createScenarioE2eBatchTask,
  createScenarioExtractionTask,
  getLatestScenarioExtractionTask,
  getScenarioExtractionTask,
  scenarioExtractionTaskView,
} = await import('../src/modules/tasks/index.js');

seedRbac(db);

function addUser(username: string): number {
  return Number(db.prepare(
    `INSERT INTO users(username, display_name, password_hash, role, status) VALUES (?, ?, 'x', 'member', 'active')`,
  ).run(username, username).lastInsertRowid);
}

function grant(userId: number, projectId: number, roleCode: string): void {
  const role = db.prepare(`SELECT id FROM roles WHERE code = ?`).get(roleCode) as { id: number };
  db.prepare(`INSERT INTO project_members(project_id, user_id, role_id) VALUES (?, ?, ?)`).run(projectId, userId, role.id);
}

function grantCustom(userId: number, projectId: number, permissionCode: string): void {
  const roleId = Number(db.prepare(
    `INSERT INTO roles(name, code, description, scope, is_builtin) VALUES ('E2E 写入者', ?, 'E2E 权限测试角色', 'project', 0)`,
  ).run(`scenario_e2e_writer_${userId}`).lastInsertRowid);
  const permission = db.prepare(`SELECT id FROM permissions WHERE code = ?`).get(permissionCode) as { id: number };
  db.prepare(`INSERT INTO role_permissions(role_id, permission_id) VALUES (?, ?)`).run(roleId, permission.id);
  db.prepare(`INSERT INTO project_members(project_id, user_id, role_id) VALUES (?, ?, ?)`).run(projectId, userId, roleId);
}

function insertTask(kind: string, patch: Record<string, unknown> = {}) {
  const now = '2026-10-28 10:00:00';
  const columns: Record<string, unknown> = {
    project_id: 991,
    requirement_id: 3,
    created_by_user_id: 7,
    status: 'succeeded',
    kind,
    scope_json: JSON.stringify({ point_ids: [] }),
    progress_json: JSON.stringify({ done: 2, total: 2, scenarios: 3, failed: 0 }),
    result_json: JSON.stringify([{ name: '主流程', kind: 'main', description: '', steps: [] }]),
    failures_json: null,
    error: null,
    consumed_at: null,
    request_key: null,
    created_at: now,
    updated_at: now,
    finished_at: now,
    ...patch,
  };
  const names = Object.keys(columns);
  const info = db
    .prepare(`INSERT INTO requirement_extraction_tasks (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...names.map((name) => columns[name] as never));
  return Number(info.lastInsertRowid);
}

test('E2E 批量生成服务：story.write 前置守卫拒绝访客且项目以外文档同形 404', async () => {
  db.exec(`
    INSERT INTO projects(id, name, code) VALUES (991, 'E2E 项目', 'E2E-A');
    INSERT INTO projects(id, name, code) VALUES (992, '其他项目', 'E2E-B');
    INSERT INTO requirements(id, project_id, name) VALUES (3, 991, 'E2E 需求');
    INSERT INTO requirements(id, project_id, name) VALUES (4, 992, '其他需求');
    INSERT INTO requirement_points(id, requirement_id, title) VALUES (5, 3, '步骤点');
    INSERT INTO requirement_scenarios(id, requirement_id, name, kind) VALUES (6, 3, '场景', 'main');
    INSERT INTO requirement_scenario_items(scenario_id, requirement_point_id, label, position) VALUES (6, 5, '步骤点', 0);
  `);
  const guestId = addUser('scenario_e2e_guest');
  const writerId = addUser('scenario_e2e_writer');
  grant(guestId, 991, 'project_guest');
  grantCustom(writerId, 991, 'story.write');

  const before = db.prepare(
    `SELECT COUNT(*) AS n FROM requirement_extraction_tasks WHERE kind = 'scenario_e2e_generation'`,
  ).get() as { n: number };
  await assert.rejects(
    () => createScenarioE2eBatchTask(991, 3, guestId, [6]),
    (error: unknown) => Boolean(error && typeof error === 'object' && 'status' in error && (error as any).status === 403),
  );
  await assert.rejects(
    () => createScenarioE2eBatchTask(991, 4, writerId, [6]),
    (error: unknown) => Boolean(error && typeof error === 'object' && 'status' in error && (error as any).status === 404),
  );
  await assert.rejects(
    () => createScenarioE2eBatchTask(992, 3, writerId, [6]),
    (error: unknown) => Boolean(error && typeof error === 'object' && 'status' in error && (error as any).status === 404),
  );
  const after = db.prepare(
    `SELECT COUNT(*) AS n FROM requirement_extraction_tasks WHERE kind = 'scenario_e2e_generation'`,
  ).get() as { n: number };
  assert.equal(Number(after.n), Number(before.n), '授权失败不得插入或启动生成任务');
});

test('任务视图：运行中不泄露半成品结果，完成后返回场景草案与失败分段', async () => {
  const running = scenarioExtractionTaskView({
    id: 1,
    requirement_id: 3,
    status: 'running',
    progress_json: JSON.stringify({ done: 1, total: 4, scenarios: 2, failed: 0 }),
    result_json: JSON.stringify([{ name: '半成品' }]),
    failures_json: null,
    error: null,
    consumed_at: null,
    created_at: '2026-10-28 10:00:00',
    finished_at: null,
  } as never);
  assert.equal(running.status, 'running');
  assert.deepEqual(running.scenarios, []);
  assert.deepEqual(running.progress, { done: 1, total: 4, scenarios: 2, failed: 0 });

  const succeeded = scenarioExtractionTaskView({
    id: 2,
    requirement_id: 3,
    status: 'succeeded',
    progress_json: '{broken json',
    result_json: JSON.stringify([{ name: '主流程' }]),
    failures_json: JSON.stringify(['第 2/3 段：AI 输出被截断']),
    error: null,
    consumed_at: null,
    created_at: '2026-10-28 10:00:00',
    finished_at: '2026-10-28 10:02:00',
  } as never);
  assert.deepEqual(succeeded.scenarios, [{ name: '主流程' }]);
  assert.deepEqual(succeeded.failures, ['第 2/3 段：AI 输出被截断']);
  // 进度 JSON 损坏时降级为零值，不能让任务查询整体失败
  assert.deepEqual(succeeded.progress, { done: 0, total: 0, scenarios: 0, failed: 0 });
});

test('kind 互斥：latest 只恢复场景提取任务，不串到同表的 E2E 批量生成任务', async () => {
  const requirementId = 31;
  insertTask('scenario_e2e_generation', { requirement_id: requirementId });
  const extractionId = insertTask('scenario_extraction', { requirement_id: requirementId });

  const restored = await getLatestScenarioExtractionTask(991, 7, requirementId);
  assert.equal(restored?.id, extractionId);
  assert.equal(restored?.kind, 'scenario_extraction');
  assert.equal((await getScenarioExtractionTask(Number(restored?.id)))?.kind, 'scenario_extraction');
});

test('运行中复用：同一文档同一用户已有运行中任务时不再新建，避免重复扣模型成本', async () => {
  const requirementId = 41;
  const runningId = insertTask('scenario_extraction', {
    requirement_id: requirementId,
    status: 'running',
    result_json: null,
    progress_json: JSON.stringify({ done: 0, total: 0, scenarios: 0, failed: 0 }),
    finished_at: null,
    updated_at: new Date().toLocaleString('sv-SE').replace('T', ' '),
  });

  const reused = await createScenarioExtractionTask(991, requirementId, 7, []);
  assert.equal(reused.id, runningId);
  const count = db
    .prepare(`SELECT COUNT(*) AS n FROM requirement_extraction_tasks WHERE requirement_id = ? AND kind = 'scenario_extraction'`)
    .get(requirementId) as { n: number };
  assert.equal(count.n, 1);
});

test('幂等键：同一请求标识重复创建返回同一任务', async () => {
  const requirementId = 51;
  const requestKey = '991:7:client-request-1';
  const existingId = insertTask('scenario_extraction', { requirement_id: requirementId, request_key: requestKey });

  const reused = await createScenarioExtractionTask(991, requirementId, 7, [], 'client-request-1');
  assert.equal(reused.id, existingId);
});
