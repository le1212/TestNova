/**
 * 分层架构回归：projects 域经 routes → services → repositories 走完整 HTTP 链路。
 * 覆盖项目列表、创建、概览、成员列表与模块读写（含静态子路径 /modules/merge）。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）+ startTestServer + admin token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-projects-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { projectsRouter } = await import('../src/routes/projects.js');
const { signToken } = await import('../src/auth.js');
const { startTestServer } = await import('./helpers/testServer.js');

const admin = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = 'admin'`).get() as any;
assert.ok(admin, '种子数据必须包含 admin');
const adminToken = signToken({
  id: admin.id,
  username: admin.username,
  display_name: admin.display_name,
  role: admin.role,
  session_version: admin.session_version || 1,
});

const { baseUrl, close } = await startTestServer([projectsRouter]);
after(close);

function tokenFor(user: { id: number; username: string; display_name: string; role: string; session_version?: number }): string {
  return signToken({ ...user, session_version: user.session_version || 1 });
}

function request(path: string, init: RequestInit = {}, token = adminToken): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

test('项目列表与创建走分层链路', async () => {
  const created = await request('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: '分层架构项目', code: 'LAYERED-PROJECT', description: '分层回归' }),
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json() as any;
  assert.ok(Number(createdBody.id) > 0);

  const listed = await request('/api/projects');
  assert.equal(listed.status, 200);
  const rows = await listed.json() as any[];
  const project = rows.find((row) => row.id === Number(createdBody.id));
  assert.ok(project, '新建项目必须出现在列表');
  assert.equal(project.name, '分层架构项目');
  assert.equal(Number(project.case_count), 0);
  assert.equal(Number(project.version_count), 0);
  assert.equal(Number(project.module_count), 0);
  assert.ok('my_permissions' in project, '项目列表必须下发 my_permissions，供前端 can() 判定');

  const emptyName = await request('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: '   ' }),
  });
  assert.equal(emptyName.status, 400);
  assert.equal((await emptyName.json() as any).error, '项目名称不能为空');
});

test('项目删除保留系统管理员专属门禁，项目经理虽有 project.write 也不能删', async () => {
  const created = await request('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: '删除权限项目', code: `DELETE-GUARD-${Date.now()}` }),
  });
  const projectId = Number((await created.json() as any).id);

  const managerId = Number(db.prepare(
    `INSERT INTO users(username, password_hash, display_name, role, status) VALUES (?, 'x', '项目经理', 'member', 'active')`,
  ).run(`project_delete_manager_${Date.now()}`).lastInsertRowid);
  const roleId = Number(db.prepare(
    `INSERT INTO roles(name, code, description, scope, is_builtin) VALUES ('项目写入者', ?, '', 'project', 0)`,
  ).run(`project_delete_writer_${managerId}`).lastInsertRowid);
  const permissionId = (db.prepare(`SELECT id FROM permissions WHERE code = 'project.write'`).get() as { id: number }).id;
  db.prepare(`INSERT INTO role_permissions(role_id, permission_id) VALUES (?, ?)`).run(roleId, permissionId);
  db.prepare(`INSERT INTO project_members(project_id, user_id, role_id) VALUES (?, ?, ?)`).run(projectId, managerId, roleId);
  const managerToken = tokenFor({ id: managerId, username: 'project_delete_manager', display_name: '项目经理', role: 'member' });

  const denied = await request(`/api/projects/${projectId}`, { method: 'DELETE' }, managerToken);
  assert.equal(denied.status, 403);
  const deniedBody = await denied.json() as any;
  assert.equal(deniedBody.error, '无权限执行此操作');
  assert.ok(db.prepare(`SELECT 1 FROM projects WHERE id = ?`).get(projectId), '拒绝项目经理删除后项目仍须存在');

  const deleted = await request(`/api/projects/${projectId}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal(db.prepare(`SELECT 1 FROM projects WHERE id = ?`).get(projectId), undefined);

  const assignedAdminId = Number(db.prepare(
    `INSERT INTO users(username, password_hash, display_name, role, status) VALUES (?, 'x', '系统管理员', 'member', 'active')`,
  ).run(`assigned_system_admin_${Date.now()}`).lastInsertRowid);
  const systemAdminRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'system_admin'`).get() as { id: number }).id;
  db.prepare(`INSERT INTO user_role_assignments(user_id, role_id, scope_type) VALUES (?, ?, 'system')`).run(assignedAdminId, systemAdminRoleId);
  const secondCreated = await request('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: '系统管理员删除项目', code: `DELETE-SYS-${Date.now()}` }),
  });
  const secondProjectId = Number((await secondCreated.json() as any).id);
  const assignedAdminToken = tokenFor({ id: assignedAdminId, username: 'assigned_system_admin', display_name: '系统管理员', role: 'admin' });
  const adminDeleted = await request(`/api/projects/${secondProjectId}`, { method: 'DELETE' }, assignedAdminToken);
  assert.equal(adminDeleted.status, 200);
  assert.equal(db.prepare(`SELECT 1 FROM projects WHERE id = ?`).get(secondProjectId), undefined);
});

test('项目概览、成员列表与模块树走分层链路', async () => {
  const created = await request('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: '概览项目', code: 'LAYERED-OVERVIEW' }),
  });
  const projectId = Number((await created.json() as any).id);

  const overview = await request(`/api/projects/${projectId}/overview`);
  assert.equal(overview.status, 200);
  const overviewBody = await overview.json() as any;
  assert.equal(overviewBody.project.id, projectId);
  assert.equal(overviewBody.project.name, '概览项目');
  assert.equal(overviewBody.case_count, 0);
  assert.equal(overviewBody.version_count, 0);
  assert.equal(overviewBody.project_scope.module_count, 0);
  assert.equal(overviewBody.execution.total, 0);
  assert.equal(overviewBody.round_scope, null);
  assert.ok(Array.isArray(overviewBody.work_items));
  assert.ok(Array.isArray(overviewBody.defect_trend));
  assert.equal(overviewBody.defect_quality.by_severity.length, 0);

  const members = await request(`/api/projects/${projectId}/members`);
  assert.equal(members.status, 200);
  const memberRows = await members.json() as any[];
  const creator = memberRows.find((row) => row.user_id === admin.id);
  assert.ok(creator, '创建者必须在成员列表中');
  assert.ok(creator.roles.some((role: any) => role.code === 'project_admin'));

  const moduleCreated = await request(`/api/projects/${projectId}/modules`, {
    method: 'POST',
    body: JSON.stringify({ name: '登录模块', code: 'AUTH' }),
  });
  assert.equal(moduleCreated.status, 200);
  const moduleId = Number((await moduleCreated.json() as any).id);

  const modules = await request(`/api/projects/${projectId}/modules`);
  assert.equal(modules.status, 200);
  const moduleRows = await modules.json() as any[];
  assert.equal(moduleRows.length, 1);
  assert.equal(moduleRows[0].id, moduleId);
  assert.equal(moduleRows[0].name, '登录模块');

  const targetCreated = await request(`/api/projects/${projectId}/modules`, {
    method: 'POST',
    body: JSON.stringify({ name: '目标模块' }),
  });
  const targetId = Number((await targetCreated.json() as any).id);

  // 静态子路径必须优先于参数路由，不能被 /:id/... 吞掉。
  const merged = await request('/api/projects/modules/merge', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, source_id: moduleId, target_id: targetId }),
  });
  assert.equal(merged.status, 200);
  const mergedBody = await merged.json() as any;
  assert.equal(mergedBody.moved_cases, 0);
  assert.deepEqual(mergedBody.removed_modules, [moduleId]);

  const afterMerge = await request(`/api/projects/${projectId}/modules`);
  const remaining = await afterMerge.json() as any[];
  assert.deepEqual(remaining.map((row) => row.id), [targetId]);
});
