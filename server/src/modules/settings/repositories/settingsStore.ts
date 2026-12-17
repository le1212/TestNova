/** 系统设置 KV 的底层读写：归设置模块所有；全局服务经 modules/settings/public 窄契约复用。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { setCachedSetting } from '../../../db/settingsCache.js';

export async function findSettingValue(
  key: string,
  database: AsyncQueryable = asyncDb,
): Promise<string | null> {
  const row = await database.get<{ value: string | null }>(`SELECT value FROM settings WHERE \`key\` = ?`, [key]);
  return row ? row.value : null;
}

export async function upsertSettingValue(
  key: string,
  value: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO settings (\`key\`, value) VALUES (?, ?)
     ON CONFLICT(\`key\`) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
  // MySQL 下 getSetting 是同步契约，读的是启动时载入的内存缓存而非库：落库后必须回写缓存，
  // 否则设置页保存/删除配置只进了库，AI 客户端等 getSetting 读方要等进程重启才生效。
  // SQLite 下缓存未载入（cache 为 null），setCachedSetting 是 no-op，保持直查库语义。
  // 事务内调用回滚时缓存会短暂超前于库（当前仅 qualityDigest 写 digest.last_run_date），键非关键，可接受。
  setCachedSetting(key, value);
}
