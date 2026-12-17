import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { createAsyncDatabase } from '../src/db/async.js';
import { buildWorkspaceData, type WorkspaceQuery } from '../src/services/workspace.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

/** 夹具：两项目、两用户，覆盖分项目隔离、四段待办、四类动态与上期环比。
 *  时间锚定「本周一 / 上周一」而非相对天数：否则周一运行时「昨天」会滑出本周窗口，断言随星期几漂移。 */
function seed(db: Database.Database): void {
  db.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES
      (1, 'alice', '爱丽丝', 'x', 'admin'), (2, 'bob', '鲍勃', 'x', 'member');
    INSERT INTO roles (id, name, code, enabled) VALUES (1, '项目管理员', 'project_admin', 1);
    INSERT INTO projects (id, name) VALUES (1, '项目甲'), (2, '项目乙');
    INSERT INTO cases (id, project_id, title, priority, author_user_id, created_at, updated_at) VALUES
      (100, 1, '本周用例', 'P1', 1, datetime(date('now','-6 days','weekday 1')), datetime(date('now','-6 days','weekday 1'))),
      (101, 1, '上期用例', 'P2', 1, datetime(date('now','-6 days','weekday 1','-7 days')), datetime(date('now','-6 days','weekday 1','-7 days'))),
      (102, 2, '乙项目用例', 'P1', 1, datetime(date('now','-6 days','weekday 1')), datetime(date('now','-6 days','weekday 1')));
    INSERT INTO versions (id, project_id, name, code) VALUES (1, 1, 'V1', 'V1');
    INSERT INTO rounds (id, version_id, name, status) VALUES (1, 1, '进行轮次', 'running');
    INSERT INTO round_cases (round_id, case_id) VALUES (1, 100), (1, 101);
    INSERT INTO exec_records (id, case_id, version_id, round_id, executor, executed_at, result) VALUES
      (1, 100, 1, 1, '爱丽丝', datetime(date('now','-6 days','weekday 1')), 'passed'),
      (2, 101, 1, 1, '爱丽丝', datetime(date('now','-6 days','weekday 1','-7 days')), 'failed'),
      (3, 102, NULL, NULL, '爱丽丝', datetime(date('now','-6 days','weekday 1')), 'passed');
    INSERT INTO defects (id, project_id, defect_no, title, severity, priority, status,
                         reporter_user_id, assignee_user_id, verifier_user_id, target_fix_date,
                         created_at, updated_at) VALUES
      (1, 1, 'BUG-1', '待我处理', 'high', 'P0', 'in_progress', 1, 1, 2, date('now','+2 days'), datetime(date('now','-6 days','weekday 1')), datetime('now')),
      (2, 1, 'BUG-2', '待我验证', 'medium', 'P1', 'pending_verification', 2, 2, 1, NULL, datetime(date('now','-6 days','weekday 1')), datetime('now')),
      (3, 1, 'BUG-3', '已逾期', 'critical', 'P0', 'acknowledged', 1, 1, 2, date('now','-5 days'), datetime(date('now','-6 days','weekday 1','-7 days')), datetime('now')),
      (4, 2, 'BUG-4', '乙项目缺陷', 'low', 'P3', 'new', 2, 2, 2, NULL, datetime(date('now','-6 days','weekday 1')), datetime('now'));
    INSERT INTO defect_comments (id, defect_id, user_id, content, created_at) VALUES
      (1, 1, 1, '已复现', datetime('now','-3 hours'));
    INSERT INTO case_action_logs (id, case_id, user_id, user_name, action, summary, created_at) VALUES
      (1, 100, 1, '爱丽丝', 'update', '更新预期', datetime('now','-2 hours'));
    INSERT INTO notifications (id, user_id, project_id, defect_id, type, title, content, created_at) VALUES
      (1, 1, 1, 1, 'assignment', '缺陷指派给你', 'BUG-1', datetime('now','-1 hour')),
      (2, 1, NULL, NULL, 'round_due_soon', '轮次即将到期', '', datetime('now','-30 minutes')),
      (3, 2, 2, NULL, 'case_generation_task', '他人通知', '', datetime('now','-1 hour'));
  `);
}

const baseQuery: WorkspaceQuery = {
  projectId: null, range: 'week', defectScope: 'all', defectPage: 1, defectPageSize: 8,
  activityKind: 'all', activityPage: 1, activityPageSize: 10,
};

function query(overrides: Partial<WorkspaceQuery> = {}): WorkspaceQuery {
  return { ...baseQuery, ...overrides };
}

function build(db: Database.Database, overrides: Partial<WorkspaceQuery> = {}, isAdmin = true): Promise<any> {
  return buildWorkspaceData(createAsyncDatabase(db), { userId: 1, myName: '爱丽丝', isAdmin, query: query(overrides) });
}

test('工作台聚合保留旧契约字段并按范围给出环比', async () => {
  const db = createDatabase();
  seed(db);
  const data = await build(db);

  assert.equal(data.my_cases_count, 3);
  assert.equal(data.my_defects_count, 3);
  assert.equal(data.pending_verify_count, 1);
  assert.equal(data.executed_this_week, 2);
  assert.equal(data.created_this_week, 3);
  assert.equal(data.deltas.executed_this_week.previous, 1);
  assert.equal(data.deltas.created_this_week.previous, 2);
  assert.equal(data.scope.range_label, '本周');
  assert.equal(data.trend.length, 7);
  assert.ok(data.trend.some((point: any) => point.executed > 0));
  assert.ok(data.recent_activity.length > 0, '旧调用方仍能拿到 recent_activity');
  assert.equal(data.recent_activity.length, Math.min(10, data.recent_activity.length));
});

test('四段待办计数与列表同源，分页与项目过滤正确', async () => {
  const db = createDatabase();
  seed(db);
  const all = await build(db);
  assert.deepEqual(all.defect_counts, { all: 3, assigned: 2, verify: 1, overdue: 1 });
  assert.equal(all.defect_total, 3);

  const verify = await build(db, { defectScope: 'verify' });
  assert.equal(verify.defect_total, 1);
  assert.equal(verify.my_defects[0].defect_no, 'BUG-2');

  const overdue = await build(db, { defectScope: 'overdue' });
  assert.equal(overdue.defect_total, 1);
  assert.equal(overdue.my_defects[0].defect_no, 'BUG-3');

  const paged = await build(db, { defectPageSize: 2, defectPage: 2 });
  assert.equal(paged.my_defects.length, 1);
  assert.equal(paged.defect_total, 3);

  const projectOne = await build(db, { projectId: 1 });
  assert.equal(projectOne.my_cases_count, 2);
  assert.equal(projectOne.defect_counts.all, 3);
  assert.equal(projectOne.scope.project_name, '项目甲');
});

test('非管理员只见所属项目数据，且系统级通知保留', async () => {
  const db = createDatabase();
  seed(db);
  db.exec(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 1, 1)`);
  const data = await build(db, {}, false);
  // 夹具用 admin 角色创建用户，isAdmin=false 时按成员表判定：仅项目甲可见
  assert.equal(data.my_cases_count, 2);
  assert.equal(data.defect_counts.all, 3);
  assert.ok(data.activity.some((item: any) => item.kind === 'notification' && item.project_id === null));
  assert.ok(!data.activity.some((item: any) => item.title === '他人通知'));
});

