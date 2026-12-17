import type { Next } from 'koa';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DATABASE_DRIVER, asyncDb, db } from './db/connection.js';
import { queueAuditLog } from './repositories/audit.js';
import type { AsyncDatabase, AsyncQueryable } from './db/async.js';
import type { Database } from './db/migrationUtils.js';
import type { AppContext } from './http/context.js';
import { reply } from './http/reply.js';
import { getCachedPermission, setCachedPermission } from './services/permissionRequestCache.js';

export type ScopeType = 'system' | 'product' | 'org' | 'project';

function now(): string { return new Date().toLocaleString('sv-SE').replace('T', ' '); }

export const PERMISSIONS: Array<[string, string, string, string, ScopeType]> = [
  ['system.user.manage', 'system', 'user.manage', '管理账户', 'system'],
  ['system.role.manage', 'system', 'role.manage', '管理角色和权限', 'system'],
  ['system.audit.read', 'system', 'audit.read', '查看审计', 'system'],
  ['system.backup.manage', 'system', 'backup.manage', '管理备份', 'system'],
  ['org.read', 'org', 'read', '查看组织', 'org'], ['org.write', 'org', 'write', '维护组织', 'org'], ['org.member.manage', 'org', 'member.manage', '管理组织成员', 'org'], ['org.project.manage', 'org', 'project.manage', '管理组织下项目归属', 'org'],
  ['product.read', 'product', 'read', '查看产品', 'product'], ['product.write', 'product', 'write', '维护产品', 'product'],
  ['story.read', 'story', 'read', '查看需求', 'project'], ['story.write', 'story', 'write', '维护需求', 'project'], ['story.review', 'story', 'review', '评审需求', 'project'],
  ['annotation.write', 'annotation', 'write', '批注需求', 'project'],
  ['project.read', 'project', 'read', '查看项目', 'project'], ['project.write', 'project', 'write', '维护项目', 'project'], ['project.archive', 'project', 'archive', '归档项目', 'project'], ['project.member.manage', 'project', 'member.manage', '管理成员', 'project'],
  ['iteration.read', 'iteration', 'read', '查看迭代', 'project'], ['iteration.write', 'iteration', 'write', '维护迭代', 'project'],
  ['task.read', 'task', 'read', '查看研发任务', 'project'], ['task.write', 'task', 'write', '维护研发任务', 'project'], ['task.assign', 'task', 'assign', '分配研发任务', 'project'], ['task.transition', 'task', 'transition', '流转研发任务', 'project'],
  ['case.read', 'case', 'read', '查看用例', 'project'], ['case.write', 'case', 'write', '维护用例', 'project'], ['case.delete', 'case', 'delete', '删除用例', 'project'], ['case.import', 'case', 'import', '导入用例', 'project'], ['case.export', 'case', 'export', '导出用例', 'project'],
  ['prototype.write', 'prototype', 'write', '维护原型', 'project'],
  ['api_test.write', 'api_test', 'write', '维护接口测试', 'project'],
  ['performance.write', 'performance', 'write', '维护性能测试', 'project'],
  ['execution.read', 'execution', 'read', '查看执行', 'project'], ['execution.write', 'execution', 'write', '执行测试', 'project'],
  ['automation.read', 'automation', 'read', '查看自动化', 'project'], ['automation.write', 'automation', 'write', '维护自动化', 'project'],
  ['regression.write', 'regression', 'write', '维护回归', 'project'],
  ['bug.read', 'bug', 'read', '查看缺陷', 'project'], ['bug.create', 'bug', 'create', '创建缺陷', 'project'], ['bug.edit', 'bug', 'edit', '维护缺陷', 'project'], ['bug.assign', 'bug', 'assign', '分派缺陷', 'project'], ['bug.resolve', 'bug', 'resolve', '解决缺陷', 'project'], ['bug.verify', 'bug', 'verify', '验证缺陷', 'project'], ['bug.close', 'bug', 'close', '关闭缺陷', 'project'], ['bug.reopen', 'bug', 'reopen', '重开缺陷', 'project'], ['bug.export', 'bug', 'export', '导出缺陷', 'project'],
  ['release.read', 'release', 'read', '查看发布', 'project'], ['release.write', 'release', 'write', '维护发布', 'project'], ['release.approve', 'release', 'approve', '确认发布', 'project'],
  ['report.read', 'report', 'read', '查看报告', 'project'], ['report.write', 'report', 'write', '维护报告', 'project'], ['report.export', 'report', 'export', '导出报告', 'project'],
];

