import type { Migration } from './types.js';

/**
 * 迁移 119 修复（对标 026 幂等补列先例：迁移 applied 即冻结，缺失内容只能用新迁移补齐）：
 * 119 的第一版只建了 idx_cases_project_deleted（无 tags），在 11:46 被当时运行中的
 * 服务提前应用；随后 119 被编辑为最终版（tags 覆盖索引 + ANALYZE），但 applied 记录
 * 已冻结，后续启动不再执行 up()，导致最终版内容缺失。
 * 本迁移补齐：
 * - idx_cases_project_deleted_tags：/cases/tags 覆盖扫描免 tags 列回表（466ms → ~35ms）；
 * - ANALYZE：真实库此前从未生成 sqlite_stat1，优化器盲选索引；
 * - DROP 旧索引 idx_cases_project_deleted：与 tags 版前缀完全重复，保留徒增每次
 *   用例写入的索引维护开销（零显式引用，drop 安全）。
 */
export const casesListIndexesRepair: Migration = {
  version: 120,
  name: 'cases-list-indexes-repair',
  up(db) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cases_project_deleted_tags
        ON cases(project_id, deleted_at, tags);
      DROP INDEX IF EXISTS idx_cases_project_deleted;
      ANALYZE;
    `);
  },
};
