/**
 * 审计整改回归：开放 API 队列满补偿。
 * 队列满拒绝（409）后不得遗留假 queued 孤儿：运行必须已被收敛为失败终态，
 * 未完成项标 error；重试走全新触发流程，不产生伪运行。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-openapi-queue-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { seedRbac } = await import('../src/rbac.js');
const { settleRejectedScenarioRun } = await import('../src/modules/automation/index.js');
const { now } = await import('../src/db.js');

seedRbac(db);

const projectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('队列补偿项目', 'QUEUE-C')`).run().lastInsertRowid);
// 场景仅用于满足 run_items.scenario_id 外键；补偿逻辑只看运行/明细状态，不看场景内容
const scenarioId = Number(db.prepare(
  `INSERT INTO automation_scenarios(project_id, name, format) VALUES (?, '补偿场景', 'steps')`,
).run(projectId).lastInsertRowid);

/** 落一条 queued 运行 + 一个 queued 明细，模拟「已持久化但入队被拒」的孤儿现场。 */
function seedOrphanRun(): number {
  const runId = Number(db.prepare(
    `INSERT INTO automation_scenario_runs(project_id, trigger_type, status, continue_on_failure, environment_name, total_count, created_at)
     VALUES (?, 'single', 'queued', 1, '默认环境', 1, ?)`,
  ).run(projectId, now()).lastInsertRowid);
  db.prepare(
    `INSERT INTO automation_scenario_run_items(run_id, scenario_id, source_snapshot, status) VALUES (?, ?, '', 'queued')`,
  ).run(runId, scenarioId);
  return runId;
}

test('队列满补偿：settleRejectedScenarioRun 把 queued 孤儿收敛为失败终态，明细落 error', async () => {
  const runId = seedOrphanRun();
  await settleRejectedScenarioRun(runId, '自动化运行排队超出上限，已取消，可重新触发');
  const run = db.prepare(`SELECT status, error_count, finished_at FROM automation_scenario_runs WHERE id = ?`).get(runId) as any;
  assert.equal(run.status, 'failed');
  assert.equal(run.error_count, 1);
  assert.ok(run.finished_at, '终态必须带 finished_at');
  const item = db.prepare(`SELECT status, error_message FROM automation_scenario_run_items WHERE run_id = ?`).get(runId) as any;
  assert.equal(item.status, 'error');
  assert.match(item.error_message, /排队超出上限/);
});

test('队列满补偿事务：运行状态写失败时连带明细更新回滚', async () => {
  const runId = seedOrphanRun();
  db.exec(`CREATE TRIGGER reject_run_failure BEFORE UPDATE OF status ON automation_scenario_runs
    WHEN NEW.status = 'failed' BEGIN SELECT RAISE(ABORT, 'forced update failure'); END;`);

  await assert.rejects(() => settleRejectedScenarioRun(runId, '事务回滚验证'));
  db.exec(`DROP TRIGGER reject_run_failure`);
  const run = db.prepare(`SELECT status FROM automation_scenario_runs WHERE id = ?`).get(runId) as { status: string };
  const item = db.prepare(`SELECT status FROM automation_scenario_run_items WHERE run_id = ?`).get(runId) as { status: string };
  assert.equal(run.status, 'queued');
  assert.equal(item.status, 'queued', '运行明细写入必须随失败终态更新一起回滚');
});

test('队列满补偿幂等：重复收敛与对已完成运行收敛零副作用', async () => {
  const runId = seedOrphanRun();
  await settleRejectedScenarioRun(runId, '第一次');
  const first = db.prepare(`SELECT status, error_count, finished_at FROM automation_scenario_runs WHERE id = ?`).get(runId) as any;
  await settleRejectedScenarioRun(runId, '第二次');
  const second = db.prepare(`SELECT status, error_count, finished_at FROM automation_scenario_runs WHERE id = ?`).get(runId) as any;
  assert.equal(second.status, first.status);
  assert.equal(second.error_count, first.error_count, '幂等：error_count 不得翻倍');
  assert.equal(second.finished_at, first.finished_at, '幂等：终态时间不得被改写');

  // 对已是终态（completed）的运行收敛必须零改动
  const doneId = Number(db.prepare(
    `INSERT INTO automation_scenario_runs(project_id, trigger_type, status, continue_on_failure, environment_name, total_count, passed_count, created_at)
     VALUES (?, 'single', 'completed', 1, '默认环境', 1, 1, ?)`,
  ).run(projectId, now()).lastInsertRowid);
  await settleRejectedScenarioRun(doneId, '误触发');
  const done = db.prepare(`SELECT status, passed_count FROM automation_scenario_runs WHERE id = ?`).get(doneId) as any;
  assert.equal(done.status, 'completed');
  assert.equal(done.passed_count, 1);
});
