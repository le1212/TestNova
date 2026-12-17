/** 项目创建服务测试：默认端/业务域初始化、创建者授权、编码生成与空名校验。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { createAsyncDatabase } from '../src/db/async.js';
import { seedRbac } from '../src/rbac.js';
import { createProject } from '../src/services/projectCreate.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES (1, 'alice', 'x', '爱丽丝', 'member', 'active')`).run();
  seedRbac(db);
  return db;
}

const CREATOR = { id: 1, username: 'alice', display_name: '爱丽丝' };

test('createProject：初始化端/业务域/创建者授权/编码生成', async () => {
  const db = createDatabase();
  const result = await createProject({ name: '星测商城回归' }, CREATOR, createAsyncDatabase(db));
  assert.ok(result.id > 0);
  assert.ok(result.code.length >= 4, '应按名称生成项目编码');
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM project_endpoints WHERE project_id = ?`).get(result.id).n, 5);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM business_domains WHERE project_id = ?`).get(result.id).n, 6);
  const membership = db.prepare(
    `SELECT r.code FROM project_members pm JOIN roles r ON r.id = pm.role_id WHERE pm.project_id = ? AND pm.user_id = 1`,
  ).all(result.id);
  assert.ok(membership.some((row: any) => row.code === 'project_admin'), '创建者应获得全部权限角色');
  db.close();
});

test('createProject：空名拒绝，显式编码优先', async () => {
  const db = createDatabase();
  const database = createAsyncDatabase(db);
  await assert.rejects(() => createProject({ name: '   ' }, CREATOR, database), /项目名称不能为空/);
  const result = await createProject({ name: '订单中台', code: 'ORDER' }, CREATOR, database);
  assert.equal(result.code, 'ORDER');
  const row = db.prepare(`SELECT code FROM projects WHERE id = ?`).get(result.id) as any;
  assert.equal(row.code, 'ORDER');
  db.close();
});
