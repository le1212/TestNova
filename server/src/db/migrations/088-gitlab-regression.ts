import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * GitLab 变更回归：
 * - 连接/仓库：一个 GitLab 实例可接多个仓库，仓库归属一个测试项目（TCM project）。
 * - 推送/提交/变更文件：每日增量同步的事实表；文件只存路径与增删行数，不存完整 diff。
 * - 匹配规则/候选：推送 → 回归用例的确定性映射与人工评审结果。
 * - 回归批次：把选定用例固化成执行轮次；轮次新增 scope_source 区分
 *   「版本用例集轮次」与「代码变更回归轮次」，避免回归范围被版本用例集同步逻辑误删。
 */
export const gitlabRegression: Migration = {
  version: 88,
  name: 'gitlab-regression',
  up(db) {
    ensureColumns(db, 'rounds', [
      { name: 'scope_source', definition: "TEXT NOT NULL DEFAULT 'version'" },
    ]);

    db.exec(`
CREATE TABLE IF NOT EXISTS gitlab_connections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  token_encrypted TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gitlab_connections_base_url ON gitlab_connections(base_url);

CREATE TABLE IF NOT EXISTS gitlab_repositories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  connection_id INTEGER NOT NULL REFERENCES gitlab_connections(id) ON DELETE CASCADE,
  gitlab_project_id INTEGER NOT NULL,
  path_with_namespace TEXT NOT NULL,
  name TEXT NOT NULL,
  default_branch TEXT,
  branch_patterns TEXT NOT NULL DEFAULT '[]',
  sync_enabled INTEGER NOT NULL DEFAULT 1,
  last_synced_at TEXT,
  last_sync_status TEXT NOT NULL DEFAULT 'idle',
  last_error TEXT,
  last_error_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(connection_id, gitlab_project_id)
);
CREATE INDEX IF NOT EXISTS idx_gitlab_repositories_project ON gitlab_repositories(project_id, sync_enabled);

CREATE TABLE IF NOT EXISTS gitlab_pushes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repository_id INTEGER NOT NULL REFERENCES gitlab_repositories(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL,
  ref TEXT,
  before_sha TEXT,
  after_sha TEXT,
  action TEXT,
  author_name TEXT,
  author_email TEXT,
  title TEXT,
  pushed_at TEXT NOT NULL,
  commit_count INTEGER NOT NULL DEFAULT 0,
  files_complete INTEGER NOT NULL DEFAULT 1,
  analysis_status TEXT NOT NULL DEFAULT 'pending',
  analysis_error TEXT,
  superseded INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(repository_id, event_key)
);
CREATE INDEX IF NOT EXISTS idx_gitlab_pushes_repo_time ON gitlab_pushes(repository_id, pushed_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_gitlab_pushes_time ON gitlab_pushes(pushed_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_gitlab_pushes_after ON gitlab_pushes(after_sha);

CREATE TABLE IF NOT EXISTS gitlab_commits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repository_id INTEGER NOT NULL REFERENCES gitlab_repositories(id) ON DELETE CASCADE,
  sha TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  author_name TEXT,
  author_email TEXT,
  committed_at TEXT,
  UNIQUE(repository_id, sha)
);
CREATE INDEX IF NOT EXISTS idx_gitlab_commits_sha ON gitlab_commits(repository_id, sha);

CREATE TABLE IF NOT EXISTS gitlab_push_commits (
  push_id INTEGER NOT NULL REFERENCES gitlab_pushes(id) ON DELETE CASCADE,
  commit_id INTEGER NOT NULL REFERENCES gitlab_commits(id) ON DELETE CASCADE,
  PRIMARY KEY (push_id, commit_id)
);
CREATE INDEX IF NOT EXISTS idx_gitlab_push_commits_commit ON gitlab_push_commits(commit_id);

CREATE TABLE IF NOT EXISTS gitlab_push_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  push_id INTEGER NOT NULL REFERENCES gitlab_pushes(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  old_path TEXT,
  change_type TEXT NOT NULL DEFAULT 'modified',
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  UNIQUE(push_id, path)
);
CREATE INDEX IF NOT EXISTS idx_gitlab_push_files_path ON gitlab_push_files(push_id, path);

CREATE TABLE IF NOT EXISTS regression_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_id INTEGER REFERENCES gitlab_repositories(id) ON DELETE CASCADE,
  rule_type TEXT NOT NULL,
  pattern TEXT NOT NULL,
  module_id INTEGER REFERENCES modules(id) ON DELETE CASCADE,
  include_subtree INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 100,
  enabled INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_regression_rules_project ON regression_rules(project_id, enabled, priority);

CREATE TABLE IF NOT EXISTS regression_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_id INTEGER NOT NULL REFERENCES gitlab_repositories(id) ON DELETE CASCADE,
  push_id INTEGER NOT NULL REFERENCES gitlab_pushes(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  reason_type TEXT NOT NULL DEFAULT 'path_rule',
  reasons_json TEXT NOT NULL DEFAULT '[]',
  score REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(push_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_regression_candidates_push ON regression_candidates(push_id, status);
CREATE INDEX IF NOT EXISTS idx_regression_candidates_project ON regression_candidates(project_id, status, id DESC);

CREATE TABLE IF NOT EXISTS regression_settings (
  project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  core_baseline_enabled INTEGER NOT NULL DEFAULT 1,
  core_baseline_max INTEGER NOT NULL DEFAULT 30,
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS regression_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  push_count INTEGER NOT NULL DEFAULT 0,
  case_count INTEGER NOT NULL DEFAULT 0,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_regression_batches_project ON regression_batches(project_id, id DESC);

CREATE TABLE IF NOT EXISTS regression_batch_pushes (
  batch_id INTEGER NOT NULL REFERENCES regression_batches(id) ON DELETE CASCADE,
  push_id INTEGER NOT NULL REFERENCES gitlab_pushes(id) ON DELETE CASCADE,
  PRIMARY KEY (batch_id, push_id)
);

CREATE TABLE IF NOT EXISTS regression_batch_cases (
  batch_id INTEGER NOT NULL REFERENCES regression_batches(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  reason_type TEXT NOT NULL DEFAULT 'manual',
  reason TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (batch_id, case_id)
);

CREATE TABLE IF NOT EXISTS gitlab_sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repository_id INTEGER REFERENCES gitlab_repositories(id) ON DELETE CASCADE,
  trigger TEXT NOT NULL DEFAULT 'auto',
  status TEXT NOT NULL DEFAULT 'running',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  pushes_found INTEGER NOT NULL DEFAULT 0,
  pushes_created INTEGER NOT NULL DEFAULT 0,
  commits_found INTEGER NOT NULL DEFAULT 0,
  files_found INTEGER NOT NULL DEFAULT 0,
  candidates_created INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_gitlab_sync_runs_repo ON gitlab_sync_runs(repository_id, id DESC);
`);
  },
};
