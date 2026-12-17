/** GitLab 仓储行类型。 */
export interface GitLabConnectionRow {
  id: number;
  name: string;
  base_url: string;
  token_encrypted: string;
  enabled: number;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface GitLabConnectionListRow extends GitLabConnectionRow {
  repo_count: number;
}

export interface GitLabRepositoryRow {
  id: number;
  project_id: number;
  connection_id: number;
  gitlab_project_id: number;
  path_with_namespace: string;
  name: string;
  default_branch: string | null;
  branch_patterns: string;
  sync_enabled: number;
  last_synced_at: string | null;
  last_sync_status: string;
  last_error: string | null;
  last_error_at: string | null;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface GitLabRepositoryListRow extends GitLabRepositoryRow {
  connection_name: string;
  base_url: string;
  connection_enabled: number;
  project_name: string;
  push_count?: number;
  pending_candidates?: number;
  latest_push_at?: string | null;
  rule_count?: number;
}

export interface GitLabSyncRunRow {
  id: number;
  repository_id: number | null;
  trigger: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  pushes_found: number;
  pushes_created: number;
  commits_found: number;
  files_found: number;
  candidates_created: number;
  error: string | null;
  repository_name?: string;
  path_with_namespace?: string;
  [key: string]: unknown;
}

export interface GitLabPushRow {
  id: number;
  repository_id: number;
  event_key: string;
  ref: string | null;
  before_sha: string | null;
  after_sha: string | null;
  action: string | null;
  author_name: string | null;
  author_email: string | null;
  title: string | null;
  pushed_at: string;
  commit_count: number;
  files_complete: number;
  analysis_status: string;
  analysis_error: string | null;
  superseded: number;
  synced_at: string;
  [key: string]: unknown;
}

export interface GitLabPushDetailRow extends GitLabPushRow {
  repository_name: string;
  path_with_namespace: string;
  default_branch: string | null;
  project_name: string;
  project_id: number;
}

export interface GitLabPushListRow extends GitLabPushDetailRow {
  file_count: number;
  commit_rows: number;
  candidate_count: number;
  pending_count: number;
  accepted_count: number;
  must_count: number;
}

export interface GitLabPushCandidateRow {
  id: number;
  project_id: number;
  repository_id: number;
  push_id: number;
  case_id: number;
  reason_type: string;
  reasons_json: string;
  score: number;
  status: string;
  tier?: string;
  external_id?: string | null;
  title?: string;
  priority?: string | null;
  case_status?: string | null;
  module_name?: string | null;
  [key: string]: unknown;
}

export interface GitLabRuleRow {
  id: number;
  project_id: number;
  repository_id: number | null;
  rule_type: string;
  pattern: string;
  module_id: number | null;
  include_subtree: number;
  priority: number;
  enabled: number;
  note: string | null;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
  module_name?: string | null;
  repository_name?: string | null;
  [key: string]: unknown;
}

export interface GitLabBatchRow {
  id: number;
  project_id: number;
  version_id: number;
  round_id: number;
  name: string;
  push_count: number;
  case_count: number;
  created_by_user_id: number | null;
  created_at: string;
  version_name?: string;
  round_name?: string;
  round_status?: string;
  phase_type?: string;
  goal?: string | null;
  scope_endpoints?: string | null;
  created_by_name?: string | null;
  [key: string]: unknown;
}

export interface GitLabPushFilter {
  /** null 表示管理员查看全部项目。 */
  projectId: number | null;
  repositoryId: number | null;
  author: string;
  branch: string;
  keyword: string;
  from: string | null;
  to: string | null;
  hasPending: boolean;
}

export interface GitLabRepoTemplateInput {
  projectId: number;
  connectionId: number;
  gitlabProjectId: number;
  pathWithNamespace: string;
  name: string;
  defaultBranch: string | null;
  branchPatternsJson: string;
  syncEnabled: boolean;
  createdByUserId: number;
}

export interface GitLabRuleInput {
  projectId: number;
  repositoryId: number | null;
  ruleType: string;
  pattern: string;
  moduleId: number | null;
  includeSubtree: boolean;
  priority: number;
  enabled: boolean;
  note: string | null;
  createdByUserId: number;
}

export interface GitLabPointPathInput {
  projectId: number;
  requirementPointId: number;
  repositoryId: number | null;
  pathGlob: string;
  keyword: string;
  note: string | null;
  createdByUserId: number;
}

export const REPOSITORY_LIST_SELECT = `
  SELECT r.*, c.name AS connection_name, c.base_url, c.enabled AS connection_enabled, p.name AS project_name,
    (SELECT COUNT(*) FROM gitlab_pushes gp WHERE gp.repository_id = r.id) AS push_count,
    (SELECT COUNT(*) FROM regression_candidates rc WHERE rc.repository_id = r.id AND rc.status = 'pending') AS pending_candidates,
    (SELECT MAX(gp.pushed_at) FROM gitlab_pushes gp WHERE gp.repository_id = r.id) AS latest_push_at,
    (SELECT COUNT(*) FROM regression_rules rr WHERE rr.repository_id = r.id AND rr.enabled = 1) AS rule_count
  FROM gitlab_repositories r
  JOIN gitlab_connections c ON c.id = r.connection_id
  JOIN projects p ON p.id = r.project_id
`;
