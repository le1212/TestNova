import type { Migration } from './types.js';

/**
 * 存量执行回填草稿分流：草稿自 2026-12-08 起只保留「无实际执行动作的纯推断」判定，
 * 带实测证据的结论一律走 record_execution 直写（执行记录追加式 + 乐观锁，重跑改判天然支持）。
 *
 * 本迁移只处理迁移 111 之后、新口径生效之前积压的 pending 草稿：
 * - evidence 里含实测产物（command_output/api_response/screenshot/log_excerpt 且 content 非空）的，
 *   说明结论已在真实环境验证过，留着只会让人当审批机 —— 置为 rejected 留痕，不写任何执行数据。
 * - 无实测产物的纯推断草稿保持 pending，继续走人工审核。
 *
 * 只置状态与 reject_reason，不删除行、不触碰 exec_records / round_case_execution。
 */
export const executionBackfillDraftMeasuredCleanup: Migration = {
  version: 132,
  name: 'execution-backfill-draft-measured-cleanup',
  up(db) {
    const rows = db.prepare(
      `SELECT id, evidence FROM execution_backfill_drafts WHERE status = 'pending'`,
    ).all() as { id: number; evidence: string | null }[];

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
        return ['command_output', 'api_response', 'screenshot', 'log_excerpt'].includes(type) && content.length > 0;
      });
      if (hasMeasured) measuredIds.push(row.id);
    }

    if (!measuredIds.length) return;
    const reject = db.prepare(
      `UPDATE execution_backfill_drafts
       SET status = 'rejected', reject_reason = ?, decided_at = datetime('now','localtime'), updated_at = datetime('now','localtime')
       WHERE id = ? AND status = 'pending'`,
    );
    for (const id of measuredIds) {
      reject.run('分流口径调整：带实测证据的结论改走 record_execution 直写，不再需要人工审核', id);
    }
  },
};
