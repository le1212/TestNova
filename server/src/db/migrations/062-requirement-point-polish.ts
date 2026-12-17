import type { Migration } from './types.js';

/**
 * 需求点 AI 润色缓存：仅手动创建文档的需求点支持润色（资深产品经理视角改写描述），
 * 按 AI 功能「缓存优先、手动重新生成才计费」的口径落地。每点一行（UNIQUE），
 * source_hash 覆盖提示词全部输入（需求点字段），任一变化即视为过期并重新生成；
 * prompt_version 递增使历史缓存整体失效。status 与 last_error 供失败诊断，
 * running 行由内存锁串行化后落库，进程重启残留的 running 行由下次写入覆盖。
 */
export const requirementPointPolish: Migration = {
  version: 62,
  name: 'requirement-point-polish',
  up(db) {
    db.prepare(`
      CREATE TABLE IF NOT EXISTS requirement_point_polish (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        requirement_point_id INTEGER NOT NULL UNIQUE REFERENCES requirement_points(id) ON DELETE CASCADE,
        source_hash TEXT NOT NULL,
        prompt_version INTEGER NOT NULL DEFAULT 1,
        content_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'completed',
        last_error TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      )
    `).run();
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_req_point_polish_point ON requirement_point_polish(requirement_point_id, source_hash)`).run();
  },
};
