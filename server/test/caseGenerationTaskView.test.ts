/**
 * 用例生成任务视图：必须带上本次生成覆盖的需求点 id。
 * 工作台据此判断「最近一次任务是不是当前需求点/勾选范围的」，避免关闭抽屉后
 * 在另一个需求点的工作台里恢复并展示旧用例（本文件锁定该契约）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-case-task-view-'));
process.chdir(workDir);

const { caseGenerationTaskView } = await import('../src/services/caseGenerationView.js');

function taskRow(scope: unknown, extra: Record<string, unknown> = {}) {
  return {
    id: 1,
    project_id: 2,
    requirement_id: 3,
    status: 'succeeded',
    error: null,
    progress_json: '{"done":1,"total":1,"cases":2}',
    result_json: '[]',
    failures_json: null,
    scope_json: JSON.stringify(scope),
    consumed_at: null,
    created_at: '2026-10-22 10:00:00',
    finished_at: '2026-10-22 10:01:00',
    ...extra,
  };
}

test('caseGenerationTaskView：回传去重后的生成范围需求点，前端按范围恢复任务', async () => {
  const view = await caseGenerationTaskView(taskRow({
    origin: 'point_workbench',
    requirement_id: 3,
    points: [
      { point: '登录页', category: '功能', requirement_point_id: 11 },
      { point: '未归属测试点', category: '功能' },
      { point: '订单列表', category: '功能', requirement_point_id: 12 },
    ],
    options: { pointIds: [11, null, 11, 12] },
  }) as never);
  assert.deepEqual(view.scope_point_ids, [11, 12]);
  assert.equal(view.requirement_id, 3);
  assert.equal(view.origin, 'point_workbench');
});

test('caseGenerationTaskView：范围缺失/全为未归属时返回空数组，前端按需拒绝恢复', async () => {
  const view = await caseGenerationTaskView(taskRow({
    origin: 'ai_panel',
    requirement_id: null,
    points: [{ point: '未归属测试点', category: '功能' }],
    options: { pointIds: [null, 0, -1, 'x'] },
  }, { requirement_id: 0 }) as never);
  assert.deepEqual(view.scope_point_ids, []);
  assert.equal(view.requirement_id, null);
  // 坏 JSON 不抛错：坏任务不能拖垮整个任务列表
  const broken = await caseGenerationTaskView({ ...taskRow({}), scope_json: '{bad' } as never);
  assert.deepEqual(broken.scope_point_ids, []);
});

test('caseGenerationTaskView：测试点级覆盖暴露“需求点已覆盖但测试点无用例”的缺口', async () => {
  const view = await caseGenerationTaskView(taskRow({
    origin: 'point_workbench',
    requirement_id: 3,
    points: [
      { point: '登录-正常登录', category: '功能', test_point_id: 501 },
      { point: '登录-密码错误', category: '异常', test_point_id: 502 },
    ],
    options: { pointIds: [11, 11] },
  }, {
    result_json: JSON.stringify([
      { title: '正常登录', requirement_point_id: 11, test_point_index: 0 },
    ]),
  }) as never, false, true);
  assert.deepEqual(view.test_point_coverage, [
    { index: 0, test_point_id: 501, title: '登录-正常登录', requirement_point_id: 11, cases: 1 },
    { index: 1, test_point_id: 502, title: '登录-密码错误', requirement_point_id: 11, cases: 0 },
  ]);
  assert.equal(view.requirement_coverage_complete, true);
  assert.equal(view.coverage_complete, false);
});
