/**
 * 审计整改回归：需求域与缺陷域的跨项目隔离。
 * - 需求：文档/需求点/场景/批注读取按 story.read，写入按 story.write/annotation.write；
 * - 缺陷：列表/统计/看板/重复候选按 bug.read，评论与关联写入按 bug.create（访客只读）；
 * - 跨项目与资源不存在同形 404，项目内缺权限码 403，拒绝必须不写库。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-domain-isolation-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { seedRbac } = await import('../src/rbac.js');
const { signToken } = await import('../src/auth.js');
const { requirementsRouter } = await import('../src/modules/requirements/routes.js');
const { defectsRouter } = await import('../src/modules/defects/routes.js');

seedRbac(db);

const projectA = Number(db.prepare(`INSERT INTO projects(id, name, code) VALUES (11, '需求缺陷A', 'DOM-A')`).run().lastInsertRowid);
const projectB = Number(db.prepare(`INSERT INTO projects(id, name, code) VALUES (22, '需求缺陷B', 'DOM-B')`).run().lastInsertRowid);

function addUser(username: string): number {
  return Number(db.prepare(`INSERT INTO users(username, display_name, password_hash, role, status) VALUES (?, ?, 'x', 'member', 'active')`).run(username, username).lastInsertRowid);
}
function grant(userId: number, projectId: number, roleCode: string): void {
  const role = db.prepare(`SELECT id FROM roles WHERE code = ?`).get(roleCode) as { id: number };
  db.prepare(`INSERT INTO project_members(project_id, user_id, role_id) VALUES (?, ?, ?)`).run(projectId, userId, role.id);
}

function grantCustom(userId: number, projectId: number, code: string): void {
  const roleId = Number(db.prepare(
    `INSERT INTO roles(name, code, description, scope, is_builtin) VALUES ('场景写入者', ?, '场景 E2E 权限测试', 'project', 0)`,
  ).run(`scenario_writer_${userId}`).lastInsertRowid);
  const permission = db.prepare(`SELECT id FROM permissions WHERE code = ?`).get(code) as { id: number };
  db.prepare(`INSERT INTO role_permissions(role_id, permission_id) VALUES (?, ?)`).run(roleId, permission.id);
  db.prepare(`INSERT INTO project_members(project_id, user_id, role_id) VALUES (?, ?, ?)`).run(projectId, userId, roleId);
}

const guestId = addUser('domain_guest');
const testerId = addUser('domain_tester');
// 需求域写入按 story.write 收口：内置角色里只有 project_manager/project_admin 持有；
// tester/test_lead 只有 story.read（与 annotation.write 的等价回填口径存在既有差异，见交付说明）。
const writerId = addUser('domain_writer');
const outsiderId = addUser('domain_outsider');
grant(guestId, projectA, 'project_guest');
grant(testerId, projectA, 'tester');
grant(writerId, projectA, 'project_manager');

const requirementA = Number(db.prepare(`INSERT INTO requirements(id, project_id, name, version) VALUES (101, ?, 'A需求', 'v1')`).run(projectA).lastInsertRowid);
const requirementB = Number(db.prepare(`INSERT INTO requirements(id, project_id, name, version) VALUES (201, ?, 'B需求', 'v1')`).run(projectB).lastInsertRowid);
const pointA = Number(db.prepare(`INSERT INTO requirement_points(id, requirement_id, title, priority, status, sort) VALUES (301, ?, 'A需求点', 'P1', 'open', 0)`).run(requirementA).lastInsertRowid);
const pointB = Number(db.prepare(`INSERT INTO requirement_points(id, requirement_id, title, priority, status, sort) VALUES (401, ?, 'B需求点', 'P1', 'open', 0)`).run(requirementB).lastInsertRowid);
const scenarioA = Number(db.prepare(`INSERT INTO requirement_scenarios(id, requirement_id, name, kind) VALUES (501, ?, 'A场景', 'main')`).run(requirementA).lastInsertRowid);
db.prepare(
  `INSERT INTO requirement_scenario_items(scenario_id, requirement_point_id, label, position) VALUES (?, ?, 'A需求点', 0)`,
).run(scenarioA, pointA);
const scenarioWriterId = addUser('domain_scenario_writer');
grantCustom(scenarioWriterId, projectA, 'story.write');
const annotationA = Number(db.prepare(
  `INSERT INTO requirement_annotations(id, requirement_id, section_id, quote, start_offset, end_offset) VALUES (601, ?, 's1', '选中文本', 0, 4)`,
).run(requirementA).lastInsertRowid);
const versionA = Number(db.prepare(`INSERT INTO versions(project_id, name) VALUES (?, 'A版本')`).run(projectA).lastInsertRowid);

const defectA = Number(db.prepare(
  `INSERT INTO defects(id, project_id, defect_no, title, description, status, severity, priority, reporter_user_id) VALUES (701, ?, 'BUG-DOM-1', 'A缺陷', '描述', 'new', 'high', 'P1', ?)`,
).run(projectA, testerId).lastInsertRowid);
const defectB = Number(db.prepare(
  `INSERT INTO defects(id, project_id, defect_no, title, description, status, severity, priority, reporter_user_id) VALUES (801, ?, 'BUG-DOM-2', 'B缺陷', '描述', 'new', 'high', 'P1', ?)`,
).run(projectB, testerId).lastInsertRowid);

const { startTestServer } = await import('./helpers/testServer.js');
const { baseUrl, close } = await startTestServer([requirementsRouter, defectsRouter]);
after(close);

function headers(userId: number): Record<string, string> {
  const token = signToken({ id: userId, username: 'u', display_name: 'u', role: 'member', session_version: 1 });
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}
async function call(userId: number, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, { method, headers: headers(userId), body: body === undefined ? undefined : JSON.stringify(body) });
}

/* ---------------- 需求：读 story.read / 写 story.write ---------------- */

