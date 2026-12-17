/**
 * 需求分类驱动的模块树：空项目按「端 → 分类」自动建树、幂等、只补空模块、不覆盖人工归属。
 * 这是生成/导入源头的兜底：模块清单为空时不再让用例全部未分类。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.chdir(mkdtempSync(join(tmpdir(), 'tcm-requirement-modules-')));

const { db } = await import('../src/db.js');
const { createAsyncDatabase } = await import('../src/db/async.js');
const adb = createAsyncDatabase(db);
const { backfillCaseModulesFromPoints, bootstrapRequirementModules } = await import('../src/modules/requirements/index.js');

function seedProject(projectId: number, endpointCount: number) {
  db.prepare(`INSERT INTO projects (id, name) VALUES (?, ?)`).run(projectId, `项目${projectId}`);
  const endpoints: number[] = [];
  for (let index = 1; index <= endpointCount; index += 1) {
    const info = db.prepare(
      `INSERT INTO project_endpoints (project_id, endpoint_key, name, sort) VALUES (?, ?, ?, ?)`
    ).run(projectId, `ep-${projectId}-${index}`, `端${index}`, index);
    endpoints.push(Number(info.lastInsertRowid));
  }
  return endpoints;
}

function seedPoint(projectId: number, endpointId: number | null, category: string, title: string): number {
  const requirementId = Number(
    db.prepare(`INSERT INTO requirements (project_id, name) VALUES (?, ?)`).run(projectId, `需求${projectId}`).lastInsertRowid
  );
  const pointId = Number(
    db.prepare(`INSERT INTO requirement_points (requirement_id, title, endpoint_id, category, sort) VALUES (?, ?, ?, ?, 1)`)
      .run(requirementId, title, endpointId, category).lastInsertRowid
  );
  return pointId;
}

function seedCase(projectId: number, pointId: number, title: string, moduleId: number | null = null): number {
  return Number(
    db.prepare(`INSERT INTO cases (project_id, title, requirement_point_id, module_id) VALUES (?, ?, ?, ?)`)
      .run(projectId, title, pointId, moduleId).lastInsertRowid
  );
}

test('空项目：按端 + 分类建两级模块，用例按需求点回填，重复调用幂等', async () => {
  const projectId = 9101;
  const [endpointA, endpointB] = seedProject(projectId, 2);
  const pointA = seedPoint(projectId, endpointA, '订单', '订单列表');
  const pointB = seedPoint(projectId, endpointB, '会员', '会员列表');
  seedCase(projectId, pointA, '订单列表展示');
  seedCase(projectId, pointB, '会员列表展示');

  const first = await bootstrapRequirementModules(adb, projectId, { auditUser: '' });
  assert.equal(first.created.length, 4); // 2 顶层 + 2 分类
  const second = await bootstrapRequirementModules(adb, projectId, { auditUser: '' });
  assert.equal(second.created.length, 0);

  const backfill = await backfillCaseModulesFromPoints(adb, projectId);
  assert.equal(backfill.updated, 2);
  assert.equal(backfill.unmatched, 0);
  const rows = db.prepare(`
    SELECT c.title, m.name AS module, parent.name AS parent
    FROM cases c JOIN modules m ON m.id = c.module_id LEFT JOIN modules parent ON parent.id = m.parent_id
    WHERE c.project_id = ? ORDER BY c.id
  `).all(projectId) as Array<{ title: string; module: string; parent: string }>;
  assert.deepEqual(rows.map((row) => `${row.parent}/${row.module}`), ['端1/订单', '端2/会员']);
});

test('onlyWhenEmpty：项目已有模块时不再自动建树（不污染人工模块）', async () => {
  const projectId = 9102;
  const [endpoint] = seedProject(projectId, 1);
  seedPoint(projectId, endpoint, '订单', '订单列表');
  db.prepare(`INSERT INTO modules (project_id, name, sort) VALUES (?, '人工模块', 1)`).run(projectId);

  const result = await bootstrapRequirementModules(adb, projectId, { auditUser: '' });
  assert.equal(result.created.length, 0);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM modules WHERE project_id = ?`).get(projectId) as { c: number };
  assert.equal(total.c, 1);
});

test('回填只补空模块，不覆盖已有归属；分类为空的需求点保持未分类', async () => {
  const projectId = 9103;
  const [endpoint] = seedProject(projectId, 1);
  const orderPoint = seedPoint(projectId, endpoint, '订单', '订单列表');
  const emptyPoint = seedPoint(projectId, endpoint, '', '无分类页面');
  await bootstrapRequirementModules(adb, projectId, { auditUser: '' });
  const manualModule = Number(
    db.prepare(`INSERT INTO modules (project_id, name, sort) VALUES (?, '人工模块', 9)`).run(projectId).lastInsertRowid
  );
  const manualCase = seedCase(projectId, orderPoint, '人工归属用例', manualModule);
  const pendingCase = seedCase(projectId, orderPoint, '待回填用例');
  const emptyCase = seedCase(projectId, emptyPoint, '无分类用例');

  const backfill = await backfillCaseModulesFromPoints(adb, projectId);
  assert.equal(backfill.updated, 1);
  assert.equal(backfill.unmatched, 1);
  const moduleOf = (caseId: number) =>
    (db.prepare(`SELECT module_id FROM cases WHERE id = ?`).get(caseId) as { module_id: number | null }).module_id;
  assert.equal(moduleOf(manualCase), manualModule);
  assert.ok(moduleOf(pendingCase));
  assert.equal(moduleOf(emptyCase), null);
});

test('caseIds：导入批次只回填本批用例', async () => {
  const projectId = 9104;
  const [endpoint] = seedProject(projectId, 1);
  const pointId = seedPoint(projectId, endpoint, '订单', '订单列表');
  await bootstrapRequirementModules(adb, projectId, { auditUser: '' });
  const first = seedCase(projectId, pointId, '批次内用例');
  const outside = seedCase(projectId, pointId, '批次外用例');

  const backfill = await backfillCaseModulesFromPoints(adb, projectId, { caseIds: [first] });
  assert.equal(backfill.updated, 1);
  const moduleOf = (caseId: number) =>
    (db.prepare(`SELECT module_id FROM cases WHERE id = ?`).get(caseId) as { module_id: number | null }).module_id;
  assert.ok(moduleOf(first));
  assert.equal(moduleOf(outside), null);
});
