/**
 * 审计整改回归：项目/报告/统计/导入域的项目级权限隔离。
 * - projects：访客（project_guest）对项目写端点（更新/删除/归档/端/域/模块）一律 403，
 *   持有 project.write 的成员放行；跨项目资源（模块按 id 寻址）与不存在同形 404。
 * - reports/stats：读 report.read、写 report.write、导出 report.export，跨项目/不存在同形 404。
 * - import：用例导出 case.export、状态预览 case.read、状态导入 execution.write、下载签名校验。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-audit-permission-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { seedRbac } = await import('../src/rbac.js');
const { signToken } = await import('../src/auth.js');
const { projectsRouter } = await import('../src/routes/projects.js');
const { reportsRouter } = await import('../src/routes/reports.js');
const { statsRouter } = await import('../src/routes/stats.js');
const { importRouter } = await import('../src/routes/import.js');

seedRbac(db);

// 两个隔离项目：A 为被测项目，B 为跨项目越权对照组
const projectA = Number(db.prepare(`INSERT INTO projects(id, name, code) VALUES (11, '权限项目A', 'PERM-A')`).run().lastInsertRowid);
const projectB = Number(db.prepare(`INSERT INTO projects(id, name, code) VALUES (22, '权限项目B', 'PERM-B')`).run().lastInsertRowid);
const versionA = Number(db.prepare(`INSERT INTO versions(id, project_id, name) VALUES (31, ?, 'V1')`).run(projectA).lastInsertRowid);
const versionB = Number(db.prepare(`INSERT INTO versions(id, project_id, name) VALUES (32, ?, 'B-V1')`).run(projectB).lastInsertRowid);

function addUser(username: string): number {
  return Number(db.prepare(`INSERT INTO users(username, display_name, password_hash, role, status) VALUES (?, ?, 'x', 'member', 'active')`).run(username, username).lastInsertRowid);
}
function grant(userId: number, projectId: number, roleCode: string): void {
  const role = db.prepare(`SELECT id FROM roles WHERE code = ?`).get(roleCode) as { id: number };
  db.prepare(`INSERT INTO project_members(project_id, user_id, role_id) VALUES (?, ?, ?)`).run(projectId, userId, role.id);
}

// 访客：只读角色（project_guest 无 project.write）；noReport：自定义角色仅 case.read（无任何 report.* 权限）
const guestId = addUser('guest_perm');
const noReportId = addUser('noreport_perm');
const outsiderId = addUser('outsider_perm');
grant(guestId, projectA, 'project_guest');
grantCustom(noReportId, projectA, ['case.read']);
// 局外人不属于任何项目

/** 自定义项目角色：只授予指定权限码，用于构造「缺某权限码」的反例（内置角色权限覆盖面太广）。 */
function grantCustom(userId: number, projectId: number, codes: string[]): void {
  const roleId = Number(db.prepare(`INSERT INTO roles(name, code, description, scope, is_builtin) VALUES ('自定义只读', ?, '测试自定义角色', 'project', 0)`).run(`custom_ro_${userId}`).lastInsertRowid);
  for (const code of codes) {
    const permission = db.prepare(`SELECT id FROM permissions WHERE code = ?`).get(code) as { id: number };
    db.prepare(`INSERT INTO role_permissions(role_id, permission_id) VALUES (?, ?)`).run(roleId, permission.id);
  }
  db.prepare(`INSERT INTO project_members(project_id, user_id, role_id) VALUES (?, ?, ?)`).run(projectId, userId, roleId);
}

const { startTestServer } = await import('./helpers/testServer.js');
const { baseUrl, close } = await startTestServer([projectsRouter, reportsRouter, statsRouter, importRouter]);
after(close);

function token(userId: number): string {
  return signToken({ id: userId, username: 'u', display_name: 'u', role: 'member', session_version: 1 });
}
function headers(userId: number): Record<string, string> {
  return { authorization: `Bearer ${token(userId)}`, 'content-type': 'application/json' };
}
async function call(userId: number, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, { method, headers: headers(userId), body: body === undefined ? undefined : JSON.stringify(body) });
}

