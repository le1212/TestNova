
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  code TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS project_endpoints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  endpoint_key TEXT NOT NULL,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(project_id, endpoint_key)
);
CREATE INDEX IF NOT EXISTS idx_project_endpoints_project ON project_endpoints(project_id, sort, id);

CREATE TABLE IF NOT EXISTS business_domains (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  endpoint_id INTEGER REFERENCES project_endpoints(id) ON DELETE SET NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(project_id, name)
);
CREATE INDEX IF NOT EXISTS idx_business_domains_project ON business_domains(project_id, sort, id);

CREATE TABLE IF NOT EXISTS modules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  parent_id INTEGER REFERENCES modules(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  external_id TEXT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  module_id INTEGER REFERENCES modules(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'P2',
  type TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  precondition TEXT,
  steps TEXT NOT NULL DEFAULT '[]',
  expected TEXT,
  author TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  custom TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_cases_project ON cases(project_id);
CREATE INDEX IF NOT EXISTS idx_cases_module ON cases(module_id);
CREATE INDEX IF NOT EXISTS idx_cases_title ON cases(title);

CREATE TABLE IF NOT EXISTS case_insights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  model TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(case_id, content_hash)
);
CREATE INDEX IF NOT EXISTS idx_case_insights_case ON case_insights(case_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_case_insights_project ON case_insights(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS case_ai_optimizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_key TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  case_id INTEGER REFERENCES cases(id) ON DELETE CASCADE,
  input_hash TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  model TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_case_ai_optimizations_lookup ON case_ai_optimizations(project_id, case_id, input_hash, source_hash);

CREATE TABLE IF NOT EXISTS case_insight_users (
  insight_id INTEGER NOT NULL REFERENCES case_insights(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (insight_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_case_insight_users_user ON case_insight_users(user_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  owner TEXT,
  description TEXT,
  plan_start TEXT,
  plan_end TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_versions_project ON versions(project_id);

CREATE TABLE IF NOT EXISTS version_members (
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (version_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_version_members_user ON version_members(user_id, version_id);

CREATE TABLE IF NOT EXISTS version_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(version_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_vc_version ON version_cases(version_id);

CREATE TABLE IF NOT EXISTS version_case_assignments (
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  assignee_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (version_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_version_case_assignments_assignee ON version_case_assignments(version_id, assignee_user_id);

CREATE TABLE IF NOT EXISTS rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_rounds_version ON rounds(version_id);

CREATE TABLE IF NOT EXISTS round_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  snapshot TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(round_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_round_cases_round ON round_cases(round_id, sort, id);

CREATE TABLE IF NOT EXISTS exec_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  version_id INTEGER REFERENCES versions(id) ON DELETE SET NULL,
  round_id INTEGER REFERENCES rounds(id) ON DELETE SET NULL,
  executor TEXT,
  executed_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  result TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  defect_url TEXT,
  snapshot TEXT NOT NULL DEFAULT '{}',
  attachments TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_records_case ON exec_records(case_id);
CREATE INDEX IF NOT EXISTS idx_records_round ON exec_records(round_id);
CREATE INDEX IF NOT EXISTS idx_records_version ON exec_records(version_id);
CREATE INDEX IF NOT EXISTS idx_records_round_case_latest ON exec_records(round_id, case_id, id DESC);

CREATE TABLE IF NOT EXISTS case_automation_configs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL UNIQUE REFERENCES cases(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'api' CHECK(type IN ('api','ui_steps','ui_script')),
  enabled INTEGER NOT NULL DEFAULT 1,
  api_case_id INTEGER REFERENCES api_cases(id) ON DELETE SET NULL,
  ui_steps TEXT NOT NULL DEFAULT '[]',
  script_path TEXT,
  environment TEXT NOT NULL DEFAULT 'test',
  timeout_ms INTEGER NOT NULL DEFAULT 60000,
  variables TEXT NOT NULL DEFAULT '{}',
  assertions TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_case_auto_enabled ON case_automation_configs(enabled, type);

CREATE TABLE IF NOT EXISTS automation_environments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  variables TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(project_id, name)
);
CREATE INDEX IF NOT EXISTS idx_automation_env_project ON automation_environments(project_id, name);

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

/* 内部缺陷管理：缺陷本体与各类业务对象使用明确的关联表连接。 */
CREATE TABLE IF NOT EXISTS defects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  defect_no TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'medium',
  priority TEXT NOT NULL DEFAULT 'P2',
  status TEXT NOT NULL DEFAULT 'new',
  defect_type TEXT NOT NULL DEFAULT 'functional',
  environment TEXT,
  reporter_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assignee_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolver_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolution TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  snapshot TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_defects_project ON defects(project_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_defects_status ON defects(project_id, status, id DESC);
CREATE INDEX IF NOT EXISTS idx_defects_assignee ON defects(assignee_user_id, status);

CREATE TABLE IF NOT EXISTS defect_cases (
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL DEFAULT 'found_by',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (defect_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_defect_cases_case ON defect_cases(case_id, defect_id);

CREATE TABLE IF NOT EXISTS defect_exec_records (
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  exec_record_id INTEGER NOT NULL REFERENCES exec_records(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (defect_id, exec_record_id)
);
CREATE INDEX IF NOT EXISTS idx_defect_exec_records_record ON defect_exec_records(exec_record_id, defect_id);

CREATE TABLE IF NOT EXISTS defect_requirements (
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  requirement_id INTEGER REFERENCES requirements(id) ON DELETE CASCADE,
  requirement_point_id INTEGER REFERENCES requirement_points(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  CHECK (requirement_id IS NOT NULL OR requirement_point_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_defect_requirements_req ON defect_requirements(requirement_id, requirement_point_id);

CREATE TABLE IF NOT EXISTS defect_versions (
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (defect_id, version_id)
);
CREATE INDEX IF NOT EXISTS idx_defect_versions_version ON defect_versions(version_id, defect_id);

CREATE TABLE IF NOT EXISTS defect_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_defect_comments ON defect_comments(defect_id, id);

CREATE TABLE IF NOT EXISTS defect_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_defect_events ON defect_events(defect_id, id DESC);

CREATE TABLE IF NOT EXISTS defect_ai_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  defect_id INTEGER REFERENCES defects(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  suggestion_type TEXT NOT NULL,
  input_snapshot TEXT NOT NULL DEFAULT '{}',
  output_json TEXT NOT NULL DEFAULT '{}',
  model TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  applied_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  applied_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_defect_ai_suggestions ON defect_ai_suggestions(defect_id, id DESC);

CREATE TABLE IF NOT EXISTS defect_shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT,
  password_hash TEXT,
  permission TEXT NOT NULL DEFAULT 'read',
  revoked_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_defect_shares_defect ON defect_shares(defect_id, id DESC);

CREATE TABLE IF NOT EXISTS defect_watchers (
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (defect_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_defect_watchers_user ON defect_watchers(user_id, defect_id);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  defect_id INTEGER REFERENCES defects(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, id DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_defect ON notifications(defect_id, id DESC);

CREATE TABLE IF NOT EXISTS defect_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  defect_type TEXT,
  fields TEXT NOT NULL DEFAULT '{}',
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_defect_templates_project ON defect_templates(project_id, id DESC);

CREATE TABLE IF NOT EXISTS skills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  content TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global',
  project_id INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS skill_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_id INTEGER NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'text/plain',
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(skill_id, path)
);
CREATE INDEX IF NOT EXISTS idx_skill_files_skill ON skill_files(skill_id, path);

CREATE TABLE IF NOT EXISTS mcp_configs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  headers TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS mcp_capabilities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mcp_id INTEGER NOT NULL REFERENCES mcp_configs(id) ON DELETE CASCADE,
  tools_json TEXT NOT NULL DEFAULT '[]',
  prompts_json TEXT NOT NULL DEFAULT '[]',
  resources_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'unknown',
  error TEXT,
  refreshed_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(mcp_id)
);

CREATE TABLE IF NOT EXISTS filter_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  filters TEXT NOT NULL DEFAULT '{}',
  scope TEXT NOT NULL DEFAULT 'private',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS ai_memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER,
  owner_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_ai_memory_project ON ai_memory(project_id, id);

CREATE TABLE IF NOT EXISTS ai_todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER,
  owner_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS ai_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  owner_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_by TEXT,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  output TEXT NOT NULL DEFAULT '',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_project ON ai_tasks(project_id, id);

CREATE TABLE IF NOT EXISTS ai_work_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by TEXT,
  title TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  artifact_summary TEXT,
  artifact_data TEXT NOT NULL DEFAULT '{}',
  memory_summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_work_tasks_project ON ai_work_tasks(project_id, id DESC);

CREATE TABLE IF NOT EXISTS ai_work_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES ai_work_tasks(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  tool_calls TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_ai_work_messages_task ON ai_work_messages(task_id, id);

CREATE TABLE IF NOT EXISTS api_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'GET',
  url TEXT NOT NULL,
  headers TEXT NOT NULL DEFAULT '[]',
  body TEXT NOT NULL DEFAULT '',
  body_type TEXT NOT NULL DEFAULT 'none',
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_api_cases_project ON api_cases(project_id);

CREATE TABLE IF NOT EXISTS api_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  case_id INTEGER REFERENCES api_cases(id) ON DELETE SET NULL,
  name TEXT,
  method TEXT NOT NULL,
  url TEXT NOT NULL,
  status INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  response_size INTEGER NOT NULL DEFAULT 0,
  response_preview TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_api_history_project ON api_history(project_id, id);

CREATE TABLE IF NOT EXISTS requirements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  version TEXT,
  description TEXT,
  source_file TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_req_project ON requirements(project_id);

CREATE TABLE IF NOT EXISTS requirement_points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  priority TEXT NOT NULL DEFAULT 'P2',
  category TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_req_points ON requirement_points(requirement_id);

CREATE TABLE IF NOT EXISTS requirement_point_ai_analysis (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  requirement_point_id INTEGER NOT NULL UNIQUE REFERENCES requirement_points(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  analysis_type TEXT NOT NULL DEFAULT 'requirement_point_analysis',
  category TEXT NOT NULL DEFAULT 'ai_requirement_point',
  schema_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'completed',
  source_hash TEXT NOT NULL,
  content_json TEXT NOT NULL,
  last_error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  locked_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_req_point_ai_project ON requirement_point_ai_analysis(project_id, requirement_id, requirement_point_id);
CREATE INDEX IF NOT EXISTS idx_req_point_ai_hash ON requirement_point_ai_analysis(requirement_point_id, source_hash);

CREATE TABLE IF NOT EXISTS req_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  point_id INTEGER NOT NULL REFERENCES requirement_points(id) ON DELETE CASCADE,
  author TEXT,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_req_comments ON req_comments(point_id);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_id INTEGER REFERENCES versions(id) ON DELETE SET NULL,
  round_id INTEGER REFERENCES rounds(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  summary TEXT,
  content TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_reports_project ON reports(project_id, updated_at);

CREATE TABLE IF NOT EXISTS test_points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  requirement_id INTEGER REFERENCES requirements(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT,
  detail TEXT,
  source TEXT NOT NULL DEFAULT 'ai',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_test_points ON test_points(project_id, requirement_id);

/* AI RAG 持久化索引：文本块与向量分离，便于增量重建和模型切换 */
CREATE TABLE IF NOT EXISTS ai_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  source_id INTEGER,
  source_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  chunk_index INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  embedding TEXT,
  embedding_model TEXT,
  embedding_status TEXT NOT NULL DEFAULT 'pending',
  embedding_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_ai_chunks_project ON ai_chunks(project_id, source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_ai_chunks_status ON ai_chunks(embedding_status, id);
CREATE INDEX IF NOT EXISTS idx_ai_chunks_lookup ON ai_chunks(project_id, source_type, source_id, chunk_index);

CREATE TABLE IF NOT EXISTS ai_vector_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued',
  total INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_vector_jobs_project ON ai_vector_jobs(project_id, id);
