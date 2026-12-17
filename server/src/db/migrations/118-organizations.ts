import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 组织协作层（对标 MeterSphere「系统-组织-项目」三层架构）：
 * - organizations / org_members：组织与组织成员（角色复用 roles 表，scope='org'）。
 * - projects.org_id：项目归属组织，可空（前端展示「未分组」）。
 * - 存量路径：建默认组织「星测商城」，现有全部项目归入。
 * - 014 迁移建而未用的 products/product_members 半成品表：先验证为空表再 DROP，
 *   非空则保留并在交付说明中声明。
 */
export const organizations: Migration = {
  version: 118,
  name: 'organizations',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS organizations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        code TEXT UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE TABLE IF NOT EXISTS org_members (
        org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        PRIMARY KEY(org_id, user_id, role_id)
      );
      CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id, org_id);
    `);
    ensureColumns(db, 'projects', [
      { name: 'org_id', definition: 'INTEGER REFERENCES organizations(id) ON DELETE SET NULL' },
    ]);

    // 存量归组：全部现有项目归入默认组织。org_admin 角色与默认组织管理员补挂
    // 在 seedRbac（幂等 seed）中处理——迁移阶段 roles 尚未包含 org_admin。
    db.prepare(`INSERT INTO organizations(name, code, description) VALUES (?, ?, ?)`)
      .run('星测商城', 'XCSB-ORG', '默认组织：承载存量全部项目（对标 MeterSphere 组织-项目分层）');
    const orgRow = db.prepare(`SELECT id FROM organizations WHERE code = 'XCSB-ORG'`).get() as { id: number } | undefined;
    if (!orgRow) throw new Error('默认组织创建失败');
    db.prepare(`UPDATE projects SET org_id = ? WHERE org_id IS NULL`).run(orgRow.id);

    // 清理 014 建而未用的半成品：仅当两表均为零行时移除，非空则保留（外键引用安全）。
    const productsRows = (db.prepare(`SELECT COUNT(*) AS n FROM products`).get() as { n: number }).n;
    const productMemberRows = (db.prepare(`SELECT COUNT(*) AS n FROM product_members`).get() as { n: number }).n;
    if (productsRows === 0 && productMemberRows === 0) {
      db.exec(`DROP TABLE IF EXISTS product_members; DROP TABLE IF EXISTS products;`);
    }
  },
};
