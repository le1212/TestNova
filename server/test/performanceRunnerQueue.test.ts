/**
 * 性能执行器回归：
 * - 多段 stages 的看门狗预算按阶段总时长（取最大单段会提前杀进程）；
 * - 队列满拒绝的运行必须被收敛为 error 终态，并释放 AbortController 句柄
 *   （泄漏会让 cancel 对已失败运行返回「信号已发送」）。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-perf-runner-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { seedRbac } = await import('../src/rbac.js');
const { watchdogBudgetMs, launchPerformanceRun, cancelPerformanceRun } = await import('../src/services/performanceRunner.js');
const performanceRepo = await import('../src/repositories/performance.js');

seedRbac(db);

test('watchdogBudgetMs：多段 stages 相加，而非取最大单段', () => {
  assert.equal(watchdogBudgetMs({ stages: [{ duration: '1m', target: 10 }, { duration: '2m', target: 20 }, { duration: '3m', target: 0 }] }), 360_000);
  assert.equal(watchdogBudgetMs({ duration: '45s' }), 45_000);
  assert.equal(watchdogBudgetMs({}), 300_000);
  // stages 与 duration 同时存在时 k6 以 stages 为准，预算也应按 stages 总和
  assert.equal(watchdogBudgetMs({ duration: '10m', stages: [{ duration: '10s', target: 1 }, { duration: '20s', target: 2 }] }), 30_000);
});

test('队列满：拒绝的运行收敛为 error 且不泄漏运行句柄', async () => {
  const projectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('执行器队列项目', 'RUNNER-Q')`).run().lastInsertRowid);
  const scenarioId = Number(db.prepare(
    `INSERT INTO performance_scenarios(project_id, name, script, options_json) VALUES (?, '队列场景', 'export default function () {}', '{}')`,
  ).run(projectId).lastInsertRowid);
  const userId = Number((db.prepare(`SELECT id FROM users ORDER BY id LIMIT 1`).get() as { id?: number } | undefined)?.id
    ?? db.prepare(`INSERT INTO users(username, password_hash, display_name, role, status) VALUES ('runner_user', 'x', '执行器用户', 'member', 'active')`).run().lastInsertRowid);

  // 同步连续入队 4 条：maxPending=2，第 1 条立即执行、2/3 排队、第 4 条被拒绝
  const runIds: number[] = [];
  for (let index = 0; index < 4; index += 1) {
    const runId = await performanceRepo.insertRun(scenarioId, projectId, userId);
    runIds.push(runId);
    const row = await performanceRepo.findRunById(runId);
    assert.ok(row);
    launchPerformanceRun({ ...row!, status: 'running' }, 'export default function () {}', '{}');
  }

  // 等补偿落库（settleRejectedScenarioRun 是异步旁路）
  await new Promise((resolve) => setTimeout(resolve, 100));
  const rejected = await performanceRepo.findRunById(runIds[3]);
  assert.equal(rejected?.status, 'error');
  assert.match(String(rejected?.error), /排队已满|排队超出上限/);
  // 句柄必须在拒绝时释放：否则 cancel 会对已失败运行返回 true（信号已发送）
  assert.equal(cancelPerformanceRun(runIds[3]), false);
});
