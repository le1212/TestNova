/** 审计日志数据访问：异步写入与同步调用方的串行队列（SQLite 同步写入在 db/sqlite/auditWriter）。 */
import { asyncDb } from '../db/connection.js';
import type { AsyncQueryable } from '../db/async.js';

let auditChain: Promise<void> = Promise.resolve();

/**
 * 同步调用方的审计队列（MySQL 无同步驱动）：串行异步落库；失败必须留痕。
 * 注意：进程崩溃时队列中未落盘的最后几条审计可能丢失，MySQL 切换后应优先用 insertAuditLog。
 */
export function queueAuditLog(
  user: string | undefined,
  action: string,
  target: string | undefined,
  detail: string | undefined,
): void {
  auditChain = auditChain
    .then(() => insertAuditLog(user, action, target, detail))
    .catch((error) => {
      console.error(`[audit] 审计落库失败 action=${action}:`, error);
    });
}

/** 异步写入审计（MySQL/SQLite 通用）；审计失败必须上抛，不允许静默丢失。 */
export async function insertAuditLog(
  user: string | undefined,
  action: string,
  target: string | undefined,
  detail: string | undefined,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO audit_logs (user, action, target, detail) VALUES (?, ?, ?, ?)`,
    [user || 'system', action, target || '', detail || ''],
  );
}