/* ---------------- projects：访客写拒绝、成员放行、跨项目同形 ---------------- */

test('projects：访客对项目写端点全部 403（update/delete/status/端/域/模块）', async () => {
  const writeAttempts: Array<[string, string, unknown]> = [
    [`/api/projects/${projectA}`, 'PUT', { name: '访客改名' }],
    [`/api/projects/${projectA}/status`, 'PATCH', { status: 'archived' }],
    [`/api/projects/${projectA}/endpoints`, 'POST', { name: '访客端' }],
    [`/api/projects/${projectA}/domains`, 'POST', { name: '访客域' }],
    [`/api/projects/${projectA}/modules`, 'POST', { name: '访客模块' }],
    [`/api/projects/${projectA}/modules/ensure-path`, 'POST', { names: ['访客路径'] }],
  ];
  for (const [path, method, body] of writeAttempts) {
    const response = await call(guestId, method, path, body);
    assert.equal(response.status, 403, `${method} ${path} 访客应被拒`);
    const payload = await response.json() as any;
    assert.equal(payload.error, 'permission_denied');
    assert.equal(payload.permission, 'project.write');
  }
  const guestDelete = await call(guestId, 'DELETE', `/api/projects/${projectA}`);
  assert.equal(guestDelete.status, 403);
  assert.equal(((await guestDelete.json() as any).error), '无权限执行此操作');
  // 跨项目按 id 寻址的模块写入与不存在同形 404（访客/局外人都不泄露模块存在性）
  const foreignModule = Number(db.prepare(`INSERT INTO modules(id, project_id, name) VALUES (900, ?, 'B项目模块')`).run(projectB).lastInsertRowid);
  for (const userId of [guestId, outsiderId]) {
    const rename = await call(userId, 'PUT', `/api/projects/modules/${foreignModule}`, { name: '越权重命名' });
    assert.equal(rename.status, 404);
    const remove = await call(userId, 'DELETE', `/api/projects/modules/${foreignModule}`);
    assert.equal(remove.status, 404);
  }
  const untouched = db.prepare(`SELECT name FROM modules WHERE id = ?`).get(foreignModule) as { name: string };
  assert.equal(untouched.name, 'B项目模块');
});

test('projects：持 project.write 的成员可以写（端/域/模块/归档）', async () => {
  // tester 角色没有 project.write；改用直接授予 project_admin 的成员验证放行路径
  const editorId = addUser('editor_perm');
  grant(editorId, projectA, 'project_admin');
  const created = await call(editorId, 'POST', `/api/projects/${projectA}/modules`, { name: '编辑者模块' });
  assert.equal(created.status, 200);
  const moduleId = Number((await created.json() as any).id);
  const renamed = await call(editorId, 'PUT', `/api/projects/modules/${moduleId}`, { name: '编辑者模块2' });
  assert.equal(renamed.status, 200);
  const endpoint = await call(editorId, 'POST', `/api/projects/${projectA}/endpoints`, { name: '编辑者端' });
  assert.equal(endpoint.status, 201);
  const archived = await call(editorId, 'PATCH', `/api/projects/${projectA}/status`, { status: 'archived' });
  assert.equal(archived.status, 200);
  const restored = await call(editorId, 'PATCH', `/api/projects/${projectA}/status`, { status: 'active' });
  assert.equal(restored.status, 200);
});

/* ---------------- reports：读/写/删项目权限与同形 404 ---------------- */

const reportA = Number(db.prepare(`INSERT INTO reports(id, project_id, name, content, created_by, updated_at) VALUES (41, ?, 'A项目报告', '内容A', 'tester_perm', '2026-01-01 00:00:00')`).run(projectA).lastInsertRowid);
const reportB = Number(db.prepare(`INSERT INTO reports(id, project_id, name, content, created_by, updated_at) VALUES (42, ?, 'B项目报告', '内容B', 'x', '2026-01-01 00:00:00')`).run(projectB).lastInsertRowid);