const BUILTIN: Record<string, { name: string; description: string; scope: ScopeType; permissions: string[] }> = {
  system_admin: { name: '系统管理员', description: '管理全部系统、产品和项目', scope: 'system', permissions: PERMISSIONS.map(([code]) => code) },
  // 组织管理员：全部 org 权限自动派生（新增 org 权限自动纳入）；对本组织下全部项目拥有项目级全量权限（hasPermission 组织短路直通）
  org_admin: { name: '组织管理员', description: '管理本组织、成员与其下全部项目', scope: 'org', permissions: PERMISSIONS.filter((entry) => entry[4] === 'org').map(([code]) => code) },
  product_manager: { name: '产品经理', description: '维护产品和需求', scope: 'product', permissions: ['product.read', 'product.write', 'story.read', 'story.write', 'story.review', 'prototype.write', 'annotation.write'] },
  // 全部权限 = 全量 project 作用域权限码，seed 自动派生：后续新增 project 权限自动纳入，无需回改此表
  project_admin: { name: '项目管理员（全部权限）', description: '项目内全部权限，含成员管理', scope: 'project', permissions: PERMISSIONS.filter((entry) => entry[4] === 'project').map(([code]) => code) },
  project_manager: { name: '项目经理', description: '组织项目、成员、迭代、任务和发布', scope: 'project', permissions: ['project.read', 'project.write', 'project.member.manage', 'iteration.read', 'iteration.write', 'task.read', 'task.write', 'task.assign', 'task.transition', 'story.read', 'story.write', 'annotation.write', 'case.read', 'case.export', 'execution.read', 'automation.read', 'automation.write', 'bug.read', 'bug.create', 'bug.assign', 'bug.resolve', 'bug.verify', 'bug.close', 'bug.reopen', 'bug.export', 'release.read', 'release.write', 'release.approve', 'report.read', 'report.write', 'report.export'] },
  dev_lead: { name: '开发负责人', description: '分解和分派研发任务，确认缺陷', scope: 'project', permissions: ['project.read', 'story.read', 'annotation.write', 'iteration.read', 'task.read', 'task.write', 'task.assign', 'task.transition', 'case.read', 'execution.read', 'automation.read', 'bug.read', 'bug.create', 'bug.assign', 'bug.resolve', 'bug.reopen', 'bug.export', 'release.read', 'report.read'] },
  developer: { name: '开发人员', description: '处理本人研发任务和缺陷', scope: 'project', permissions: ['project.read', 'story.read', 'annotation.write', 'iteration.read', 'task.read', 'task.transition', 'case.read', 'execution.read', 'automation.read', 'bug.read', 'bug.create', 'bug.resolve', 'bug.reopen', 'release.read', 'report.read'] },
  test_lead: { name: '测试负责人', description: '管理测试资产、缺陷和质量门禁', scope: 'project', permissions: ['project.read', 'story.read', 'annotation.write', 'iteration.read', 'task.read', 'case.read', 'case.write', 'case.delete', 'case.import', 'case.export', 'prototype.write', 'api_test.write', 'performance.write', 'execution.read', 'execution.write', 'automation.read', 'automation.write', 'regression.write', 'bug.read', 'bug.create', 'bug.assign', 'bug.resolve', 'bug.verify', 'bug.close', 'bug.reopen', 'bug.export', 'release.read', 'release.write', 'report.read', 'report.write', 'report.export'] },
  tester: { name: '测试工程师', description: '维护用例、执行测试和验证缺陷', scope: 'project', permissions: ['project.read', 'story.read', 'annotation.write', 'iteration.read', 'task.read', 'case.read', 'case.write', 'case.import', 'prototype.write', 'api_test.write', 'performance.write', 'execution.read', 'execution.write', 'automation.read', 'automation.write', 'bug.read', 'bug.create', 'bug.resolve', 'bug.verify', 'bug.reopen', 'release.read', 'report.read'] },
  release_manager: { name: '发布负责人', description: '维护发布记录和质量门禁', scope: 'project', permissions: ['project.read', 'story.read', 'iteration.read', 'task.read', 'case.read', 'execution.read', 'automation.read', 'bug.read', 'bug.export', 'release.read', 'release.write', 'release.approve', 'report.read', 'report.export'] },
  project_guest: { name: '项目访客', description: '授权项目内只读协作', scope: 'project', permissions: ['project.read', 'story.read', 'iteration.read', 'task.read', 'case.read', 'execution.read', 'automation.read', 'bug.read', 'release.read', 'report.read', 'report.export'] },
};

