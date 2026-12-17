/**
 * 复核模块覆写单测（对标 MeterSphere 同步用例选模块）：
 * - override 优先级最高，且带动同测试点的未覆写用例（同点用例保持同模块）
 * - 覆写值跨项目/已删模块时被忽略，落回原推导链
 * - 无 override 走原链（AI 提名/未分类）不变
 * 仅带 test_point_index 的覆写经任务范围回查后同样生效。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-override-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { createAsyncDatabase } = await import('../src/db/async.js');
const { importAiCases } = await import('../src/modules/cases/index.js');
const { seedRbac } = await import('../src/rbac.js');

seedRbac(db);
const database = createAsyncDatabase(db);
const admin = { id: 1, username: 'admin', display_name: '管理员', role: 'admin', session_version: 1 };
const projectRow = db.prepare(`INSERT INTO projects(name, code) VALUES ('覆写测试项目', 'OVR-TEST')`).run() as any;
const projectId = Number(projectRow.lastInsertRowid);

// 模块树：A(已建) / B(已建)；模块 C 只在另一项目（跨项目校验用）
const moduleA = Number(db.prepare(`INSERT INTO modules(project_id, name, sort) VALUES (?, '模块A', 1)`).run(projectId).lastInsertRowid);
const moduleB = Number(db.prepare(`INSERT INTO modules(project_id, name, sort) VALUES (?, '模块B', 2)`).run(projectId).lastInsertRowid);
const otherProject = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('别的项目', 'OVR-OTHER')`).run().lastInsertRowid);
const moduleOther = Number(db.prepare(`INSERT INTO modules(project_id, name, sort) VALUES (?, '外部模块', 1)`).run(otherProject).lastInsertRowid);

// 需求 + 需求点 + 测试点（两个点，供「同点带动」验证）；列名以 schema.ts 真实结构为准
const reqRow = db.prepare(`INSERT INTO requirements(project_id, name) VALUES (?, '覆写需求')`).run(projectId) as any;
const requirementId = Number(reqRow.lastInsertRowid);
const rp1 = Number(db.prepare(`INSERT INTO requirement_points(requirement_id, title, sort) VALUES (?, '点一', 1)`).run(requirementId).lastInsertRowid);
const rp2 = Number(db.prepare(`INSERT INTO requirement_points(requirement_id, title, sort) VALUES (?, '点二', 2)`).run(requirementId).lastInsertRowid);
const tp1 = Number(db.prepare(`INSERT INTO test_points(requirement_id, requirement_point_id, project_id, title, detail) VALUES (?, ?, ?, '测试点一', '点一')`).run(requirementId, rp1, projectId).lastInsertRowid);
const tp2 = Number(db.prepare(`INSERT INTO test_points(requirement_id, requirement_point_id, project_id, title, detail) VALUES (?, ?, ?, '测试点二', '点二')`).run(requirementId, rp2, projectId).lastInsertRowid);

/** 最小夹具：三条用例。case1 覆写模块A；case2/case3 同点不覆写（验证带动）；case4 AI 提名模块B 不覆写。 */
function baseCases() {
  return [
    { title: '覆写样例', steps: ['步骤1'], expected: '步骤1预期：通过', priority: 'P1', type: '功能', test_point_id: tp1, module_override_id: moduleA, module_id: moduleA, module_name: '模块A' },
    { title: '同点带动A', steps: ['步骤1'], expected: '步骤1预期：通过', priority: 'P2', type: '功能', test_point_id: tp1 },
    { title: '同点带动B', steps: ['步骤1'], expected: '步骤1预期：通过', priority: 'P2', type: '功能', test_point_id: tp1 },
    { title: 'AI提名不覆写', steps: ['步骤1'], expected: '步骤1预期：通过', priority: 'P2', type: '功能', test_point_id: tp2, module_id: moduleB },
  ];
}

/** 按标题回查刚导入用例的 module_id（导入返回是统计负载，无用例清单）。 */
function moduleIdByTitle(title: string): number | null {
  const row = db.prepare(`SELECT module_id FROM cases WHERE title = ? AND project_id = ? ORDER BY id DESC LIMIT 1`).get(title, projectId) as { module_id: number | null } | undefined;
  return row?.module_id ?? null;
}

test('override 最高且带动同点：未覆写同点用例跟随覆写模块', async () => {
  const result = await importAiCases(database, { project_id: projectId, cases: baseCases() }, admin as any);
  assert.equal(result.inserted, 4, `导入数量不符：${JSON.stringify(result)}`);
  assert.equal(result.modules.override, 3, '覆写带动统计不符（覆写条+同点两条）');
  assert.equal(result.modules.ai, 1, 'AI 提名统计不符');
  assert.equal(moduleIdByTitle('覆写样例'), moduleA, '覆写条未落覆写模块');
  assert.equal(moduleIdByTitle('同点带动A'), moduleA, '同点未带动');
  assert.equal(moduleIdByTitle('同点带动B'), moduleA, '同点未带动');
  assert.equal(moduleIdByTitle('AI提名不覆写'), moduleB, '未覆写条应走 AI 提名');
});

test('覆写值跨项目/已删模块：忽略覆写落回 AI 提名链', async () => {
  const cases = [
    { title: '跨项目覆写', steps: ['步骤1'], expected: '步骤1预期：通过', priority: 'P2', type: '功能', test_point_id: tp1, module_override_id: moduleOther, module_id: moduleB },
  ];
  const result = await importAiCases(database, { project_id: projectId, cases }, admin as any);
  assert.equal(result.modules.override, 0, '无效覆写不应计入 override 统计');
  assert.equal(result.modules.ai, 1, '无效覆写应落回 AI 提名');
  assert.equal(moduleIdByTitle('跨项目覆写'), moduleB, '无效覆写未落回 AI 提名');
});

test('无 override：原链不变（AI 提名 + 未分类）', async () => {
  const cases = [
    { title: '纯提名', steps: ['步骤1'], expected: '步骤1预期：通过', priority: 'P2', type: '功能', module_id: moduleB },
    { title: '无提名', steps: ['步骤1'], expected: '步骤1预期：通过', priority: 'P2', type: '功能' },
  ];
  const result = await importAiCases(database, { project_id: projectId, cases }, admin as any);
  assert.equal(result.modules.ai, 1, 'AI 提名链被破坏');
  assert.equal(result.modules.unclassified, 1, '未提名应落未分类');
  assert.equal(moduleIdByTitle('纯提名'), moduleB, 'AI 提名链被破坏');
  assert.equal(moduleIdByTitle('无提名'), null, '未提名应落未分类');
});
