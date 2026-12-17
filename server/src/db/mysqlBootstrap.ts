/**
 * MySQL 基线 bootstrap（MySQL 迁移阶段 2 / 迁移运行器切驱动）。
 *
 * MySQL 新库不逐个重放 131 个 SQLite 迁移（迁移 append-only，不能为了换驱动去改历史），
 * 而是执行由最终结构生成的基线；`schema_migrations` 写入 version=0 的基线标记，供运维核对。
 *
 * 幂等：CREATE TABLE IF NOT EXISTS；重复索引（1061）/重复外键名（1826）视为已存在跳过。
 * 调用方必须显式选择 MySQL 驱动并传入空的 MySQL 库；SQLite 路径继续使用 initializeSchema/runMigrations。
 */
import type { AsyncQueryable } from './async.js';
import type { MysqlDatabase } from './mysql.js';
import { MYSQL_BASELINE_SQL } from './mysqlBaseline.js';
import { MYSQL_TRIGGER_STATEMENTS } from './mysqlTriggers.js';

/** 基线标记版本：SQLite 迁移从 1 开始，0 保留给 MySQL 基线。 */
export const MYSQL_BASELINE_VERSION = 0;
export const MYSQL_BASELINE_NAME = 'mysql-baseline';

export interface MysqlBootstrapResult {
  /** 执行的 CREATE TABLE 语句数（幂等模式下每次都计数）。 */
  tables: number;
  /** 执行的 CREATE INDEX 语句数（首次执行时）。 */
  indexes: number;
  /** 已存在而跳过的索引/约束数（重复执行时应有值）。 */
  skipped: number;
  statements: number;
}

/** 基线 SQL → 可执行语句；会话级 SET 由本模块自行处理。 */
export function splitBaselineStatements(sql = MYSQL_BASELINE_SQL): string[] {
  return sql
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/^\s*--[^\n]*$/gm, '').trim())
    .filter(Boolean)
    .filter((statement) => !/^SET\s+(NAMES|FOREIGN_KEY_CHECKS)/i.test(statement));
}

function isAlreadyExisting(error: unknown): boolean {
  const errno = (error as { errno?: number } | null)?.errno;
  // 1061 ER_DUP_KEYNAME（索引已存在）、1826 ER_FK_DUP_NAME（外键名已存在）
  return errno === 1061 || errno === 1826;
}

export async function ensureMysqlBaseline(database: AsyncQueryable): Promise<MysqlBootstrapResult> {
  const statements = splitBaselineStatements();
  let tables = 0;
  let indexes = 0;
  let skipped = 0;

  await database.run('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const statement of statements) {
      try {
        await database.run(statement);
      } catch (error) {
        if (isAlreadyExisting(error)) {
          skipped += 1;
          continue;
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`MySQL 基线执行失败：${message}；语句：${statement.slice(0, 160)}`);
      }
      if (/^CREATE\s+TABLE/i.test(statement)) tables += 1;
      else if (/^CREATE\s+(UNIQUE\s+)?INDEX/i.test(statement)) indexes += 1;
    }
  } finally {
    await database.run('SET FOREIGN_KEY_CHECKS = 1').catch(() => undefined);
  }

  await database.run(
    'INSERT INTO schema_migrations (version, name) VALUES (?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)',
    [MYSQL_BASELINE_VERSION, MYSQL_BASELINE_NAME],
  );

  return { tables, indexes, skipped, statements: statements.length };
}


/**
 * 应用 MySQL 触发器。必须在**数据迁移完成之后**调用：导入历史数据时若触发器已存在，
 * 会为每条历史用例/需求生成脏队列，并为历史通知生成飞书/企微事件（可能造成重复推送）。
 * 幂等：语句数组自带 DROP TRIGGER IF EXISTS。
 */
export async function applyMysqlTriggers(database: AsyncQueryable): Promise<number> {
  const ddl = (database as Partial<MysqlDatabase>).runDdl;
  if (!ddl) throw new Error('applyMysqlTriggers 需要 MySQL 适配层（MysqlDatabase.runDdl）');
  let applied = 0;
  for (const statement of MYSQL_TRIGGER_STATEMENTS) {
    try {
      await ddl.call(database, statement);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`MySQL 触发器应用失败：${message}；语句：${statement.slice(0, 160)}`);
    }
    if (/^CREATE\s+TRIGGER/i.test(statement)) applied += 1;
  }
  return applied;
}