/**
 * 新增权限码的等价旧码映射：seed 时按旧码把新码回填给已持有它的角色。
 * 只增不减，幂等（INSERT OR IGNORE），用于存量自定义角色平滑升级。
 */
const PERMISSION_BACKFILL: Array<[string, string]> = [
  ['automation.read', 'case.read'],
  ['prototype.write', 'case.write'],
  ['api_test.write', 'case.write'],
  ['automation.write', 'case.write'],
  ['regression.write', 'case.write'],
  ['annotation.write', 'story.write'],
  ['bug.edit', 'bug.create'],
  ['performance.write', 'execution.write'],
];

export function seedRbac(database: Database = db): void {
  const insertPermission = database.prepare(`INSERT OR IGNORE INTO permissions(code, resource, action, description, scope) VALUES (?, ?, ?, ?, ?)`);
  for (const [code, resource, action, description, scope] of PERMISSIONS) insertPermission.run(code, resource, action, description, scope);
  const insertRole = database.prepare(`INSERT OR IGNORE INTO roles(name, code, description, scope, is_builtin) VALUES (?, ?, ?, ?, 1)`);
  const permissionId = database.prepare(`SELECT id FROM permissions WHERE code = ?`);
  const roleId = database.prepare(`SELECT id FROM roles WHERE code = ?`);
  const link = database.prepare(`INSERT OR IGNORE INTO role_permissions(role_id, permission_id) VALUES (?, ?)`);
  for (const [code, role] of Object.entries(BUILTIN)) {
    insertRole.run(role.name, code, role.description, role.scope);
    const rid = (roleId.get(code) as { id: number }).id;
    for (const permission of role.permissions) link.run(rid, (permissionId.get(permission) as { id: number }).id);
  }
  // 存量自定义角色回填：新增权限码按「等价旧码」授予，避免升级后既有角色突然失去能力。
  const backfillGrant = database.prepare(
    `INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
     SELECT rp.role_id, p.id FROM role_permissions rp
     JOIN permissions base ON base.id = rp.permission_id
     JOIN permissions p ON p.code = ?
     WHERE base.code = ?`,
  );
  for (const [code, baseCode] of PERMISSION_BACKFILL) backfillGrant.run(code, baseCode);
  const adminRole = roleId.get('system_admin') as { id: number } | undefined;
  if (adminRole) {
    const admins = database.prepare(`SELECT id FROM users WHERE role = 'admin'`).all() as Array<{ id: number }>;
    const assignAdmin = database.prepare(`INSERT OR IGNORE INTO user_role_assignments(user_id, role_id, scope_type, scope_id) VALUES (?, ?, 'system', 0)`);
    admins.forEach((admin) => {
      const assignments = database.prepare(`SELECT id, scope_id FROM user_role_assignments WHERE user_id = ? AND role_id = ? AND scope_type = 'system' ORDER BY id`).all(admin.id, adminRole.id) as Array<{ id: number; scope_id: number | null }>;
      const canonical = assignments.find((assignment) => Number(assignment.scope_id) === 0);
      if (canonical) {
        for (const assignment of assignments) {
          if (assignment.id !== canonical.id) database.prepare(`DELETE FROM user_role_assignments WHERE id = ?`).run(assignment.id);
        }
      } else if (assignments.length > 0) {
        for (const assignment of assignments.slice(1)) database.prepare(`DELETE FROM user_role_assignments WHERE id = ?`).run(assignment.id);
        database.prepare(`UPDATE user_role_assignments SET scope_id = 0 WHERE id = ?`).run(assignments[0].id);
      } else {
        assignAdmin.run(admin.id, adminRole.id);
      }
    });
    // 组织层（迁移 118）：系统管理员兼任默认组织管理员——scope_type='org' 挂到 XCSB-ORG。
    // 幂等：org_members 主键去重，重复 seed 不产生重复行。
    // 存在性守卫：seedRbac 也会在仅含部分迁移的隔离环境（单测 :memory: 库）执行，
    // organizations 表随迁移 118 创建，缺失时跳过（生产完整迁移链必然存在）。
    const hasOrgTables = Boolean(database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'organizations'`).get());
    const orgAdminRole = roleId.get('org_admin') as { id: number } | undefined;
    const defaultOrg = hasOrgTables
      ? database.prepare(`SELECT id FROM organizations WHERE code = 'XCSB-ORG'`).get() as { id: number } | undefined
      : undefined;
    if (orgAdminRole && defaultOrg) {
      const assignOrgMember = database.prepare(`INSERT OR IGNORE INTO org_members(org_id, user_id, role_id) VALUES (?, ?, ?)`);
      admins.forEach((admin) => assignOrgMember.run(defaultOrg.id, admin.id, orgAdminRole.id));
    }
  }
  // 项目成员不再全量发放：可见性由项目成员关系决定（deny-by-default），
  // 项目创建者由创建流程自动写入，存量「人人皆成员」由迁移 060 清空后由管理员补录。
}

function isOptionalRbacTableError(error: unknown): boolean {
  const errno = Number((error as { errno?: unknown } | null)?.errno);
  if (errno === 1146) return true;
  const code = String((error as { code?: unknown } | null)?.code || '');
  if (code === 'SQLITE_ERROR') {
    const message = String(error instanceof Error ? error.message : error).toLowerCase();
    return message.includes('no such table') && (message.includes('organizations') || message.includes('org_members'));
  }
  const message = String(error instanceof Error ? error.message : error).toLowerCase();
  return message.includes("doesn't exist") && (message.includes('organizations') || message.includes('org_members'));
}

/**
 * Driver-neutral RBAC reconciliation for the MySQL startup path.
 * Unlike runSeed(), this only writes permissions/roles and never creates demo data.
 * The catalog definitions above remain the single source of truth for SQLite and MySQL.
 */
export async function seedRbacAsync(database: AsyncDatabase = asyncDb): Promise<void> {
  await database.tx(async (tx) => {
    for (const [code, resource, action, description, scope] of PERMISSIONS) {
      await tx.run(
        `INSERT OR IGNORE INTO permissions(code, resource, action, description, scope) VALUES (?, ?, ?, ?, ?)`,
        [code, resource, action, description, scope],
      );
    }

    const permissionId = async (code: string): Promise<number> => {
      const row = await tx.get<{ id: number }>(`SELECT id FROM permissions WHERE code = ?`, [code]);
      if (!row) throw new Error(`RBAC permission seed failed: ${code}`);
      return Number(row.id);
    };
    const roleId = async (code: string): Promise<number> => {
      const row = await tx.get<{ id: number }>(`SELECT id FROM roles WHERE code = ?`, [code]);
      if (!row) throw new Error(`RBAC role seed failed: ${code}`);
      return Number(row.id);
    };

    for (const [code, role] of Object.entries(BUILTIN)) {
      await tx.run(
        `INSERT OR IGNORE INTO roles(name, code, description, scope, is_builtin) VALUES (?, ?, ?, ?, 1)`,
        [role.name, code, role.description, role.scope],
      );
      const seededRoleId = await roleId(code);
      for (const permission of role.permissions) {
        await tx.run(
          `INSERT OR IGNORE INTO role_permissions(role_id, permission_id) VALUES (?, ?)`,
          [seededRoleId, await permissionId(permission)],
        );
      }
    }

    for (const [code, baseCode] of PERMISSION_BACKFILL) {
      await tx.run(
        `INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
         SELECT rp.role_id, p.id FROM role_permissions rp
         JOIN permissions base ON base.id = rp.permission_id
         JOIN permissions p ON p.code = ?
         WHERE base.code = ?`,
        [code, baseCode],
      );
    }

    const systemAdminRoleId = await roleId('system_admin');
    const admins = await tx.all<{ id: number }>(`SELECT id FROM users WHERE role = 'admin'`);
    const systemRoleRows = await tx.all<{ id: number; user_id: number; scope_id: number | null }>(
      `SELECT ura.id, ura.user_id, ura.scope_id FROM user_role_assignments ura
       JOIN users u ON u.id = ura.user_id
       WHERE u.role = 'admin' AND ura.role_id = ? AND ura.scope_type = 'system'
       ORDER BY ura.user_id, ura.id`,
      [systemAdminRoleId],
    );
    const assignmentsByAdmin = new Map<number, Array<{ id: number; scope_id: number | null }>>();
    for (const row of systemRoleRows) {
      const rows = assignmentsByAdmin.get(Number(row.user_id)) ?? [];
      rows.push({ id: Number(row.id), scope_id: row.scope_id === null ? null : Number(row.scope_id) });
      assignmentsByAdmin.set(Number(row.user_id), rows);
    }
    for (const admin of admins) {
      const assignments = assignmentsByAdmin.get(Number(admin.id)) ?? [];
      const canonical = assignments.find((assignment) => Number(assignment.scope_id) === 0);
      if (canonical) {
        for (const assignment of assignments) {
          if (assignment.id !== canonical.id) await tx.run(`DELETE FROM user_role_assignments WHERE id = ?`, [assignment.id]);
        }
      } else if (assignments.length > 0) {
        // Remove all NULL-scoped duplicates before changing one row to the non-null canonical scope.
        for (const assignment of assignments.slice(1)) {
          await tx.run(`DELETE FROM user_role_assignments WHERE id = ?`, [assignment.id]);
        }
        await tx.run(`UPDATE user_role_assignments SET scope_id = 0 WHERE id = ?`, [assignments[0].id]);
      } else {
        await tx.run(
          `INSERT OR IGNORE INTO user_role_assignments(user_id, role_id, scope_type, scope_id) VALUES (?, ?, 'system', 0)`,
          [admin.id, systemAdminRoleId],
        );
      }
    }

    let defaultOrg: { id: number } | undefined;
    try {
      defaultOrg = await tx.get<{ id: number }>(`SELECT id FROM organizations WHERE code = 'XCSB-ORG'`);
    } catch (error) {
      if (!isOptionalRbacTableError(error)) throw error;
    }
    if (defaultOrg) {
      const orgAdminRoleId = await roleId('org_admin');
      for (const admin of admins) {
        await tx.run(
          `INSERT OR IGNORE INTO org_members(org_id, user_id, role_id) VALUES (?, ?, ?)`,
          [defaultOrg.id, admin.id, orgAdminRoleId],
        );
      }
    }
  });
}

/**
 * 权限判定「单请求内」缓存（热路径去重）：
 * 单请求内 isSystemAdmin/canAccessProject/hasPermission 会被 authRequired 与路由级
 * 守卫重复触发 10+ 次同步 SQL。用 AsyncLocalStorage 把缓存生命周期严格绑定到单个
 * HTTP 请求：同一请求内重复判定去重（性能收益保留），请求结束缓存即消亡——任何
 * 跨请求的数据变更（成员/角色/用户状态/脚本直改库）天然下一请求生效，零失效逻辑、
 * 零陈旧风险，deny-by-default 语义不弱化。无请求上下文的调用（MCP 工具直调、种子）
 * 每次直查，行为与原实现一致。按数据库实例分桶：隔离测试库（:memory:）互不污染。
 */
const requestScopes = new WeakMap<Database, AsyncLocalStorage<Map<string, boolean>>>();

function permissionScope(database: Database): AsyncLocalStorage<Map<string, boolean>> {
  let als = requestScopes.get(database);
  if (!als) {
    als = new AsyncLocalStorage();
    requestScopes.set(database, als);
  }
  return als;
}

/** pragma_table_info('projects') 的 org_id 列存在性：进程生命周期内不变，按库缓存一次。 */
const orgColumnCache = new WeakMap<Database, boolean>();

/** 开启权限单请求缓存作用域：仅供 index.ts 的最外层中间件包裹每个请求。 */
export function runInPermissionScope<T>(handler: () => T, database: Database = db): T {
  return permissionScope(database).run(new Map(), handler);
}

/* ---------- 同步判定（仅 SQLite 单测 / 启动 seed 使用；运行时路径必须调用下方 *Async 变体） ---------- */

export function isSystemAdmin(userId: number, database: Database = db): boolean {
  const cache = permissionScope(database).getStore();
  const key = `sys-admin:${userId}`;
  const cached = cache?.get(key);
  if (cached !== undefined) return typeof cached === 'boolean' ? cached : Boolean(cached);
  const result = Boolean(database.prepare(`SELECT 1 FROM user_role_assignments ura JOIN roles r ON r.id=ura.role_id WHERE ura.user_id=? AND ura.scope_type='system' AND r.code='system_admin' AND r.enabled=1`).get(userId));
  cache?.set(key, result);
  return result;
}

/**
 * 组织管理员身份：org_members.role_id 直接指向 org 作用域角色（组织成员管理整组覆盖写，
 * 无需 user_role_assignments 二次授权——该表无 'org' 作用域写入路径，join 它会导致判定恒 false）。
 * orgId 缺省时判定用户是否任一组织的组织管理员。
 */
export function isOrgAdmin(userId: number, orgId?: number | null, database: Database = db): boolean {
  if (orgId) {
    return Boolean(database.prepare(
      `SELECT 1 FROM org_members om JOIN roles r ON r.id = om.role_id WHERE om.user_id = ? AND om.org_id = ? AND r.code = 'org_admin' AND r.enabled = 1`
    ).get(userId, orgId));
  }
  return Boolean(database.prepare(
    `SELECT 1 FROM org_members om JOIN roles r ON r.id = om.role_id WHERE om.user_id = ? AND r.code = 'org_admin' AND r.enabled = 1`
  ).get(userId));
}

/** 用户在指定组织持有的全部角色码（org_members.role_id → roles）。 */
export function orgRoleCodes(userId: number, orgId: number, database: Database = db): string[] {
  const rows = database.prepare(
    `SELECT r.code FROM org_members om JOIN roles r ON r.id = om.role_id WHERE om.user_id = ? AND om.org_id = ? AND r.enabled = 1`
  ).all(userId, orgId) as Array<{ code: string }>;
  return rows.map((row) => row.code);
}

/** 用户是否为指定组织的成员（任意角色）。组织成员身份 = 至少可读其下全部项目。 */
export function isOrgMember(userId: number, orgId: number, database: Database = db): boolean {
  return Boolean(database.prepare(`SELECT 1 FROM org_members om JOIN users u ON u.id = om.user_id WHERE om.user_id = ? AND om.org_id = ? AND u.status = 'active'`).get(userId, orgId));
}

/** 项目所属组织（无归属或组织层未启用时返回 null）。 */
export function projectOrgId(projectId: number, database: Database = db): number | null {
  // 存在性守卫：org_id 列随迁移 118 创建；仅含部分迁移的隔离环境（单测）视为组织层未启用。
  // 按数据库实例缓存一次（列存在性在进程生命周期内不变），去掉每请求固定 2 次查询。
  let hasColumn = orgColumnCache.get(database);
  if (hasColumn === undefined) {
    hasColumn = Boolean(database.prepare(`SELECT 1 FROM pragma_table_info('projects') WHERE name = 'org_id'`).get());
    orgColumnCache.set(database, hasColumn);
  }
  if (!hasColumn) return null;
  const row = database.prepare(`SELECT org_id FROM projects WHERE id = ?`).get(projectId) as { org_id: number | null } | undefined;
  return row?.org_id ?? null;
}

/** 项目成员身份：可见性与访问的最终依据（与角色权限解耦，任何成员至少可读）。 */
export function isProjectMember(userId: number, projectId: number, database: Database = db): boolean {
  return Boolean(database.prepare(`SELECT 1 FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.user_id = ? AND pm.project_id = ? AND u.status = 'active'`).get(userId, projectId));
}

/**
 * 统一访问判定：系统管理员直通 → 项目所属组织的管理员/成员直通（组织层短路，
 * 对标 MeterSphere「组织管理员可访问组织下全部项目」）→ 否则必须是项目成员。
 * 资源加载器与中间件共用。deny-by-default 语义保持：无任何归属即不可见。
 */
export function canAccessProject(userId: number, projectId: number | null | undefined, database: Database = db): boolean {
  if (!projectId) return false;
  const cache = permissionScope(database).getStore();
  const key = `access:${userId}:${projectId}`;
  const cached = cache?.get(key);
  if (cached !== undefined) return typeof cached === 'boolean' ? cached : Boolean(cached);
  let result: boolean;
  if (isSystemAdmin(userId, database)) {
    result = true;
  } else {
    const orgId = projectOrgId(projectId, database);
    result = (orgId ? (isOrgAdmin(userId, orgId, database) || isOrgMember(userId, orgId, database)) : false)
      || isProjectMember(userId, projectId, database);
  }
  cache?.set(key, result);
  return result;
}

/** 成员守卫：非成员按 404 返回（与资源不存在同形，不泄露项目存在性）。 */
export function requireProjectMember(getProjectId: (ctx: AppContext) => number | null | undefined, database: AsyncQueryable = asyncDb) {
  return async (ctx: AppContext, next: Next): Promise<void> => {
    const user = ctx.state.user;
    if (!user || !(await canAccessProjectAsync(user.id, getProjectId(ctx), database))) {
      reply(ctx, 404, { error: 'project_not_found', message: '项目不存在或无权访问' });
      return;
    }
    await next();
  };
}

export function hasPermission(userId: number, permission: string, projectId?: number | null, database: Database = db): boolean {
  if (isSystemAdmin(userId, database)) return true;
  if (!projectId) return false;
  const cache = permissionScope(database).getStore();
  const key = `perm:${userId}:${projectId}:${permission}`;
  const cached = cache?.get(key);
  if (cached !== undefined) return typeof cached === 'boolean' ? cached : Boolean(cached);
  let result: boolean;
  // 组织层短路：项目所属组织的 org_admin 拥有项目级全量权限（对齐 MeterSphere 组织管理员语义）；
  // 普通组织成员不直通权限，仍按 project_members 角色判定。
  const orgId = projectOrgId(projectId, database);
  if (orgId && isOrgAdmin(userId, orgId, database)) {
    result = true;
  } else {
    result = Boolean(database.prepare(`SELECT 1 FROM project_members pm JOIN role_permissions rp ON rp.role_id=pm.role_id JOIN permissions p ON p.id=rp.permission_id JOIN roles r ON r.id=pm.role_id WHERE pm.user_id=? AND pm.project_id=? AND r.enabled=1 AND p.code=?`).get(userId, projectId, permission));
  }
  cache?.set(key, result);
  return result;
}

/* ---------- 异步判定（MySQL 驱动 / 无同步连接路径） ---------- */

export async function isSystemAdminAsync(userId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const key = `sys-admin:${userId}`;
  const cached = getCachedPermission(database, key);
  if (cached !== undefined) return typeof cached === 'boolean' ? cached : Boolean(cached);
  const result = Boolean(await database.get(
    `SELECT 1 FROM user_role_assignments ura JOIN roles r ON r.id = ura.role_id WHERE ura.user_id = ? AND ura.scope_type = 'system' AND r.code = 'system_admin' AND r.enabled = 1 LIMIT 1`,
    [userId],
  ));
  setCachedPermission(database, key, result);
  return result;
}

export async function isOrgAdminAsync(userId: number, orgId?: number | null, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const key = `org-admin:${userId}:${orgId ?? 'any'}`;
  const cached = getCachedPermission(database, key);
  if (cached !== undefined) return typeof cached === 'boolean' ? cached : Boolean(cached);
  const result = orgId
    ? Boolean(await database.get(
      `SELECT 1 FROM org_members om JOIN roles r ON r.id = om.role_id WHERE om.user_id = ? AND om.org_id = ? AND r.code = 'org_admin' AND r.enabled = 1 LIMIT 1`,
      [userId, orgId],
    ))
    : Boolean(await database.get(
      `SELECT 1 FROM org_members om JOIN roles r ON r.id = om.role_id WHERE om.user_id = ? AND r.code = 'org_admin' AND r.enabled = 1 LIMIT 1`,
      [userId],
    ));
  setCachedPermission(database, key, result);
  return result;
}

export async function isOrgMemberAsync(userId: number, orgId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const key = `org-member:${userId}:${orgId}`;
  const cached = getCachedPermission(database, key);
  if (cached !== undefined) return typeof cached === 'boolean' ? cached : Boolean(cached);
  const result = Boolean(await database.get<{ id: number }>(
    `SELECT u.id FROM org_members om JOIN users u ON u.id = om.user_id WHERE om.user_id = ? AND om.org_id = ? AND u.status = 'active' LIMIT 1`,
    [userId, orgId],
  ));
  setCachedPermission(database, key, result);
  return result;
}

export async function isProjectMemberAsync(userId: number, projectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const key = `project-member:${userId}:${projectId}`;
  const cached = getCachedPermission(database, key);
  if (cached !== undefined) return typeof cached === 'boolean' ? cached : Boolean(cached);
  const result = Boolean(await database.get<{ id: number }>(
    `SELECT u.id FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.user_id = ? AND pm.project_id = ? AND u.status = 'active' LIMIT 1`,
    [userId, projectId],
  ));
  setCachedPermission(database, key, result);
  return result;
}

/** 项目所属组织；旧库没有 org_id 列时返回 null（与同步实现的存在性守卫一致）。 */
export async function projectOrgIdAsync(projectId: number, database: AsyncQueryable = asyncDb): Promise<number | null> {
  const key = `project-org:${projectId}`;
  const cached = getCachedPermission(database, key);
  if (cached !== undefined) return cached === null ? null : Number(cached);
  try {
    const row = await database.get<{ org_id: number | null }>(`SELECT org_id FROM projects WHERE id = ?`, [projectId]);
    const orgId = row?.org_id ?? null;
    // null 也缓存，避免同一请求重复探测项目归属。
    setCachedPermission(database, key, orgId === null ? null : Number(orgId));
    return orgId;
  } catch {
    return null;
  }
}

export async function canAccessProjectAsync(userId: number, projectId: number | null | undefined, database: AsyncQueryable = asyncDb): Promise<boolean> {
  if (!projectId) return false;
  const key = `access:${userId}:${projectId}`;
  const cached = getCachedPermission(database, key);
  if (cached !== undefined) return typeof cached === 'boolean' ? cached : Boolean(cached);
  let result: boolean;
  if (await isSystemAdminAsync(userId, database)) {
    result = true;
  } else {
    const orgId = await projectOrgIdAsync(projectId, database);
    result = (orgId ? ((await isOrgAdminAsync(userId, orgId, database)) || (await isOrgMemberAsync(userId, orgId, database))) : false)
      || await isProjectMemberAsync(userId, projectId, database);
  }
  setCachedPermission(database, key, result);
  return result;
}

export async function hasPermissionAsync(userId: number, permission: string, projectId?: number | null, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const key = `perm:${userId}:${projectId ?? 'none'}:${permission}`;
  const cached = getCachedPermission(database, key);
  if (cached !== undefined) return typeof cached === 'boolean' ? cached : Boolean(cached);
  let result: boolean;
  if (await isSystemAdminAsync(userId, database)) {
    result = true;
  } else if (!projectId) {
    result = false;
  } else {
    const orgId = await projectOrgIdAsync(projectId, database);
    result = Boolean(orgId && await isOrgAdminAsync(userId, orgId, database))
      || Boolean(await database.get(
        `SELECT 1 FROM project_members pm JOIN role_permissions rp ON rp.role_id = pm.role_id JOIN permissions p ON p.id = rp.permission_id JOIN roles r ON r.id = pm.role_id WHERE pm.user_id = ? AND pm.project_id = ? AND r.enabled = 1 AND p.code = ? LIMIT 1`,
        [userId, projectId, permission],
      ));
  }
  setCachedPermission(database, key, result);
  return result;
}

type ProjectIdResolver = (ctx: AppContext) => number | null | undefined;

function permissionGuard(permission: string, projectId: ProjectIdResolver) {
  return async (ctx: AppContext, next: Next): Promise<void> => {
    const user = ctx.state.user;
    if (!user || !(await hasPermissionAsync(user.id, permission, projectId(ctx)))) {
      reply(ctx, 403, { error: 'permission_denied', permission, message: `缺少权限：${permission}` });
      return;
    }
    await next();
  };
}

export function requirePermission(
  permission: string,
  projectId: ProjectIdResolver = (ctx) => Number(ctx.request.body?.project_id || ctx.query?.project_id || ctx.params?.project_id || ctx.params?.id) || null,
) {
  return permissionGuard(permission, projectId);
}

export function requireProjectPermission(
  permission: string,
  projectId: ProjectIdResolver = (ctx) => Number(ctx.request.body?.project_id || ctx.query?.project_id || ctx.params?.projectId || ctx.params?.id) || null,
) {
  return permissionGuard(permission, projectId);
}

export function auditAuth(userId: number | undefined, action: string, target: string, detail: unknown): void {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  if (DATABASE_DRIVER === 'mysql') {
    queueAuditLog(userId ? String(userId) : 'system', action, target, text);
    return;
  }
  db.prepare(`INSERT INTO audit_logs(user, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)`).run(userId ? String(userId) : 'system', action, target, text, now());
}

export function builtinRoles() { return BUILTIN; }