test('reports：无 report.read 的成员读列表 403/详情同形 404；跨项目与不存在不泄露', async () => {
  // noReport 成员无 report.read：列表被 403（携带 project_id 的读也要权限码）
  const listDenied = await call(noReportId, 'GET', `/api/reports?project_id=${projectA}`);
  assert.equal(listDenied.status, 403);
  // 按 id 寻址的详情：无权与不存在同形 404（不泄露其他项目报告存在性）
  const detailDenied = await call(noReportId, 'GET', `/api/reports/${reportA}`);
  assert.equal(detailDenied.status, 404);

  // 局外人对 A/B 两项目的报告同形 404（不存在与无权不区分）
  for (const id of [reportA, reportB, 999999]) {
    const response = await call(outsiderId, 'GET', `/api/reports/${id}`);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: '报告不存在' });
  }
});

test('reports：访客（report.read）可读；写与删需要 report.write，按 id 寻址写同形 404', async () => {
  const list = await call(guestId, 'GET', `/api/reports?project_id=${projectA}`);
  assert.equal(list.status, 200);
  assert.ok(((await list.json() as any) as unknown[]).length >= 1);
  const detail = await call(guestId, 'GET', `/api/reports/${reportA}`);
  assert.equal(detail.status, 200);

  // 访客无 report.write：创建/更新/删除在已验证可见的项目内返回 403；局外人仍按 ID 同形 404。
  assert.equal((await call(guestId, 'POST', '/api/reports', { project_id: projectA, name: '访客报告', content: 'x' })).status, 403);
  assert.equal((await call(guestId, 'PUT', `/api/reports/${reportA}`, { name: 'x', content: 'y' })).status, 403);
  assert.equal((await call(guestId, 'DELETE', `/api/reports/${reportA}`)).status, 403);

  // 局外人按 id 越权写/删与不存在同形 404，B 项目报告同样被拦
  for (const id of [reportA, 999999]) {
    assert.equal((await call(outsiderId, 'PUT', `/api/reports/${id}`, { name: 'x', content: 'y' })).status, 404);
    assert.equal((await call(outsiderId, 'DELETE', `/api/reports/${id}`)).status, 404);
  }
  const stillIntact = db.prepare(`SELECT name FROM reports WHERE id = ?`).get(reportA) as { name: string };
  assert.equal(stillIntact.name, 'A项目报告');
});

/* ---------------- stats：版本定位 + report.read/export ---------------- */

test('stats：版本统计读需 report.read，跨项目/不存在版本同形 404', async () => {
  // noReport 成员无 report.read：版本统计按「版本不存在」同形 404（不泄露存在性）
  const denied = await call(noReportId, 'GET', `/api/stats/version/${versionA}`);
  assert.equal(denied.status, 404);
  const guest = await call(guestId, 'GET', `/api/stats/version/${versionA}`);
  assert.equal(guest.status, 200);
  // 局外人：不存在版本与无权版本同形 404
  assert.equal((await call(outsiderId, 'GET', `/api/stats/version/999999`)).status, 404);
  assert.equal((await call(outsiderId, 'GET', `/api/stats/version/${versionA}`)).status, 404);

  // 报告导出（写 EXPORT_DIR）需 report.export：访客内置含 report.export → 放行；noReport 缺失 → 同形 404
  const exportAllowed = await call(guestId, 'GET', `/api/stats/version/${versionA}/report?format=md`);
  assert.equal(exportAllowed.status, 200);
  const exportDenied = await call(noReportId, 'GET', `/api/stats/version/${versionA}/report?format=md`);
  assert.equal(exportDenied.status, 404);
  // 方法收窄：PUT / DELETE 不再被 router.all 放行
  assert.equal((await call(guestId, 'PUT', `/api/stats/version/${versionA}/plan-report`)).status, 404);
  assert.equal((await call(guestId, 'DELETE', `/api/stats/version/${versionA}/report`)).status, 404);
});