test('需求点：访客可读、写 403；跨项目与不存在同形 404；持 story.write 的项目经理可写', async () => {
  assert.equal((await call(guestId, 'GET', `/api/requirements/${requirementA}/points`)).status, 200);
  assert.equal((await call(guestId, 'GET', '/api/requirements/points-all?project_id=' + projectA)).status, 200);
  assert.equal((await call(guestId, 'GET', `/api/requirements/points/${pointA}/cases`)).status, 200);
  assert.equal((await call(outsiderId, 'GET', `/api/requirements/${requirementA}/points`)).status, 404);
  assert.equal((await call(outsiderId, 'GET', `/api/requirements/points/${pointA}/cases`)).status, 404);

  const created = { title: '访客新点', priority: 'P2' };
  const denied = await call(guestId, 'POST', `/api/requirements/${requirementA}/points`, created);
  assert.equal(denied.status, 403);
  assert.equal(((await denied.json() as any) as { permission: string }).permission, 'story.write');
  assert.equal((await call(outsiderId, 'POST', `/api/requirements/${requirementA}/points`, created)).status, 404);

  const allowed = await call(writerId, 'POST', `/api/requirements/${requirementA}/points`, { ...created, title: '合法新点' });
  assert.equal(allowed.status, 200);
  const newPointId = Number((await allowed.json() as any).id);
  assert.ok(newPointId > 0);

  // 更新/状态/批量/删除：访客 403，跨项目 404，且被拒后库内不变
  assert.equal((await call(guestId, 'PUT', `/api/requirements/points/${pointA}`, { title: '越权改名' })).status, 403);
  assert.equal((await call(outsiderId, 'PUT', `/api/requirements/points/${pointA}`, { title: '越权改名' })).status, 404);
  assert.equal((await call(guestId, 'PATCH', `/api/requirements/points/${pointA}/status`, { status: 'confirmed' })).status, 403);
  assert.equal((await call(guestId, 'PATCH', '/api/requirements/points/batch-status', { status: 'confirmed', ids: [pointA] })).status, 403);
  assert.equal((await call(outsiderId, 'PATCH', '/api/requirements/points/batch-status', { status: 'confirmed', ids: [pointA] })).status, 404);
  assert.equal((await call(guestId, 'DELETE', `/api/requirements/points/${pointA}`)).status, 403);
  // 用户 3 对 B 项目需求点写入：与不存在同形 404
  assert.equal((await call(writerId, 'DELETE', `/api/requirements/points/${pointB}`)).status, 404);
  const untouched = db.prepare(`SELECT title, status FROM requirement_points WHERE id = ?`).get(pointA) as { title: string; status: string };
  assert.equal(untouched.title, 'A需求点');
  assert.equal(untouched.status, 'open');
  assert.equal((await call(writerId, 'DELETE', `/api/requirements/points/${newPointId}`)).status, 200);
});

