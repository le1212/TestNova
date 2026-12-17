/**
 * JSON 备份/恢复的 SQLite 专属数据访问：业务表枚举、逐行流式读取与派生队列表清理。
 *
 * 仅 SQLite 驱动使用（MySQL 下 JSON 备份/恢复明确报不支持）：备份导出依赖 better-sqlite3
 * 的同步 `iterate()` 逐行读取，保持单行驻留内存。MySQL 分支不得导入本模块。
 */
import type { Database as BetterSqliteDatabase } from 'better-sqlite3';
import { db } from '../connection.js';

export type BackupRow = Record<string, unknown>;

/** 全部业务表（sqlite 内部表除外），备份与恢复共用同一口径。 */
export function listBackupTableNamesSync(database: BetterSqliteDatabase = db): string[] {
  return (database.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[])
    .map((row) => row.name);
}

/** 流式读取整表行（同步迭代器，调用方逐行序列化以控制内存）。 */
export function iterateBackupRowsSync(
  table: string,
  database: BetterSqliteDatabase = db,
): IterableIterator<BackupRow> {
  return database.prepare(`SELECT * FROM "${table}"`).iterate() as IterableIterator<BackupRow>;
}

/** 清空单张表（恢复派生队列表时使用）。 */
export function clearTableSync(table: string, database: BetterSqliteDatabase = db): void {
  database.prepare(`DELETE FROM "${table}"`).run();
}