/* ---------------- import：导出/预览/状态导入权限与下载签名 ---------------- */

test('import：用例导出需 case.export，状态预览需 case.read，状态导入需 execution.write', async () => {
  const exportDenied = await call(guestId, 'POST', '/api/import/export', { project_id: projectA, format: 'xlsx' });
  assert.equal(exportDenied.status, 403);
  const previewDenied = await call(outsiderId, 'GET', `/api/import/projects/${projectA}/import-status-preview`);
  assert.equal(previewDenied.status, 403);
  const statusDenied = await call(guestId, 'POST', '/api/import/import-status', { project_id: projectA, version_id: versionA });
  assert.equal(statusDenied.status, 403);
  assert.equal(((await statusDenied.json() as any) as { permission: string }).permission, 'execution.write');

  // 局外人导出：authRequired 的全局 project_id 守卫先拦（非成员同形 404，不泄露存在性）
  const outsiderExport = await call(outsiderId, 'POST', '/api/import/export', { project_id: projectB, format: 'xlsx' });
  assert.equal(outsiderExport.status, 404);

  // noReport（case.read 有、case.export 无）可预览但不可导出
  assert.equal((await call(noReportId, 'GET', `/api/import/projects/${projectA}/import-status-preview`)).status, 200);
  assert.equal((await call(noReportId, 'POST', '/api/import/export', { project_id: projectA, format: 'xlsx' })).status, 403);
});

test('import：下载带项目签名文件名需 report.export，无权与不存在同形 404；模板无签名放行', async () => {
  // 模板（无签名公共产物）登录即可下载
  const template = await call(guestId, 'GET', '/api/import/templates/xlsx');
  assert.equal(template.status, 200);
  // 签名指向项目 A：局外人（无 report.export）同形 404，文件不落内容
  const signed = await call(outsiderId, 'GET', `/api/import/download/report_p${projectA}_demo_123.md`);
  assert.equal(signed.status, 404);
  const guestSigned = await call(guestId, 'GET', `/api/import/download/report_p${projectA}_demo_123.md`);
  assert.equal(guestSigned.status, 404);
  // 访客有 report.export（内置角色包含）→ 过权限后按「文件不存在」404
  assert.deepEqual(await (await call(guestId, 'GET', `/api/import/download/report_p${projectB}_demo_123.md`)).json(), { error: '文件不存在或已过期' });
});

test('import：版本必须属于该项目（导出/预览/状态导入均拒绝跨项目版本）', async () => {
  const editorId = addUser('import_editor');
  grant(editorId, projectA, 'project_admin');

  // 导出：项目 A + 项目 B 的版本 → 404 版本不存在（不能借 version_id 导出他项目用例）
  const exported = await call(editorId, 'POST', '/api/import/export', {
    project_id: projectA, version_id: versionB, format: 'xlsx',
  });
  assert.equal(exported.status, 404);
  assert.equal(((await exported.json() as any) as { error: string }).error, 'version_not_found');

  // 状态预览：version_id 仅回显也必须校验归属
  const preview = await call(editorId, 'GET', `/api/import/projects/${projectA}/import-status-preview?version_id=${versionB}`);
  assert.equal(preview.status, 404);
  assert.equal(((await preview.json() as any) as { error: string }).error, 'version_not_found');

  // 状态导入：version 归属校验在服务层，跨项目版本同形 404
  const imported = await call(editorId, 'POST', '/api/import/import-status', {
    project_id: projectA, version_id: versionB, round_name: '越权导入',
  });
  assert.equal(imported.status, 404);
  assert.equal(((await imported.json() as any) as { error: string }).error, '版本不存在');

  // 本版本可正常导出（正例：权限与归属都满足）
  const own = await call(editorId, 'POST', '/api/import/export', {
    project_id: projectA, version_id: versionA, format: 'csv',
  });
  assert.equal(own.status, 200);
});
