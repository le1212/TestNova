import { DATABASE_DRIVER, asyncDb, db } from './connection.js';
import { runMigrations } from './migrations.js';
import { initializeSchema } from './schema.js';
import { runSeed } from './seed.js';
import { getCachedSetting, persistSetting, queueSettingWrite, setCachedSetting } from './settingsCache.js';

if (DATABASE_DRIVER === 'mysql') {
  // MySQL：基线幂等建库 + 触发器（迁移 SQL 与种子只服务 SQLite 新库）。
  // 动态 import 避免 SQLite 进程加载 150KB 基线模块。
  const { ensureMysqlBaseline, applyMysqlTriggers } = await import('./mysqlBootstrap.js');
  const { seedRbacAsync } = await import('../rbac.js');
  const { loadSettingsCache } = await import('./settingsCache.js');
  await ensureMysqlBaseline(asyncDb);
  await applyMysqlTriggers(asyncDb);
  await loadSettingsCache(asyncDb);
  await seedRbacAsync(asyncDb);
} else {
  initializeSchema(db);
  runMigrations(db);
  runSeed(db);
}

// asyncDb 由 connection.js 单点创建（每个实例自带事务串行队列，重复创建会破坏隔离）。
export { AI_ATTACH_DIR, AI_TOOL_RESULT_DIR, ATTACH_DIR, BACKUP_DIR, DATABASE_DRIVER, DATA_DIR, asyncDb, db, EXPORT_DIR, PROTOTYPE_DIR, WORKSPACE_DIR } from './connection.js';

export function getSetting(key: string): string | null {
  // MySQL 下 settings 读取是同步契约（20+ 调用方），走启动时载入的内存缓存。
  if (DATABASE_DRIVER === 'mysql') return getCachedSetting(key);
  const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  if (DATABASE_DRIVER === 'mysql') {
    // 同步契约 + 无同步驱动：先更新缓存保证读己写，再串行异步落库；失败打日志不静默。
    setCachedSetting(key, value);
    queueSettingWrite(key, value);
    return;
  }
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

/** 显式异步写库：MySQL 驱动下新代码应优先用它（可 await、可感知失败）。 */
export async function setSettingAsync(key: string, value: string): Promise<void> {
  if (DATABASE_DRIVER === 'mysql') {
    await persistSetting(key, value);
    setCachedSetting(key, value);
    return;
  }
  setSetting(key, value);
}

export function now(): string {
  return new Date().toLocaleString('sv-SE').replace('T', ' ');
}
