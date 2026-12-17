import type { Migration } from './types.js';

/**
 * 基线索引补齐：`idx_records_version_case_latest` 已存在于 schema 基线，
 * 但历史迁移链未创建；从初始基线升级的库缺少该索引，导致新旧库结构不一致。
 * CREATE INDEX IF NOT EXISTS 对新库/生产库是 no-op。
 */
export const recordsVersionCaseIndex: Migration = {
  version: 130,
  name: 'records-version-case-index',
  up(db) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_records_version_case_latest ON exec_records(version_id, case_id, id DESC)`);
  },
};
