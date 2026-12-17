import type { Database } from '../migrationUtils.js';

const SQL = `
-- 旧自动化表族（case_automation_configs / automation_assets / revisions / bindings）不在基线中：
-- 迁移 083 起由场景制表族取代，迁移 085 兜底 DROP。若放回基线，存量库每次启动都会被
-- IF NOT EXISTS 复活空表。历史迁移 021/022/083 的转换段已带「旧表存在」守卫，全新库直接跳过。
CREATE TABLE IF NOT EXISTS automation_environments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  variables TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(project_id, name)
);
CREATE INDEX IF NOT EXISTS idx_automation_env_project ON automation_environments(project_id, name);

-- 自动化测试（场景制）：场景 + 版本 + 用例软链接 + 运行事实。迁移 083 起取代旧资产制。

CREATE TABLE IF NOT EXISTS automation_scenarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL CHECK(format IN ('steps','script','api')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','retired')),
  owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  timeout_ms INTEGER NOT NULL DEFAULT 60000,
  legacy_ref TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_automation_scenarios_project ON automation_scenarios(project_id, format, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS automation_scenario_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scenario_id INTEGER NOT NULL REFERENCES automation_scenarios(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  source TEXT NOT NULL,
  checksum TEXT NOT NULL,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(scenario_id, version_no)
);
CREATE INDEX IF NOT EXISTS idx_automation_scenario_revisions_scenario ON automation_scenario_revisions(scenario_id, version_no DESC);

CREATE TABLE IF NOT EXISTS automation_case_links (
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  scenario_id INTEGER NOT NULL REFERENCES automation_scenarios(id) ON DELETE CASCADE,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY(case_id, scenario_id)
);
CREATE INDEX IF NOT EXISTS idx_automation_case_links_scenario ON automation_case_links(scenario_id);

CREATE TABLE IF NOT EXISTS automation_scenario_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL DEFAULT 'single' CHECK(trigger_type IN ('single','batch')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed','cancelled')),
  continue_on_failure INTEGER NOT NULL DEFAULT 1,
  environment_name TEXT NOT NULL DEFAULT '',
  total_count INTEGER NOT NULL DEFAULT 0,
  passed_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  finished_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_automation_scenario_runs_project ON automation_scenario_runs(project_id, id DESC);

CREATE TABLE IF NOT EXISTS automation_scenario_run_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES automation_scenario_runs(id) ON DELETE CASCADE,
  scenario_id INTEGER REFERENCES automation_scenarios(id) ON DELETE SET NULL,
  revision_id INTEGER REFERENCES automation_scenario_revisions(id) ON DELETE SET NULL,
  format TEXT,
  source_snapshot TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  result TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  log_text TEXT NOT NULL DEFAULT '',
  artifacts TEXT NOT NULL DEFAULT '[]',
  started_at TEXT,
  finished_at TEXT,
  UNIQUE(run_id, scenario_id)
);
CREATE INDEX IF NOT EXISTS idx_automation_scenario_items_run ON automation_scenario_run_items(run_id, id);
CREATE INDEX IF NOT EXISTS idx_automation_scenario_items_scenario ON automation_scenario_run_items(scenario_id, id DESC);

CREATE TABLE IF NOT EXISTS automation_scenario_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_item_id INTEGER NOT NULL REFERENCES automation_scenario_run_items(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  result TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  log_text TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_automation_scenario_attempts_item ON automation_scenario_attempts(run_item_id, attempt_no);

CREATE TABLE IF NOT EXISTS automation_scenario_artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id INTEGER NOT NULL REFERENCES automation_scenario_attempts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('screenshot','trace')),
  stored_name TEXT NOT NULL,
  filename TEXT,
  mime TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_automation_scenario_artifacts_attempt ON automation_scenario_artifacts(attempt_id);

-- 历史事实（迁移 083 前的旧域运行记录，只读保留；exec_records.automation_run_id 仍指向此表）。

CREATE TABLE IF NOT EXISTS automation_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  round_id INTEGER REFERENCES rounds(id) ON DELETE SET NULL,
  trigger_type TEXT NOT NULL DEFAULT 'single' CHECK(trigger_type IN ('single','batch')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed','cancelled')),
  continue_on_failure INTEGER NOT NULL DEFAULT 1,
  total_count INTEGER NOT NULL DEFAULT 0,
  passed_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  finished_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_automation_runs_project ON automation_runs(project_id, id DESC);

CREATE TABLE IF NOT EXISTS automation_run_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  asset_id INTEGER,
  revision_id INTEGER,
  asset_type TEXT,
  source_snapshot TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  result TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  response_data TEXT NOT NULL DEFAULT '{}',
  log_text TEXT NOT NULL DEFAULT '',
  artifacts TEXT NOT NULL DEFAULT '[]',
  started_at TEXT,
  finished_at TEXT,
  UNIQUE(run_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_automation_items_run ON automation_run_items(run_id, id);
`;

export function automationSchema(db: Database): void {
  db.exec(SQL);
}
