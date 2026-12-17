import { migrations } from './migrations/index.js';
import { MIGRATION_CHECKSUMS } from './migrations/checksums.js';
import type { Migration } from './migrations/types.js';
import type { Database } from './migrationUtils.js';

const MIGRATION_TABLE = 'schema_migrations';
/** 指纹方案标记：与历史行（无标记）区分，避免方案落地前的开发库被误判为内容变更。 */
const CHECKSUM_SCHEME = 'file-sha256-v1';

function ensureMigrationTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${MIGRATION_TABLE} (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT,
      checksum_scheme TEXT,
      applied_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    )
  `);
  const columns = new Set(
    (db.prepare(`PRAGMA table_info(${MIGRATION_TABLE})`).all() as { name: string }[]).map((row) => row.name),
  );
  if (!columns.has('checksum')) {
    db.exec(`ALTER TABLE ${MIGRATION_TABLE} ADD COLUMN checksum TEXT`);
  }
  if (!columns.has('checksum_scheme')) {
    db.exec(`ALTER TABLE ${MIGRATION_TABLE} ADD COLUMN checksum_scheme TEXT`);
  }
}

/**
 * 迁移内容指纹：取迁移文件字节的 sha256（由 scripts/check-migration-checksums.mjs 生成）。
 * 不能用 `up.toString()`：dev（tsx/esbuild）与生产（tsc）转译出同一函数的文本不同，
 * 同一数据库被两种运行时先后打开会误报「迁移已变更」而拒绝启动。
 */
function checksumOf(migration: Migration, checksums: Readonly<Record<number, string>>): string {
  const checksum = checksums[migration.version];
  if (!checksum) {
    throw new Error(
      `迁移 ${migration.version} (${migration.name}) 缺少内容指纹：请执行 node scripts/check-migration-checksums.mjs --write 并提交生成结果`,
    );
  }
  return checksum;
}

/**
 * 历史迁移链兼容补丁：
 * 022 的旧资产表创建以「automation_assets 存在」为前置条件；初始基线（2026-08）的
 * automation_run_items 尚不含 revision_id/asset_id，而 033 会给它加带外键的列，
 * 033/083 执行前若目标表不存在会报 no such table。
 * 仅在「旧 run_items（无 revision_id 列）且旧资产表族缺失」时补最小空表；
 * 当前基线含 revision_id 列，新库不会触发。
 */
function ensureLegacyAutomationTables(db: Database): void {
  const runItems = db.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'automation_run_items'`,
  ).get();
  if (!runItems) return;
  const runItemColumns = new Set(
    (db.prepare('PRAGMA table_info(automation_run_items)').all() as { name: string }[]).map((column) => column.name),
  );
  if (runItemColumns.has('revision_id')) return;

  const hasAssets = Boolean(
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'automation_assets'`).get(),
  );
  const hasRevisions = Boolean(
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'automation_asset_revisions'`).get(),
  );
  if (hasAssets && hasRevisions) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('ui','api')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','retired')),
      owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      legacy_key TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_automation_assets_project ON automation_assets(project_id, type, status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS automation_asset_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL REFERENCES automation_assets(id) ON DELETE CASCADE,
      version_no INTEGER NOT NULL,
      source TEXT NOT NULL,
      checksum TEXT NOT NULL,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      UNIQUE(asset_id, version_no)
    );
    CREATE INDEX IF NOT EXISTS idx_automation_asset_revisions_asset ON automation_asset_revisions(asset_id, version_no DESC);
    CREATE TABLE IF NOT EXISTS case_automation_bindings (
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      asset_id INTEGER NOT NULL REFERENCES automation_assets(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'main' CHECK(role IN ('main','setup','teardown')),
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(case_id, asset_id, role)
    );
    CREATE INDEX IF NOT EXISTS idx_case_automation_bindings_case ON case_automation_bindings(case_id, role);
    CREATE INDEX IF NOT EXISTS idx_case_automation_bindings_asset ON case_automation_bindings(asset_id);
  `);
}

/**
 * 执行未应用迁移；已应用迁移按指纹校验内容。
 * 历史迁移没有指纹（checksum/checksum_scheme 为空）时保持兼容、跳过校验。
 * `checksums` 可注入，仅用于测试替身迁移（正常启动使用生成的指纹表）。
 */
export function runMigrations(
  db: Database,
  migrationList: readonly Migration[] = migrations,
  checksums: Readonly<Record<number, string>> = MIGRATION_CHECKSUMS,
): void {
  ensureMigrationTable(db);
  ensureLegacyAutomationTables(db);
  const applied = new Map(
    (db.prepare(`SELECT version, checksum, checksum_scheme FROM ${MIGRATION_TABLE}`).all() as Array<{
      version: number;
      checksum: string | null;
      checksum_scheme: string | null;
    }>).map((row) => [
      Number(row.version),
      { checksum: row.checksum, scheme: row.checksum_scheme },
    ]),
  );
  const recordMigration = db.prepare(
    `INSERT INTO ${MIGRATION_TABLE} (version, name, checksum, checksum_scheme) VALUES (?, ?, ?, ?)`,
  );

  const declaredVersions = new Set(migrationList.map((migration) => migration.version));
  const missingVersions = [...applied.keys()]
    .filter((version) => !declaredVersions.has(version))
    .sort((left, right) => left - right);
  if (missingVersions.length) {
    throw new Error(
      `已应用迁移在代码中缺失：${missingVersions.join(', ')}；禁止删除已发布迁移，请恢复文件或新增修复迁移`,
    );
  }

  for (const migration of migrationList) {
    const checksum = checksumOf(migration, checksums);
    const recorded = applied.get(migration.version);
    if (recorded) {
      // 只有按当前指纹方案写入的记录才可校验；更早的记录（含指纹方案落地前的开发库）按历史迁移对待。
      if (recorded.scheme === CHECKSUM_SCHEME && recorded.checksum && recorded.checksum !== checksum) {
        throw new Error(
          `迁移 ${migration.version} (${migration.name}) 内容已变更：已发布迁移禁止编辑，请新增修复迁移`,
        );
      }
      continue;
    }
    const apply = db.transaction(() => {
      migration.up(db);
      recordMigration.run(migration.version, migration.name, checksum, CHECKSUM_SCHEME);
    });
    apply();
  }
}
