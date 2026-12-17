import type { Migration } from './types.js';

/**
 * 热路径索引补齐（页面加载性能专项）：
 * - exec_records(executed_at)：/api/projects 的 MAX(executed_at) 聚合与项目概览
 *   recentActivity 的 ORDER BY executed_at DESC 此前均无索引支撑，全量排序/扫描。
 * - defects(target_fix_date)：通知「到期提醒」generateDueReminders 按状态+日期过滤，
 *   此前每次收件箱访问/轮询都全表扫 defects。
 * - exec_records(executor)：/workspace/my 聚合按 er.executor = ? 过滤，
 *   exec_records 是全库最大表族，无索引即全表扫描。
 * 三列均为纯新增索引，不改表结构，存量数据由 SQLite 建索引时自动覆盖。
 */
export const perfHotPathIndexes: Migration = {
  version: 128,
  name: 'perf-hot-path-indexes',
  up(db) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_exec_records_executed_at ON exec_records(executed_at);`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_defects_target_fix_date ON defects(target_fix_date) WHERE target_fix_date IS NOT NULL;`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_exec_records_executor ON exec_records(executor);`);
  },
};
