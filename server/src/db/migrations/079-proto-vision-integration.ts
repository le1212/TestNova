import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * AI 视觉整合层与 Figma 连接器：
 * - proto_consistency_runs：原文-原型一致性走查结果缓存（一次走查一行，读取最新）；
 *   画板图与章节原文变化后由前端重新走查，历史行保留可回溯。
 * - prototypes.figma_file_key / figma_node_id：Figma 连接器同步凭据（file key + 可选节点 id），
 *   非空时「同步」从 Figma API 重新导出画板并走版本更替管道。
 */
export const prototypeVisionIntegration: Migration = {
  version: 79,
  name: 'prototype-vision-integration',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS proto_consistency_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_hash TEXT NOT NULL DEFAULT '',
        diffs_json TEXT NOT NULL DEFAULT '[]',
        warnings_json TEXT NOT NULL DEFAULT '[]',
        failures_json TEXT NOT NULL DEFAULT '[]',
        group_count INTEGER NOT NULL DEFAULT 0,
        board_count INTEGER NOT NULL DEFAULT 0,
        model TEXT NOT NULL DEFAULT '',
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_proto_consistency_req ON proto_consistency_runs(requirement_id, id DESC);
    `);
    ensureColumns(db, 'prototypes', [
      { name: 'figma_file_key', definition: "TEXT NOT NULL DEFAULT ''" },
      { name: 'figma_node_id', definition: "TEXT NOT NULL DEFAULT ''" },
    ]);
  },
};
