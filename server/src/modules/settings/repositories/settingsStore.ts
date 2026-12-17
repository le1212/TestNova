/** 系统设置 KV 的底层读写：归设置模块所有；全局服务经 modules/settings/public 窄契约复用。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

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
}
