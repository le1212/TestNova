/** SQLite 专属同步审计写入：MySQL 驱动下不得导入（MySQL 走 queueAuditLog）。 */
import { db } from '../connection.js';
import type { Database } from '../migrationUtils.js';

export function insertAuditLogSync(
  user: string | undefined,
  action: string,
  target: string | undefined,
  detail: string | undefined,
  database: Database = db,
): void {
  database.prepare(`INSERT INTO audit_logs (user, action, target, detail) VALUES (?, ?, ?, ?)`).run(
    user || 'system',
    action,
    target || '',
    detail || '',
  );
}