test('需求场景：读 story.read / 写 story.write，跨项目 404', async () => {
  assert.equal((await call(guestId, 'GET', `/api/requirements/${requirementA}/scenarios`)).status, 200);
  assert.equal((await call(outsiderId, 'GET', `/api/requirements/${requirementA}/scenarios`)).status, 404);
  assert.equal((await call(guestId, 'POST', `/api/requirements/${requirementA}/scenarios`, { name: '访客场景' })).status, 403);
  assert.equal((await call(outsiderId, 'POST', `/api/requirements/${requirementA}/scenarios`, { name: '越权场景' })).status, 404);

  const created = await call(writerId, 'POST', `/api/requirements/${requirementA}/scenarios`, { name: '合法场景' });
  assert.equal(created.status, 200);
  const scenarioId = Number((await created.json() as any).id);
  assert.ok(scenarioId > 0);

  assert.equal((await call(guestId, 'PUT', `/api/requirements/scenarios/${scenarioA}`, { name: '越权改名' })).status, 403);
  assert.equal((await call(outsiderId, 'PUT', `/api/requirements/scenarios/${scenarioA}`, { name: '越权改名' })).status, 404);
  assert.equal((await call(guestId, 'DELETE', `/api/requirements/scenarios/${scenarioA}`)).status, 403);
  const scenario = db.prepare(`SELECT name FROM requirement_scenarios WHERE id = ?`).get(scenarioA) as { name: string };
  assert.equal(scenario.name, 'A场景');
  assert.equal((await call(writerId, 'DELETE', `/api/requirements/scenarios/${scenarioId}`)).status, 200);
});

test('场景 E2E 批量生成：显式场景 ID 也要求 story.write，拒绝不创建任务', async () => {
  const denied = await call(guestId, 'POST', `/api/requirements/${requirementA}/scenarios/e2e-batch`, {
    scenario_ids: [scenarioA],
    client_request_id: 'guest-e2e-request-1',
  });
  assert.equal(denied.status, 403);
  assert.equal(((await denied.json() as any) as { permission: string }).permission, 'story.write');

  const outsider = await call(outsiderId, 'POST', `/api/requirements/${requirementA}/scenarios/e2e-batch`, {
    scenario_ids: [scenarioA],
    client_request_id: 'outsider-e2e-req-1',
  });
  assert.equal(outsider.status, 404);
  assert.equal(((await outsider.json() as any) as { error: string }).error, 'requirement_not_found');

  const tasksBefore = db.prepare(
    `SELECT COUNT(*) AS n FROM requirement_extraction_tasks WHERE kind = 'scenario_e2e_generation'`,
  ).get() as { n: number };
  assert.equal(Number(tasksBefore.n), 0, '拒绝请求不得创建后台任务');

  const scenarioB = Number(db.prepare(
    `INSERT INTO requirement_scenarios(id, requirement_id, name, kind) VALUES (502, ?, '可写但无候选场景', 'main')`,
  ).run(requirementA).lastInsertRowid);
  const allowed = await call(scenarioWriterId, 'POST', `/api/requirements/${requirementA}/scenarios/e2e-batch`, {
    scenario_ids: [scenarioB],
    client_request_id: 'writer-e2e-request-1',
  });
  assert.equal(allowed.status, 400, 'story.write 成员应通过权限守卫并进入业务校验，而不是收到 permission_denied');
  assert.match(String(((await allowed.json() as any) as { error: string }).error), /没有可生成的场景/);
  const afterWriter = db.prepare(
    `SELECT COUNT(*) AS n FROM requirement_extraction_tasks WHERE kind = 'scenario_e2e_generation'`,
  ).get() as { n: number };
  assert.equal(Number(afterWriter.n), 0, '无候选场景时不得创建后台任务');
});

test('需求批注：读 story.read、写 annotation.write，讨论读取复用资源访问校验', async () => {
  assert.equal((await call(guestId, 'GET', `/api/requirements/${requirementA}/annotations`)).status, 200);
  assert.equal((await call(outsiderId, 'GET', `/api/requirements/${requirementA}/annotations`)).status, 404);
  assert.equal((await call(guestId, 'GET', `/api/requirements/annotations/${annotationA}/comments`)).status, 200);
  assert.equal((await call(outsiderId, 'GET', `/api/requirements/annotations/${annotationA}/comments`)).status, 404);

  const annotation = { section_id: 's1', quote: '新批注', start_offset: 5, end_offset: 8 };
  const denied = await call(guestId, 'POST', `/api/requirements/${requirementA}/annotations`, annotation);
  assert.equal(denied.status, 403);
  assert.equal(((await denied.json() as any) as { permission: string }).permission, 'annotation.write');
  assert.equal((await call(writerId, 'POST', `/api/requirements/${requirementA}/annotations`, annotation)).status, 200);
  assert.equal((await call(guestId, 'POST', `/api/requirements/annotations/${annotationA}/comments`, { content: '越权留言' })).status, 403);
  assert.equal((await call(outsiderId, 'POST', `/api/requirements/annotations/${annotationA}/comments`, { content: '越权留言' })).status, 404);
  assert.equal((await call(writerId, 'POST', `/api/requirements/annotations/${annotationA}/comments`, { content: '合法留言' })).status, 200);
});

