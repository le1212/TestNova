/** 异步权限请求缓存：请求内去重、跨请求即时生效、并发上下文隔离。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { seedRbac } from '../src/rbac.js';
import { canAccessProjectAsync, hasPermissionAsync, isSystemAdminAsync } from '../src/rbac.js';
import { runInPermissionScopeAsync } from '../src/services/permissionRequestCache.js';

function fixture() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES (1, 'admin', 'x', '管理员', 'admin', 'active'), (2, 'member', 'x', '成员', 'member', 'active')`).run();
  seedRbac(db);
  db.prepare(`INSERT INTO projects (id, name, code) VALUES (1, 'P', 'P')`).run();
  const role = db.prepare(`SELECT id FROM roles WHERE code = 'project_guest'`).get() as { id: number };
  db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(role.id);
  return db;
}

test('异步权限：同一请求重复判定只查一次，下一请求重新生效', async () => {
  const db = fixture();
  let queries = 0;
  const base = createAsyncDatabase(db);
  const counted = {
    get: (...args: Parameters<typeof base.get>) => { queries += 1; return base.get(...args); },
    all: (...args: Parameters<typeof base.all>) => { queries += 1; return base.all(...args); },
    run: (...args: Parameters<typeof base.run>) => base.run(...args),
    tx: (...args: Parameters<typeof base.tx>) => base.tx(...args),
  };
  await runInPermissionScopeAsync(async () => {
    assert.equal(await isSystemAdminAsync(1, counted), true);
    assert.equal(await isSystemAdminAsync(1, counted), true);
    assert.equal(await canAccessProjectAsync(2, 1, counted), true);
    assert.equal(await canAccessProjectAsync(2, 1, counted), true);
    assert.equal(await hasPermissionAsync(2, 'project.read', 1, counted), true);
    const afterFirstPermission = queries;
    assert.equal(await hasPermissionAsync(2, 'project.read', 1, counted), true);
    assert.equal(queries, afterFirstPermission, '同请求重复权限判定不再查库');
  }, counted);
  const requestQueries = queries;
  assert.ok(requestQueries >= 3 && requestQueries <= 5, '系统管理员、项目访问、权限判定各只查一次');

  await runInPermissionScopeAsync(async () => {
    await isSystemAdminAsync(1, counted);
  }, counted);
  assert.equal(queries, requestQueries + 1, '缓存不能跨请求');
  db.close();
});

test('异步权限：并发请求的缓存互不污染，角色变更下一请求生效', async () => {
  const db = fixture();
  const adb = createAsyncDatabase(db);
  const [first, second] = await Promise.all([
    runInPermissionScopeAsync(() => hasPermissionAsync(2, 'project.read', 1, adb), adb),
    runInPermissionScopeAsync(() => hasPermissionAsync(2, 'case.write', 1, adb), adb),
  ]);
  assert.equal(first, true);
  assert.equal(second, false);
  const adminRole = db.prepare(`SELECT id FROM roles WHERE code = 'system_admin'`).get() as { id: number };
  db.prepare(`DELETE FROM user_role_assignments WHERE user_id = 1`).run();
  db.prepare(`INSERT INTO user_role_assignments (user_id, role_id, scope_type) VALUES (1, ?, 'system')`).run(adminRole.id);
  assert.equal(await runInPermissionScopeAsync(() => isSystemAdminAsync(1, adb), adb), true);
  db.close();
});
