/**
 * 跨文档批量生成：批次必须按需求文档分组（同一批只共享一个【文档理解】），
 * 且 source_point 的全局下标映射不能丢点；任务视图的逐点覆盖率必须按 result 里的归属统计。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-case-generation-batch-'));
process.chdir(workDir);

const { planCaseBatchesByDocument } = await import('../src/ai/caseDesign.js');
const { CASE_BATCH_POINTS } = await import('../src/ai/caseBatchPlan.js');
const { caseGenerationTaskView } = await import('../src/services/caseGenerationView.js');
const { db } = await import('../src/db.js');
const { getLatestCaseGenerationTask } = await import('../src/modules/tasks/index.js');

function points(count: number) {
  return Array.from({ length: count }, (_, index) => ({ point: `测试点${index + 1}`, category: '功能' }));
}

test('跨文档批次：每批只包含一个文档，且所有测试点恰好被覆盖一次', async () => {
  const testPoints = points(20);
  const docIds = [...Array(12).fill(1), ...Array(8).fill(2)];
  const plan = planCaseBatchesByDocument(testPoints, docIds, 20);
  assert.equal(plan.totalTarget, 20);
  assert.equal(plan.batches.reduce((sum, batch) => sum + batch.target, 0), 20);
  const seen: number[] = [];
  for (const batch of plan.batches) {
    assert.ok(batch.docKey === 1 || batch.docKey === 2);
    assert.ok(batch.points.length <= CASE_BATCH_POINTS);
    for (const index of batch.indexes) {
      assert.equal(docIds[index], batch.docKey);
      seen.push(index);
    }
  }
  assert.deepEqual([...seen].sort((left, right) => left - right), testPoints.map((_, index) => index));
});

test('跨文档批次：目标条数超过单文档容量时仍按容量分摊，不产生跨文档混合批', async () => {
  const testPoints = points(10);
  const docIds = [1, 1, 1, 1, 1, 2, 2, 2, 2, 2];
  const plan = planCaseBatchesByDocument(testPoints, docIds, 60);
  assert.ok(plan.totalTarget >= 50);
  // 单点一批（CASE_BATCH_POINTS=1）：每个文档 5 点各 5 批，两文档共 10 批，且不产生跨文档混合批
  assert.equal(plan.batches.length, 10);
  assert.ok(plan.batches.every((batch) => batch.points.length === 1));
  for (const batch of plan.batches) {
    assert.ok(batch.indexes.every((index) => docIds[index] === batch.docKey));
  }
});

test('任务视图：逐点覆盖率按生成结果的 requirement_point_id 统计，并回传多文档 id', async () => {
  // 需求点标题现在从 requirement_points 查询（scope.points 是测试点，不是需求点）：
  // 夹具补齐需求点行，锁定标题口径而不是回退成「需求点 #id」。
  const project = db.prepare(`SELECT id FROM projects ORDER BY id LIMIT 1`).get() as { id: number } | undefined;
  const projectId = project?.id ?? Number(db.prepare(`INSERT INTO projects (name) VALUES ('测试项目')`).run().lastInsertRowid);
  const requirementId = Number(db.prepare(`INSERT INTO requirements (project_id, name) VALUES (?, '测试需求')`).run(projectId).lastInsertRowid);
  db.prepare(`INSERT OR REPLACE INTO requirement_points (id, requirement_id, title) VALUES (11, ?, '点A')`).run(requirementId);
  db.prepare(`INSERT OR REPLACE INTO requirement_points (id, requirement_id, title) VALUES (12, ?, '点B')`).run(requirementId);
  const row = {
    id: 9,
    project_id: 2,
    requirement_id: 0,
    status: 'succeeded',
    error: null,
    progress_json: '{"done":1,"total":1,"cases":3}',
    result_json: JSON.stringify([
      { title: 'A', requirement_point_id: 11 },
      { title: 'B', requirement_point_id: 11 },
      { title: 'C', requirement_point_id: null },
    ]),
    failures_json: null,
    scope_json: JSON.stringify({
      origin: 'requirements_batch',
      requirement_id: null,
      requirement_ids: [3, 4],
      pointRequirementIds: [3, 4],
      points: [
        { point: '点A', category: '功能' },
        { point: '点B', category: '功能' },
      ],
      options: { pointIds: [11, 12] },
    }),
    consumed_at: null,
    created_at: '2026-10-23 10:00:00',
    finished_at: '2026-10-23 10:01:00',
    origin: 'requirements_batch',
  };
  const view = await caseGenerationTaskView(row as never, false, true);
  assert.deepEqual(view.requirement_ids, [3, 4]);
  assert.equal(view.origin, 'requirements_batch');
  assert.deepEqual(view.point_coverage, [
    { point_id: 11, title: '点A', cases: 2 },
    { point_id: 12, title: '点B', cases: 0 },
  ]);
  assert.equal(view.requirement_coverage_complete, false);
  // 旧任务没有 test_point_index，不能据此判定“全部未覆盖”
  assert.equal(view.coverage_complete, undefined);
});

test('最近任务恢复：批量入口的任务不会混进工作台，工作台仍能恢复迁移前 origin 为空的任务', async () => {
  const projectId = 991;
  const userId = 1;
  const requirementId = 3;
  const insert = db.prepare(`INSERT INTO requirement_extraction_tasks
    (project_id, requirement_id, created_by_user_id, status, kind, scope_json, created_at, updated_at, origin)
    VALUES (?, ?, ?, 'succeeded', 'case_generation', ?, '2026-10-23 10:00:00', '2026-10-23 10:00:00', ?)`);
  const batch = insert.run(projectId, requirementId, userId, JSON.stringify({
    origin: 'requirements_batch', requirement_id: requirementId, points: [], options: { pointIds: [] },
  }), 'requirements_batch');
  insert.run(projectId, requirementId, userId, JSON.stringify({
    origin: 'point_workbench', requirement_id: requirementId, points: [], options: { pointIds: [] },
  }), null);

  const workbenchTask = await getLatestCaseGenerationTask(projectId, userId, requirementId, 'point_workbench');
  assert.ok(workbenchTask);
  assert.notEqual(workbenchTask.id, Number(batch.lastInsertRowid));
  assert.equal(workbenchTask.origin, null);

  const batchTask = await getLatestCaseGenerationTask(projectId, userId, requirementId, 'requirements_batch');
  assert.equal(Number(batchTask?.id), Number(batch.lastInsertRowid));
});
