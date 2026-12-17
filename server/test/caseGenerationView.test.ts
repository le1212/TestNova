import assert from 'node:assert/strict';
import test from 'node:test';
import { caseGenerationTaskView } from '../src/services/caseGenerationView.js';

function taskRow(resultCases: unknown[], scopePoints: unknown[]) {
  return {
    id: 1,
    project_id: 18,
    requirement_id: 25,
    status: 'succeeded',
    error: null,
    progress_json: JSON.stringify({ done: 1, total: 1, cases: resultCases.length }),
    result_json: JSON.stringify(resultCases),
    failures_json: null,
    consumed_at: null,
    created_at: '2026-01-01 00:00:00',
    finished_at: '2026-01-01 00:00:01',
    scope_json: JSON.stringify({
      origin: 'point_workbench',
      options: { pointIds: [3869] },
      points: scopePoints,
    }),
  } as any;
}

const databaseStub = {
  all: async () => [{ id: 3869, title: '分类页加购物袋' }],
} as any;

test('用例覆盖：旧任务全为 null 的 test_point_index 不能被 Number(null)=0 当成已覆盖', async () => {
  const row = taskRow(
    [{ requirement_point_id: 3869, test_point_index: null }],
    [{ point: '测试点A', test_point_id: 11 }],
  );
  const view = await caseGenerationTaskView(row, true, true, databaseStub);
  assert.equal(view.test_point_coverage, undefined);
});

test('用例覆盖：明确的 test_point_index=0 才能计数', async () => {
  const row = taskRow(
    [{ requirement_point_id: 3869, test_point_index: 0 }],
    [{ point: '测试点A', test_point_id: 11 }],
  );
  const view = await caseGenerationTaskView(row, true, true, databaseStub);
  assert.equal(view.test_point_coverage?.[0]?.cases, 1);
});
