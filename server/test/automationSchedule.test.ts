import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import {
  computeNextRun, describeSchedule, upcomingRuns, validateScheduleInput, scanAutomationSchedules,
  type ScheduleConfig,
} from '../src/modules/automation/index.js';

function at(y: number, m: number, d: number, h: number, mi: number, s = 0): number {
  return new Date(y, m - 1, d, h, mi, s).getTime();
}

function fmt(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

test('computeNextRun：daily 今天时间已过 → 明天同时刻', async () => {
  const next = computeNextRun('daily', { time: '09:00' }, at(2026, 11, 26, 17, 0));
  assert.equal(next, at(2026, 11, 27, 9, 0));
});

test('computeNextRun：daily 今天时间未到 → 今天同时刻', async () => {
  const next = computeNextRun('daily', { time: '23:30' }, at(2026, 11, 26, 8, 0));
  assert.equal(next, at(2026, 11, 26, 23, 30));
});

test('computeNextRun：weekly 命中下一个星期', async () => {
  // 2026-11-26 是周四；下一个周一 09:30 是 11-30
  const next = computeNextRun('weekly', { time: '09:30', weekdays: [1] }, at(2026, 11, 26, 17, 0));
  assert.equal(next, at(2026, 11, 30, 9, 30));
});

test('computeNextRun：weekly 多日取最近命中', async () => {
  const next = computeNextRun('weekly', { time: '08:00', weekdays: [1, 5] }, at(2026, 11, 26, 17, 0));
  assert.equal(next, at(2026, 11, 27, 8, 0)); // 周五
});

test('computeNextRun：monthly 大日在小月取当月最后一天', async () => {
  // 11-30 已过 → 下一个 31 日是 12-31
  const next = computeNextRun('monthly', { time: '08:00', days: [31] }, at(2026, 11, 30, 12, 0));
  assert.equal(next, at(2026, 12, 31, 8, 0));
});

test('computeNextRun：monthly 多日取最近命中日', async () => {
  const next = computeNextRun('monthly', { time: '10:00', days: [1, 15] }, at(2026, 11, 26, 17, 0));
  assert.equal(next, at(2026, 12, 1, 10, 0));
});

test('computeNextRun：monthly 31 号在小月自动取月末（与前端承诺一致）', async () => {
  assert.equal(computeNextRun('monthly', { time: '08:00', days: [31] }, at(2026, 11, 1, 12, 0)), at(2026, 11, 30, 8, 0));
  assert.equal(computeNextRun('monthly', { time: '08:00', days: [31] }, at(2026, 2, 1, 12, 0)), at(2026, 2, 28, 8, 0));
});

test('computeNextRun：monthly 同月后续日期不能被跳过', async () => {
  assert.equal(computeNextRun('monthly', { time: '08:00', days: [1, 15] }, at(2026, 11, 2, 12, 0)), at(2026, 11, 15, 8, 0));
  assert.equal(computeNextRun('monthly', { time: '08:00', days: [10, 20] }, at(2026, 11, 11, 12, 0)), at(2026, 11, 20, 8, 0));
});

test('computeNextRun：monthly 小月映射去重（30 与 31 同一天只跑一次）', async () => {
  assert.equal(computeNextRun('monthly', { time: '08:00', days: [30, 31] }, at(2026, 11, 1, 12, 0)), at(2026, 11, 30, 8, 0));
  assert.equal(computeNextRun('monthly', { time: '08:00', days: [30, 31] }, at(2026, 11, 30, 12, 0)), at(2026, 12, 30, 8, 0));
});

test('computeNextRun：cron 按表达式推进（分钟级）', async () => {
  const next = computeNextRun('cron', { expression: '*/2 * * * *' }, at(2026, 11, 26, 17, 1, 30));
  assert.ok(next > at(2026, 11, 26, 17, 1, 30));
  assert.equal(new Date(next).getMinutes() % 2, 0);
});

test('validateScheduleInput：非法输入逐类拦截', async () => {
  assert.ok(validateScheduleInput('daily', {})?.includes('HH:mm'));
  assert.ok(validateScheduleInput('weekly', { time: '09:00', weekdays: [] })?.includes('星期'));
  assert.ok(validateScheduleInput('monthly', { time: '09:00', days: [32] })?.includes('日期'));
  assert.ok(validateScheduleInput('cron', { expression: 'not a cron' })?.includes('无效'));
  assert.ok(validateScheduleInput('hourly', {})?.includes('节奏'));
  assert.equal(validateScheduleInput('daily', { time: '09:00' }), null);
  assert.equal(validateScheduleInput('cron', { expression: '0 9 * * 1-5' }), null);
});

test('upcomingRuns：连推三次单调递增', async () => {
  const times = upcomingRuns('daily', { time: '23:59' }, 3, at(2026, 11, 26, 12, 0));
  assert.equal(times.length, 3);
  assert.ok(times[0] < times[1] && times[1] < times[2]);
  assert.equal(fmt(times[0]), '2026-11-26 23:59');
});

test('describeSchedule：三种节奏的中文摘要', async () => {
  assert.equal(describeSchedule('daily', { time: '09:00' }), '每天 09:00');
  assert.equal(describeSchedule('weekly', { time: '09:30', weekdays: [1, 5] }), '每周 周一、周五 09:30');
  assert.equal(describeSchedule('monthly', { time: '08:00', days: [1, 31] }), '每月 1、31 日 08:00');
  assert.equal(describeSchedule('cron', { expression: '0 9 * * 1-5' }), 'cron：0 9 * * 1-5');
});

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  // 全量迁移（notifications 的深链列 requirement_id/automation_run_id/case_task_id 散布在
  // 056/084/094/113 等迁移，逐个挑会漏；与 aiUsage/backupJson 夹具同一口径）
  runMigrations(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role) VALUES (1, 'owner', 'x', '张三', 'member')`).run();
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, 'P')`).run();
  db.prepare(`INSERT INTO automation_environments (id, project_id, name, base_url) VALUES (1, 1, '默认环境', 'http://localhost:3000')`).run();
  // 一个 api 格式的最小可执行场景（launchScenarioRun 冻结最新 revision 快照）
  db.prepare(`INSERT INTO automation_scenarios (id, project_id, name, format, status) VALUES (10, 1, '冒烟场景', 'api', 'active')`).run();
  db.prepare(`INSERT INTO automation_scenario_revisions (scenario_id, version_no, source, checksum) VALUES (10, 1, '{"steps":[]}', 'c1')`).run();
  return db;
}