/* ---------------- 缺陷：读 bug.read / 评论与关联写 bug.create ---------------- */

test('缺陷读：访客可读列表/统计/看板/重复候选，局外人按项目不可见', async () => {
  const projectMeta = await call(guestId, 'GET', `/api/defects/meta?project_id=${projectA}`);
  assert.equal(projectMeta.status, 200);
  const projectUsers = (await projectMeta.json() as any).users as Array<{ id: number }>;
  assert.ok(projectUsers.some((user) => user.id === guestId), '项目成员可作为缺陷负责人候选');
  assert.ok(projectUsers.some((user) => user.id === testerId), '项目测试人员可作为缺陷负责人候选');
  assert.ok(!projectUsers.some((user) => user.id === outsiderId), '其他项目外用户不得作为负责人候选');
  assert.equal((await call(guestId, 'GET', `/api/defects/meta`)).status, 400, '缺少项目时不得返回全局候选用户');
  assert.equal((await call(guestId, 'GET', `/api/defects?project_id=${projectA}`)).status, 200);
  assert.equal((await call(guestId, 'GET', `/api/defects/overview?project_id=${projectA}`)).status, 200);
  assert.equal((await call(guestId, 'GET', `/api/defects/board?project_id=${projectA}`)).status, 200);
  assert.equal((await call(guestId, 'GET', `/api/defects/analytics?project_id=${projectA}`)).status, 200);
  assert.equal((await call(guestId, 'GET', `/api/defects/duplicates?project_id=${projectA}&keyword=缺陷`)).status, 200);
  // 局外人访问项目 A（authRequired 全局 project_id 守卫同形 404）
  for (const path of ['', '/overview', '/board', '/analytics', '/duplicates?keyword=缺陷']) {
    const response = await call(outsiderId, 'GET', `/api/defects${path}${path.includes('?') ? '&' : '?'}project_id=${projectA}`);
    assert.equal(response.status, 404, `GET /api/defects${path} 局外人应 404`);
  }
});

test('缺陷评论/关联：访客只读 403；跨项目 404；测试工程师可写', async () => {
  assert.equal((await call(guestId, 'GET', `/api/defects/${defectA}/comments`)).status, 200);
  assert.equal((await call(outsiderId, 'GET', `/api/defects/${defectA}/comments`)).status, 404);

  const denied = await call(guestId, 'POST', `/api/defects/${defectA}/comments`, { content: '访客留言' });
  assert.equal(denied.status, 403);
  assert.equal(((await denied.json() as any) as { permission: string }).permission, 'bug.create');
  assert.equal((await call(outsiderId, 'POST', `/api/defects/${defectA}/comments`, { content: '越权留言' })).status, 404);
  assert.equal((await call(testerId, 'POST', `/api/defects/${defectA}/comments`, { content: '合法留言' })).status, 200);
  const comments = db.prepare(`SELECT COUNT(*) AS n FROM defect_comments WHERE defect_id = ?`).get(defectA) as { n: number };
  assert.equal(Number(comments.n), 1, '被拒的评论不得落库');

  const link = { kind: 'version', target_id: versionA };
  assert.equal((await call(guestId, 'POST', `/api/defects/${defectA}/links`, link)).status, 403);
  assert.equal((await call(outsiderId, 'POST', `/api/defects/${defectA}/links`, link)).status, 404);
  assert.equal((await call(testerId, 'POST', `/api/defects/${defectA}/links`, link)).status, 200);
  const linked = db.prepare(`SELECT COUNT(*) AS n FROM defect_versions WHERE defect_id = ? AND version_id = ?`).get(defectA, versionA) as { n: number };
  assert.equal(Number(linked.n), 1);

  assert.equal((await call(guestId, 'DELETE', `/api/defects/${defectA}/links/version/${versionA}`)).status, 403);
  assert.equal((await call(outsiderId, 'DELETE', `/api/defects/${defectB}/links/version/${versionA}`)).status, 404);
  assert.equal((await call(testerId, 'DELETE', `/api/defects/${defectA}/links/version/${versionA}`)).status, 200);
});
