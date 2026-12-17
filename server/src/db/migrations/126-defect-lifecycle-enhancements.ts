import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 缺陷生命周期三项增强（对标 MeterSphere 缺陷模板字段设置 / 回归验证语义 / Jira 关联类型）：
 * - defects.custom_fields：自定义字段值 JSON（键=字段 key，值=string|number|boolean|string[]）。
 * - defect_templates.custom_fields：自定义字段「定义」数组 JSON
 *   （[{key,label,type:'text'|'select'|'multiselect'|'number'|'date',options?,required?}]，
 *   对标 MS 缺陷模板「字段设置」；模板还挂 fields（预填值），定义与值分离）。
 * - defect_cases.relation_type 语义扩容：沿用既有列，取值从 found_by 单值扩为
 *   found_by（发现来源）/ blocks（阻塞）/ relates（相关）/ duplicates（重复发现）。
 * - rounds.regression_of_defect_id：回归验证轮次溯源（缺陷发起的回归轮次指向该缺陷）。
 */
export const defectLifecycleEnhancements: Migration = {
  version: 126,
  name: 'defect-lifecycle-enhancements',
  up(db) {
    ensureColumns(db, 'defects', [
      { name: 'custom_fields', definition: "TEXT NOT NULL DEFAULT '{}'" },
    ]);
    ensureColumns(db, 'defect_templates', [
      { name: 'custom_fields', definition: "TEXT NOT NULL DEFAULT '[]'" },
    ]);
    ensureColumns(db, 'rounds', [
      { name: 'regression_of_defect_id', definition: 'INTEGER REFERENCES defects(id) ON DELETE SET NULL' },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_rounds_regression_defect ON rounds(regression_of_defect_id);`);

    // 禅道连接（P2 对标 MS 服务集成）：一项目一连接；key 加密存储（secretBox 既有机制）
    db.exec(`
CREATE TABLE IF NOT EXISTS zentao_connections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  base_url TEXT NOT NULL,
  api_code TEXT NOT NULL,
  api_key_encrypted TEXT NOT NULL,
  product_id INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_synced_at TEXT,
  last_sync_status TEXT NOT NULL DEFAULT 'idle',
  last_error TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(project_id)
);
`);

    // 存量回填：空值统一为空对象/空数组，避免运行时 JSON.parse 分支
    db.exec(`UPDATE defects SET custom_fields = '{}' WHERE custom_fields IS NULL OR custom_fields = '';`);
    db.exec(`UPDATE defect_templates SET custom_fields = '[]' WHERE custom_fields IS NULL OR custom_fields = '';`);
  },
};
