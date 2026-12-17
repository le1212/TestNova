import type { Migration } from './types.js';

/**
 * 需求点 ↔ 代码路径映射（回归 v2 召回加权）：
 * 人工维护「需求点 → 代码路径/关键词」先验，AI 影响分析召回时按命中加权，
 * 摆脱纯语义猜。路径支持 glob（复用回归规则校验口径），keyword 为自由词。
 */
export const pointPathMappings: Migration = {
  version: 91,
  name: 'point-path-mappings',
  up(db) {
    db.exec(`
CREATE TABLE IF NOT EXISTS requirement_point_paths (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requirement_point_id INTEGER NOT NULL REFERENCES requirement_points(id) ON DELETE CASCADE,
  repository_id INTEGER REFERENCES gitlab_repositories(id) ON DELETE CASCADE,
  path_glob TEXT NOT NULL DEFAULT '',
  keyword TEXT NOT NULL DEFAULT '',
  note TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  CHECK (length(trim(path_glob)) > 0 OR length(trim(keyword)) > 0)
);
CREATE INDEX IF NOT EXISTS idx_point_paths_project ON requirement_point_paths(project_id, requirement_point_id);
CREATE INDEX IF NOT EXISTS idx_point_paths_point ON requirement_point_paths(requirement_point_id);
`);
  },
};
