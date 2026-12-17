/**
 * MySQL 基线 bootstrap 联调：需要一个空的专用库（TCM_TEST_MYSQL_BOOTSTRAP_URL）。
 * 验证首次建全量结构、第二次幂等跳过索引、基线标记写入。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMysqlDatabase, openMysqlPool } from '../src/db/mysql.js';
import { ensureMysqlBaseline, MYSQL_BASELINE_NAME, MYSQL_BASELINE_VERSION } from '../src/db/mysqlBootstrap.js';
import { seedRbacAsync } from '../src/rbac.js';

const uri = process.env.TCM_TEST_MYSQL_BOOTSTRAP_URL;
const skip = uri ? false : '未设置 TCM_TEST_MYSQL_BOOTSTRAP_URL（需要一个空库），跳过 bootstrap 联调';

test('MySQL 基线 bootstrap：空库建全量结构且可重复执行', { skip }, async () => {
  const pool = openMysqlPool(uri!, 2);
  const db = createMysqlDatabase(pool);
  try {
    const before = await db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE()`,
    );
    assert.equal(Number(before?.n), 0, 'TCM_TEST_MYSQL_BOOTSTRAP_URL 必须指向空库');

    const first = await ensureMysqlBaseline(db);
    assert.equal(first.tables, 154);
    assert.equal(first.indexes, 214);

    const afterFirst = await db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE()`,
    );
    assert.equal(Number(afterFirst?.n), 154);

    const foreignKeys = await db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM information_schema.referential_constraints WHERE CONSTRAINT_SCHEMA = DATABASE()`,
    );
    assert.equal(Number(foreignKeys?.n), 338);

    const second = await ensureMysqlBaseline(db);
    assert.equal(second.tables, 154);
    assert.ok(second.skipped >= 214, `第二次执行应跳过已存在索引，实际 ${second.skipped}`);

    const marker = await db.get<{ name: string }>('SELECT name FROM schema_migrations WHERE version = ?', [MYSQL_BASELINE_VERSION]);
    assert.equal(marker?.name, MYSQL_BASELINE_NAME);

    const adminUsername = `rbac_admin_${Date.now()}`;
    await db.run(`INSERT INTO users(username, password_hash, display_name, role) VALUES (?, 'x', 'Legacy Admin', 'admin')`, [adminUsername]);
    const legacyAdmin = await db.get<{ id: number }>(`SELECT id FROM users WHERE username = ?`, [adminUsername]);
    const systemAdminRole = await db.get<{ id: number }>(`SELECT id FROM roles WHERE code = 'system_admin'`);
    await db.run(
      `INSERT INTO user_role_assignments(user_id, role_id, scope_type, scope_id) VALUES (?, ?, 'system', NULL), (?, ?, 'system', NULL)`,
      [legacyAdmin!.id, systemAdminRole!.id, legacyAdmin!.id, systemAdminRole!.id],
    );
    const customRoleCode = `rbac_custom_${Date.now()}`;
    await db.run(`INSERT INTO roles(name, code, description, scope, is_builtin) VALUES ('Legacy Tester', ?, '', 'project', 0)`, [customRoleCode]);
    await db.run(
      `INSERT INTO role_permissions(role_id, permission_id)
       SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'execution.write' WHERE r.code = ?`,
      [customRoleCode],
    );
    await seedRbacAsync(db);
    const performanceGrant = await db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE r.code = ? AND p.code = 'performance.write'`,
      [customRoleCode],
    );
    assert.equal(Number(performanceGrant?.n), 1, 'MySQL startup seed must backfill performance.write for legacy execution.write roles');
    const seededPermission = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM permissions WHERE code = 'performance.write'`);
    assert.equal(Number(seededPermission?.n), 1);
    const seededRole = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM roles WHERE code = 'project_admin'`);
    assert.equal(Number(seededRole?.n), 1);
    await seedRbacAsync(db);
    const systemAdminCount = await db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM user_role_assignments ura JOIN users u ON u.id = ura.user_id JOIN roles r ON r.id = ura.role_id WHERE u.username = ? AND r.code = 'system_admin' AND ura.scope_type = 'system'`,
      [adminUsername],
    );
    assert.equal(Number(systemAdminCount?.n), 1, 'repeated MySQL startup seed must not duplicate system-admin assignments');
  } finally {
    await pool.end();
  }
});
