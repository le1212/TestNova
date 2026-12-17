import type { Migration } from './types.js';

/**
 * 用例库大表查询提速（对标 Jira 大项目列表索引策略）：
 * - cases(project_id, deleted_at, tags)：覆盖索引。列表 COUNT、默认列表过滤、
 *   关键词/标签/自定义列 LIKE 筛选都以「项目 + 未删除」为固定前缀；旧索引
 *   idx_cases_project 只覆盖 project_id，deleted_at 需逐行回表，4.7 万用例实测
 *   COUNT 300-600ms → ~3ms；/cases/tags 的 DISTINCT tags 走覆盖扫描免去 tags 列
 *   回表随机 IO，实测 466ms → ~35ms。
 * - cases(module_id, deleted_at)：模块筛选（CTE 子树命中 module_id 后仍需回表判
 *   deleted_at）与模块删除零引用校验共用，实测 323ms → ~20ms。
 * - ANALYZE：真实库从未生成 sqlite_stat1，优化器此前盲选索引；建索引后必须
 *   重算统计才能让模块筛选稳定命中新索引。
 * 两个索引均为 append-only 新增，不影响存量索引与查询语义。
 */
export const casesListIndexes: Migration = {
  version: 119,
  name: 'cases-list-indexes',
  up(db) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cases_project_deleted_tags
        ON cases(project_id, deleted_at, tags);
      CREATE INDEX IF NOT EXISTS idx_cases_module_deleted
        ON cases(module_id, deleted_at);
      ANALYZE;
    `);
  },
};
