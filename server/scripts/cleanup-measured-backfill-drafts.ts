/**
 * 清理存量「带实测证据」的待审核回填草稿（迁移 132 的 MySQL 侧等价物）。
 *
 * 背景：草稿自 2026-12-08 起只保留「无实际执行动作的纯推断」判定，带实测证据的结论改走
 * record_execution 直写（执行记录追加式 + 乐观锁，重跑与改判天然支持）。迁移 132 只在 SQLite
 * 路径执行；生产已切 MySQL（db/index.ts 的 mysql 分支只跑基线，不重放迁移），因此需要本脚本。
 *
 * 只把 pending 且 evidence 含实测产物的草稿置为 rejected 留痕：不删行、不碰 exec_records /
 * round_case_execution，无实测证据的纯推断草稿保持 pending 继续走人工审核。幂等可重跑。
 *
 * 用法：
 *   npx tsx scripts/cleanup-measured-backfill-drafts.ts            # SQLite（默认）
 *   TCM_DB_DRIVER=mysql TCM_MYSQL_URL=... npx tsx scripts/cleanup-measured-backfill-drafts.ts
 */
import { asyncDb, now } from '../src/db.js';

const MEASURED_TYPES = ['command_output', 'api_response', 'screenshot', 'log_excerpt'];
const REJECT_REASON = '分流口径调整：带实测证据的结论改走 record_execution 直写，不再需要人工审核';

const rows = await asyncDb.all<{ id: number; evidence: string | null }>(
  `SELECT id, evidence FROM execution_backfill_drafts WHERE status = 'pending'`,
);

const measuredIds: number[] = [];
for (const row of rows) {
  let items: unknown;
  try {
    items = JSON.parse(row.evidence || '[]');
  } catch {
    continue;
  }
  const list = Array.isArray(items) ? items : items ? [items] : [];
  const hasMeasured = list.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const type = String((item as { type?: unknown }).type || '');
    const content = String((item as { content?: unknown }).content || '').trim();
    return MEASURED_TYPES.includes(type) && content.length > 0;
  });
  if (hasMeasured) measuredIds.push(Number(row.id));
}

if (!measuredIds.length) {
  console.log(`[backfill-cleanup] 待审核草稿 ${rows.length} 条，其中带实测证据 0 条，无需处理`);
  process.exit(0);
}

let rejected = 0;
for (const id of measuredIds) {
  const result = await asyncDb.run(
    `UPDATE execution_backfill_drafts
     SET status = 'rejected', reject_reason = ?, decided_at = ?, updated_at = ?
     WHERE id = ? AND status = 'pending'`,
    [REJECT_REASON, now(), now(), id],
  );
  rejected += Number(result.changes || 0);
}

console.log(`[backfill-cleanup] 待审核草稿 ${rows.length} 条，带实测证据 ${measuredIds.length} 条，已置 rejected ${rejected} 条`);
process.exit(0);
