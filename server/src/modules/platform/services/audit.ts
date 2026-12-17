/**
 * 平台审计写入：SQLite 同步写 / MySQL 串行队列两条路径的唯一实现。
 * 业务模块与适配层统一经 modules/platform/public 调用，禁止复制审计落库逻辑。
 */
import { DATABASE_DRIVER, db } from '../../../db.js';
import { insertAuditLog, queueAuditLog } from '../../../repositories/audit.js';
import { insertAuditLogSync } from '../../../db/sqlite/auditWriter.js';
import type { Database } from '../../../db/migrationUtils.js';
import type { AsyncQueryable } from '../../../db/async.js';

/** 异步审计：MySQL 驱动 / 事务内使用；失败上抛，避免审计静默丢失。 */
export async function logAuditAsync(
  user: string | undefined,
  action: string,
  target?: string,
  detail?: string,
  database?: AsyncQueryable,
): Promise<void> {
  await insertAuditLog(user, action, target, detail, database);
}

/** 审计写入：database 可注入（默认全局单例），避免隔离库/多库场景下审计落错库。 */
export function logAudit(user: string | undefined, action: string, target?: string, detail?: string, database: Database = db) {
  // MySQL 无同步驱动：走串行异步队列（失败打日志），SQLite 保持同步写入与隔离库注入。
  if (DATABASE_DRIVER === 'mysql') {
    queueAuditLog(user, action, target, detail);
    return;
  }
  try {
    insertAuditLogSync(user, action, target, detail, database);
  } catch {}
}
