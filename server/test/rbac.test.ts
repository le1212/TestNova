import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import test from 'node:test';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { rbac } from '../src/db/migrations/014-rbac.js';
import { canAccessProject, isProjectMember, requireProjectMember, seedRbac, seedRbacAsync } from '../src/rbac.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  rbac.up(db);
  seedRbac(db);
  return db;
}

test('RBAC migration creates研发角色与核心对象', () => {
  const db = createDatabase();
  const roles = db.prepare('SELECT code FROM roles ORDER BY code').all() as Array<{ code: string }>;
  // org_admin：组织协作层内置角色（迁移 118 组织层配套）
  assert.deepEqual(roles.map((r) => r.code), ['dev_lead', 'developer', 'org_admin', 'product_manager', 'project_admin', 'project_guest', 'project_manager', 'release_manager', 'system_admin', 'test_lead', 'tester']);
  for (const table of ['permissions', 'role_permissions', 'user_role_assignments', 'products', 'product_members', 'project_members', 'iterations', 'dev_tasks', 'releases']) {
    assert.equal(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table) !== undefined, true, table);
  }
});

test('project role permissions are isolated by project', () => {
  const db = createDatabase();
  db.prepare("INSERT INTO users(id, username, password_hash, role) VALUES (1, 'dev', ?, 'member')").run(bcrypt.hashSync('x', 4));
  db.prepare("INSERT INTO projects(id, name) VALUES (1, 'A'), (2, 'B')").run();
  const role = db.prepare("SELECT id FROM roles WHERE code='developer'").get() as { id: number };
  db.prepare('INSERT INTO project_members(project_id,user_id,role_id) VALUES (1,1,?)').run(role.id);
  const allowed = db.prepare("SELECT p.code FROM permissions p JOIN role_permissions rp ON rp.permission_id=p.id JOIN project_members pm ON pm.role_id=rp.role_id WHERE pm.user_id=1 AND pm.project_id=1 AND p.code='bug.resolve'").get();
  const denied = db.prepare("SELECT p.code FROM permissions p JOIN role_permissions rp ON rp.permission_id=p.id JOIN project_members pm ON pm.role_id=rp.role_id WHERE pm.user_id=1 AND pm.project_id=2 AND p.code='bug.resolve'").get();
  assert.ok(allowed);
  assert.equal(denied, undefined);
});

test('last system administrator guard has a measurable invariant', () => {
  const db = createDatabase();
  db.prepare("INSERT INTO users(id, username, password_hash, role) VALUES (1, 'admin', ?, 'admin')").run(bcrypt.hashSync('x', 4));
  const role = db.prepare("SELECT id FROM roles WHERE code='system_admin'").get() as { id: number };
  db.prepare("INSERT INTO user_role_assignments(user_id, role_id, scope_type) VALUES (1, ?, 'system')").run(role.id);
  const active = Number((db.prepare("SELECT COUNT(*) AS n FROM user_role_assignments ura JOIN users u ON u.id=ura.user_id JOIN roles r ON r.id=ura.role_id WHERE r.code='system_admin' AND r.enabled=1 AND u.status='active'").get() as any).n);
  assert.equal(active, 1);
});

test('seedRbac 不再全量发放项目成员：成员关系只来自显式授权', () => {
  const db = createDatabase();
  db.prepare("INSERT INTO users(id, username, password_hash, role) VALUES (1, 'a', ?, 'member')").run(bcrypt.hashSync('x', 4));
  db.prepare("INSERT INTO users(id, username, password_hash, role) VALUES (2, 'b', ?, 'admin')").run(bcrypt.hashSync('x', 4));
  seedRbac(db); // 幂等：为后插入的 admin 补系统管理员角色授权
  db.prepare("INSERT INTO projects(id, name) VALUES (1, 'A')").run();
  const rows = db.prepare('SELECT COUNT(*) AS n FROM project_members').get() as { n: number };
  assert.equal(rows.n, 0);
  assert.equal(canAccessProject(2, 1, db), true);  // 系统管理员直通
  assert.equal(canAccessProject(1, 1, db), false); // 普通用户未被授权前不可见
});