test('动态四类筛选、未读标记与分页', async () => {
  const db = createDatabase();
  seed(db);
  const all = await build(db, { activityPageSize: 50 });
  assert.equal(all.activity_total, 7);
  assert.equal(all.activity_unread, 2);
  assert.equal(all.activity.filter((item: any) => item.unread).length, 2);
  assert.ok(all.activity.some((item: any) => item.kind === 'execution'));
  assert.ok(all.activity.some((item: any) => item.kind === 'comment'));
  assert.ok(all.activity.some((item: any) => item.kind === 'case_change'));
  assert.ok(all.activity.some((item: any) => item.kind === 'notification'));

  const execution = await build(db, { activityKind: 'execution' });
  assert.equal(execution.activity_total, 3);
  assert.ok(execution.activity.every((item: any) => item.kind === 'execution'));

  const collaboration = await build(db, { activityKind: 'collaboration' });
  assert.equal(collaboration.activity_total, 2);

  const task = await build(db, { activityKind: 'task' });
  assert.equal(task.activity_total, 2);
  assert.ok(task.activity.every((item: any) => item.kind === 'notification'));
  assert.ok(task.activity.some((item: any) => item.link === '/defects/1'), '通知中心与工作台统一使用详情路由');

  const secondPage = await build(db, { activityPageSize: 2, activityPage: 2 });
  assert.equal(secondPage.activity.length, 2);
  assert.equal(secondPage.activity_total, 7);
});

test('无可见项目时不泄漏任何业务数据', async () => {
  const db = createDatabase();
  seed(db);
  const data = await build(db, {}, false);
  // 无 project_members 记录 => 业务表全部恒假，仅系统级通知可出现
  assert.equal(data.my_cases_count, 0);
  assert.equal(data.defect_counts.all, 0);
  assert.equal(data.executed_this_week, 0);
  assert.ok(data.activity.every((item: any) => item.kind === 'notification' && item.project_id === null));
});

test('本月与全部时间范围的时间窗口可聚合', async () => {
  const db = createDatabase();
  seed(db);
  const month = await build(db, { range: 'month' });
  assert.equal(month.scope.range_label, '本月');
  assert.ok(month.trend.length >= 1 && month.trend.length <= 31);

  const all = await build(db, { range: 'all' });
  assert.equal(all.scope.range_label, '全部时间');
  assert.equal(all.trend.length, 30);
  assert.equal(all.deltas.executed_this_week.previous, 0);
});