function insertSchedule(db: Database.Database, overrides: Record<string, unknown> = {}): number {
  const row = {
    project_id: 1, name: '每日回归', scenario_ids: '[10]', environment_name: '默认环境',
    continue_on_failure: 1, enabled: 1, schedule_kind: 'daily',
    schedule_config: JSON.stringify({ time: '09:00' }),
    next_run_at: at(2026, 11, 26, 9, 0), created_by_user_id: 1,
    ...overrides,
  };
  const result = db.prepare(`
    INSERT INTO automation_schedules (project_id, name, scenario_ids, environment_name, continue_on_failure, enabled, schedule_kind, schedule_config, next_run_at, created_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(row.project_id, row.name, row.scenario_ids, row.environment_name, row.continue_on_failure, row.enabled, row.schedule_kind, row.schedule_config, row.next_run_at, row.created_by_user_id);
  return Number(result.lastInsertRowid);
}

test('scanAutomationSchedules：到点触发运行并推进节拍', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  const scheduleId = insertSchedule(db, { schedule_kind: 'daily', schedule_config: JSON.stringify({ time: '09:00' }), next_run_at: at(2026, 11, 26, 9, 0) });
  const triggered = await scanAutomationSchedules(adb, at(2026, 11, 26, 10, 0));
  assert.equal(triggered, 1);
  const run = db.prepare(`SELECT id, trigger_type, schedule_id, total_count, created_by_user_id, status FROM automation_scenario_runs WHERE schedule_id=?`).get(scheduleId) as { id: number; trigger_type: string; schedule_id: number; total_count: number; created_by_user_id: number; status: string };
  assert.equal(run.trigger_type, 'single'); // 单场景 → single
  assert.equal(run.schedule_id, scheduleId);
  assert.equal(run.total_count, 1);
  assert.equal(run.created_by_user_id, 1);
  assert.equal(run.status, 'queued');
  const schedule = db.prepare(`SELECT next_run_at, last_run_id FROM automation_schedules WHERE id=?`).get(scheduleId) as { next_run_at: number; last_run_id: number };
  assert.equal(schedule.next_run_at, at(2026, 11, 27, 9, 0)); // 节拍推进到明天
  assert.equal(schedule.last_run_id, run.id);
  // 运行项快照已挂
  const items = db.prepare(`SELECT COUNT(*) AS n FROM automation_scenario_run_items WHERE run_id=?`).get(run.id) as { n: number };
  assert.equal(items.n, 1);
  await db.close();
});

test('scanAutomationSchedules：上次运行未结束 → 本拍跳过且节照常推进', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  const scheduleId = insertSchedule(db, { schedule_kind: 'cron', schedule_config: JSON.stringify({ expression: '*/5 * * * *' }), next_run_at: at(2026, 11, 26, 9, 0) });
  // 预置一条该任务仍在跑的运行
  db.prepare(`INSERT INTO automation_scenario_runs (project_id, trigger_type, status, environment_name, total_count, schedule_id) VALUES (1, 'batch', 'running', '默认环境', 1, ?)`).run(scheduleId);
  const triggered = await scanAutomationSchedules(adb, at(2026, 11, 26, 10, 0));
  assert.equal(triggered, 0);
  const schedule = db.prepare(`SELECT next_run_at FROM automation_schedules WHERE id=?`).get(scheduleId) as { next_run_at: number };
  assert.ok(schedule.next_run_at > at(2026, 11, 26, 10, 0)); // 节拍仍被推进，不会原地重试
  const runs = db.prepare(`SELECT COUNT(*) AS n FROM automation_scenario_runs`).get() as { n: number };
  assert.equal(runs.n, 1); // 没有第二条运行
  await db.close();
});

test('scanAutomationSchedules：场景不可用 → 发起失败发通知，节拍推进不重试', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  const scheduleId = insertSchedule(db, { scenario_ids: '[999]' }); // 不存在的场景
  const triggered = await scanAutomationSchedules(adb, at(2026, 11, 26, 10, 0));
  assert.equal(triggered, 0);
  const notifications = db.prepare(`SELECT user_id, type, title FROM notifications WHERE type='automation_run'`).all() as Array<{ user_id: number; type: string; title: string }>;
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].user_id, 1);
  assert.ok(notifications[0].title.includes('发起失败'));
  const schedule = db.prepare(`SELECT next_run_at, last_run_id FROM automation_schedules WHERE id=?`).get(scheduleId) as { next_run_at: number; last_run_id: number | null };
  assert.equal(schedule.next_run_at, at(2026, 11, 27, 9, 0));
  assert.equal(schedule.last_run_id, null);
  await db.close();
});

test('scanAutomationSchedules：未到期/停用任务不触发', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  insertSchedule(db, { next_run_at: at(2026, 11, 27, 9, 0) }); // 明天才到期
  insertSchedule(db, { name: '停用任务', enabled: 0, next_run_at: at(2026, 11, 26, 8, 0) }); // 已停用
  const triggered = await scanAutomationSchedules(adb, at(2026, 11, 26, 10, 0));
  assert.equal(triggered, 0);
  await db.close();
});

test('scanAutomationSchedules：环境缺失同样发通知', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  insertSchedule(db, { environment_name: '不存在' });
  await scanAutomationSchedules(adb, at(2026, 11, 26, 10, 0));
  const notifications = db.prepare(`SELECT title, content FROM notifications WHERE type='automation_run'`).all() as Array<{ title: string; content: string }>;
  assert.equal(notifications.length, 1);
  assert.ok(notifications[0].content.includes('环境'));
  await db.close();
});

test('computeNextRun：monthly 跨月连续推进不丢拍（扫描多轮）', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  const scheduleId = insertSchedule(db, { schedule_kind: 'monthly', schedule_config: JSON.stringify({ time: '08:00', days: [31] }), next_run_at: at(2026, 11, 30, 8, 0) });
  // 第一拍：11-30 08:00 到期 → 推进到 12-31 08:00
  await scanAutomationSchedules(adb, at(2026, 11, 30, 9, 0));
  const afterFirst = db.prepare(`SELECT next_run_at FROM automation_schedules WHERE id=?`).get(scheduleId) as { next_run_at: number };
  assert.equal(afterFirst.next_run_at, at(2026, 12, 31, 8, 0));
  // 第二拍：12-31 到期 → 推进到 2027-01-31（跨年）
  await scanAutomationSchedules(adb, at(2026, 12, 31, 9, 0));
  const afterSecond = db.prepare(`SELECT next_run_at FROM automation_schedules WHERE id=?`).get(scheduleId) as { next_run_at: number };
  assert.equal(afterSecond.next_run_at, at(2027, 1, 31, 8, 0));
  await db.close();
});

test('调度配置类型：ScheduleConfig 缺字段时 computeNextRun 走兜底不抛异常', async () => {
  const config = {} as ScheduleConfig;
  const next = computeNextRun('daily', config, at(2026, 11, 26, 17, 0));
  assert.equal(next, at(2026, 11, 27, 0, 0)); // time 缺失兜底 00:00
});
