import type { Migration } from './types.js';

/**
 * 测试计划 P2：版本级风险登记。风险挂在版本上（覆盖版本内全部轮次），
 * 进入计划报告与 AI 准出评估；不挂轮次，避免轮次关闭后风险历史丢失。
 */
export const versionRisks: Migration = {
  version: 55,
  name: 'version-risks',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS version_risks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        level TEXT NOT NULL DEFAULT 'medium',
        status TEXT NOT NULL DEFAULT 'open',
        mitigation TEXT,
        owner TEXT,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_version_risks_version ON version_risks(version_id, status);
    `);
  },
};
