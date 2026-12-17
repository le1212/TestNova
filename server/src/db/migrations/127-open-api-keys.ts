import type { Migration } from './types.js';

/**
 * 开放 API 密钥（对标 MeterSphere 开放平台 / Jenkins 触发凭据）：
 * - 一项目多 key（无 UNIQUE(project_id)），key 只存 sha256 哈希（key_hash），
 *   明文仅在创建响应里回显一次；key_prefix 存前 8 位供列表展示辨认。
 * - scopes 一期=项目级全量（'["full"]'），细分 scope 留后续。
 * - revoked_at 软吊销：吊销后 verify 立即失效但审计记录保留。
 */
export const openApiKeys: Migration = {
  version: 127,
  name: 'open-api-keys',
  up(db) {
    db.exec(`
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL DEFAULT '',
  scopes TEXT NOT NULL DEFAULT '["full"]',
  last_used_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_keys_project ON api_keys(project_id, revoked_at);
`);
  },
};
