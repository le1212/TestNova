/**
 * 重启续跑端到端：任务已有完整批次断点时，恢复流程必须直接复用结果，不能再调用模型。
 * 用空 AI 配置运行；若断点未被识别，生成会因缺少 API Key 失败，测试即可暴露。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-case-generation-resume-'));
process.chdir(workDir);

const { db } = await import('../src/db.js');
const { CASE_GENERATION_PROMPT_VERSION } = await import('../src/ai/caseDesign.js');
const { getAiConfig } = await import('../src/ai/client.js');
const { createCaseGenerationCheckpoint, resumeRunningCaseGenerationTasks } = await import('../src/modules/tasks/index.js');

const waitFor = async (predicate: () => boolean, timeoutMs = 5_000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
};

test('重启续跑：完整断点直接复用，不重新调用模型', async () => {
  const projectId = Number(db.prepare(`INSERT INTO projects (name) VALUES ('续跑项目')`).run().lastInsertRowid);
  const requirementId = Number(db.prepare(`INSERT INTO requirements (project_id, name) VALUES (?, '续跑需求')`).run(projectId).lastInsertRowid);
  db.prepare(`INSERT INTO requirement_points (id, requirement_id, title) VALUES (11, ?, '点A')`).run(requirementId);
  db.prepare(`INSERT INTO requirement_points (id, requirement_id, title) VALUES (12, ?, '点B')`).run(requirementId);

  const scope = {
    origin: 'point_workbench',
    requirement_id: requirementId,
    requirement_ids: [requirementId],
    pointRequirementIds: [requirementId, requirementId],
    points: [
      { point: '测试点A', category: '功能', test_point_id: null },
      { point: '测试点B', category: '功能', test_point_id: null },
    ],
    options: { count: 2, style: '详细', pointIds: [11, 12] },
  };
  const created = db.prepare(`INSERT INTO requirement_extraction_tasks
    (project_id, requirement_id, created_by_user_id, status, kind, scope_json, progress_json, created_at, updated_at, origin, model, prompt_version)
    VALUES (?, ?, NULL, 'running', 'case_generation', ?, ?, '2026-10-30 10:00:00', '2026-10-30 10:00:00', 'point_workbench', ?, ?)`)
    .run(projectId, requirementId, JSON.stringify(scope), JSON.stringify({ done: 0, total: 0, cases: 0 }), getAiConfig().model, CASE_GENERATION_PROMPT_VERSION);
  const taskId = Number(created.lastInsertRowid);

  // 单点一批（CASE_BATCH_POINTS=1）：断点按测试点粒度保存，两个点各存一条
  const checkpoint = await createCaseGenerationCheckpoint(taskId);
  await checkpoint.save({
    mode: 'main',
    docKey: requirementId,
    pointIndexes: [0],
    target: 1,
    cases: [
      { title: '点A用例', precondition: '已登录并进入页面', steps: ['步骤1', '步骤2'], expected: '1. 结果A', priority: 'P1', type: '功能', tags: [], test_point_index: 0, quality_issues: [] },
    ] as any,
  });
  await checkpoint.save({
    mode: 'main',
    docKey: requirementId,
    pointIndexes: [1],
    target: 1,
    cases: [
      { title: '点B用例', precondition: '已登录并进入页面', steps: ['步骤1', '步骤2'], expected: '1. 结果B', priority: 'P1', type: '功能', tags: [], test_point_index: 1, quality_issues: [] },
    ] as any,
  });

  assert.equal(await resumeRunningCaseGenerationTasks(), 1);
  const finished = await waitFor(() => {
    const row = db.prepare(`SELECT status, result_json FROM requirement_extraction_tasks WHERE id = ?`).get(taskId) as
      | { status: string; result_json: string | null }
      | undefined;
    return row?.status === 'succeeded';
  });
  assert.equal(finished, true);
  const row = db.prepare(`SELECT result_json FROM requirement_extraction_tasks WHERE id = ?`).get(taskId) as { result_json: string };
  const result = JSON.parse(row.result_json);
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((item: any) => item.title), ['点A用例', '点B用例']);
  assert.ok(result.every((item: any) => item.generation_task_id === taskId));
});