test('seedRbacAsync：补齐权限/角色/旧码回填，重复执行不膨胀系统管理员授权', async () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  rbac.up(db);
  seedRbac(db);
  const seededPerformanceId = (db.prepare(`SELECT id FROM permissions WHERE code = 'performance.write'`).get() as { id: number }).id;
  db.prepare(`DELETE FROM role_permissions WHERE permission_id = ?`).run(seededPerformanceId);
  db.prepare(`DELETE FROM permissions WHERE id = ?`).run(seededPerformanceId);
  db.exec(`
    CREATE TABLE organizations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      code TEXT UNIQUE,
      description TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE org_members (
      org_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      role_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(org_id, user_id, role_id)
    );
  `);
  db.prepare(`INSERT INTO organizations(name, code, description) VALUES ('默认组织', 'XCSB-ORG', '')`).run();
  const asyncDb = createAsyncDatabase(db);
  db.prepare(`INSERT INTO users(id, username, password_hash, role) VALUES (1, 'legacy_admin', 'x', 'admin')`).run();
  const systemAdminRoleBeforeSeed = (db.prepare(`SELECT id FROM roles WHERE code = 'system_admin'`).get() as { id: number }).id;
  db.prepare(`INSERT INTO user_role_assignments(user_id, role_id, scope_type, scope_id) VALUES (1, ?, 'system', NULL), (1, ?, 'system', NULL)`)
    .run(systemAdminRoleBeforeSeed, systemAdminRoleBeforeSeed);
  db.prepare(`INSERT INTO users(id, username, password_hash, role) VALUES (2, 'custom_tester', 'x', 'member')`).run();
  db.prepare(`INSERT INTO roles(name, code, scope, is_builtin) VALUES ('自定义测试员', 'custom_tester', 'project', 0)`).run();
  const customRole = db.prepare(`SELECT id FROM roles WHERE code = 'custom_tester'`).get() as { id: number };
  const executionWrite = db.prepare(`SELECT id FROM permissions WHERE code = 'execution.write'`).get() as { id: number };
  db.prepare(`INSERT INTO role_permissions(role_id, permission_id) VALUES (?, ?)`).run(customRole.id, executionWrite.id);

  await seedRbacAsync(asyncDb);
  await seedRbacAsync(asyncDb);

  const performanceWrite = db.prepare(`SELECT id FROM permissions WHERE code = 'performance.write'`).get() as { id: number };
  const backfilled = db.prepare(`SELECT 1 FROM role_permissions WHERE role_id = ? AND permission_id = ?`).get(customRole.id, performanceWrite.id);
  assert.ok(backfilled, '持有 execution.write 的存量自定义角色应获得等价 performance.write');
  const adminRole = db.prepare(`SELECT id FROM roles WHERE code = 'system_admin'`).get() as { id: number };
  const assignments = db.prepare(`SELECT COUNT(*) AS n FROM user_role_assignments WHERE user_id = 1 AND role_id = ? AND scope_type = 'system'`).get(adminRole.id) as { n: number };
  assert.equal(Number(assignments.n), 1, '重复启动 RBAC seed 不能重复创建 system_admin 授权');
  const orgAdminRole = db.prepare(`SELECT id FROM roles WHERE code = 'org_admin'`).get() as { id: number };
  const defaultOrg = db.prepare(`SELECT id FROM organizations WHERE code = 'XCSB-ORG'`).get() as { id: number };
  const orgMemberships = db.prepare(`SELECT COUNT(*) AS n FROM org_members WHERE org_id = ? AND user_id = 1 AND role_id = ?`).get(defaultOrg.id, orgAdminRole.id) as { n: number };
  assert.equal(Number(orgMemberships.n), 1);
});

test('isProjectMember 与 requireProjectMember 守卫：成员放行、非成员 404、禁用用户失效', async () => {
  const db = createDatabase();
  db.prepare("INSERT INTO users(id, username, password_hash, role, status) VALUES (1, 'a', ?, 'member', 'active')").run(bcrypt.hashSync('x', 4));
  db.prepare("INSERT INTO users(id, username, password_hash, role, status) VALUES (2, 'b', ?, 'member', 'disabled')").run(bcrypt.hashSync('x', 4));
  db.prepare("INSERT INTO projects(id, name) VALUES (1, 'A')").run();
  const role = db.prepare("SELECT id FROM roles WHERE code='tester'").get() as { id: number };
  db.prepare('INSERT INTO project_members(project_id,user_id,role_id) VALUES (1,1,?)').run(role.id);
  db.prepare('INSERT INTO project_members(project_id,user_id,role_id) VALUES (1,2,?)').run(role.id);
  assert.equal(isProjectMember(1, 1, db), true);
  assert.equal(isProjectMember(2, 1, db), false); // 禁用账号不通过

  const middleware = requireProjectMember((ctx: any) => Number(ctx.params.projectId), createAsyncDatabase(db));
  const invoke = async (userId: number) => {
    const ctx: any = { params: { projectId: 1 }, state: { user: { id: userId, role: 'member' } }, status: 404, body: undefined };
    let passed = false;
    await middleware(ctx, async () => { passed = true; });
    return { passed, status: ctx.status, body: ctx.body };
  };
  const member = await invoke(1);
  assert.equal(member.passed, true);
  const disabled = await invoke(2);
  assert.equal(disabled.passed, false);
  assert.equal(disabled.status, 404);
  assert.equal(disabled.body?.error, 'project_not_found');
});
