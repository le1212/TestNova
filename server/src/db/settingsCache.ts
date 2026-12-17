/**
 * 设置缓存（MySQL 驱动专用）：settings 表的读取是同步契约（20+ 调用方），
 * 在 MySQL 下无法同步查询，因此启动时一次性载入内存，setSetting 同步更新缓存并异步落库。
 * SQLite 驱动仍直接读库（保持测试对“写库后立即 getSetting”的预期）。
 * 异步 KV 读写（含调度器共用）统一走 modules/settings/repositories/settingsStore.ts。
 */
import { asyncDb } from './connection.js';
import type { AsyncQueryable } from './async.js';

let cache: Map<string, string> | null = null;

export async function loadSettingsCache(database: AsyncQueryable = asyncDb): Promise<void> {
  const rows = await database.all<{ key: string; value: string }>(`SELECT \`key\`, value FROM settings`);
  cache = new Map(rows.map((row) => [String(row.key), String(row.value ?? '')]));
}

export function getCachedSetting(key: string): string | null {
  return cache?.get(key) ?? null;
}

export function setCachedSetting(key: string, value: string): void {
  cache?.set(key, value);
}

export async function persistSetting(
  key: string,
  value: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO settings (\`key\`, value) VALUES (?, ?)
     ON CONFLICT(\`key\`) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
}

// 同步 setSetting 的落库串行链：保证同一 key 的多次写入按调用顺序生效。
let writeChain: Promise<void> = Promise.resolve();

/** 同步契约定下的写库：排队执行；失败必须留痕，不静默吞掉。 */
export function queueSettingWrite(key: string, value: string): void {
  writeChain = writeChain
    .then(() => persistSetting(key, value))
    .catch((error) => {
      console.error(`[settings] 设置落库失败 key=${key}:`, error);
    });
}

/** 关闭前等待队列落盘（供优雅退出使用）。 */
export function flushSettingWrites(): Promise<void> {
  return writeChain;
}
