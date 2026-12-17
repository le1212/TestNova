/** GitLab 连接、仓库、推送历史与候选评审数据访问。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable, SqlParam } from '../db/async.js';
import { REPOSITORY_LIST_SELECT, type GitLabConnectionListRow, type GitLabConnectionRow, type GitLabPushCandidateRow, type GitLabPushDetailRow, type GitLabPushFilter, type GitLabPushListRow, type GitLabRepositoryListRow, type GitLabRepositoryRow, type GitLabSyncRunRow, type GitLabRepoTemplateInput } from './gitlabTypes.js';

/* ---------------- 连接 ---------------- */

export async function listConnectionRows(
  database: AsyncQueryable = asyncDb,
): Promise<GitLabConnectionListRow[]> {
  return database.all<GitLabConnectionListRow>(`
    SELECT c.*, (SELECT COUNT(*) FROM gitlab_repositories r WHERE r.connection_id = c.id) AS repo_count
    FROM gitlab_connections c ORDER BY c.id
  `);
}

export async function findConnectionByBaseUrl(
  baseUrl: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(`SELECT id FROM gitlab_connections WHERE base_url = ?`, [baseUrl]);
}

export async function findConnectionByBaseUrlExcluding(
  baseUrl: string,
  excludedId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM gitlab_connections WHERE base_url = ? AND id <> ?`,
    [baseUrl, excludedId],
  );
}

export async function findConnectionById(
  connectionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabConnectionRow | undefined> {
  return database.get<GitLabConnectionRow>(`SELECT * FROM gitlab_connections WHERE id = ?`, [connectionId]);
}

export async function insertConnection(
  input: { name: string; baseUrl: string; tokenEncrypted: string; createdByUserId: number },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT INTO gitlab_connections (name, base_url, token_encrypted, enabled, created_by_user_id)
    VALUES (?, ?, ?, 1, ?)
  `, [input.name, input.baseUrl, input.tokenEncrypted, input.createdByUserId]);
  return result.lastInsertRowid;
}

export async function updateConnection(
  connectionId: number,
  input: { name: string; baseUrl: string; tokenEncrypted: string; enabled: boolean },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE gitlab_connections SET name = ?, base_url = ?, token_encrypted = ?, enabled = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
    [input.name, input.baseUrl, input.tokenEncrypted, input.enabled ? 1 : 0, connectionId],
  );
  return result.changes;
}

export async function countRepositoriesByConnectionId(
  connectionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM gitlab_repositories WHERE connection_id = ?`,
    [connectionId],
  );
  return Number(row?.n || 0);
}

export async function deleteConnection(
  connectionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM gitlab_connections WHERE id = ?`, [connectionId]);
  return result.changes;
}

/* ---------------- 仓库 ---------------- */

export async function listRepositoryRows(
  all: boolean,
  projectId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabRepositoryListRow[]> {
  if (all) {
    return database.all<GitLabRepositoryListRow>(`${REPOSITORY_LIST_SELECT} WHERE 1=1 ORDER BY r.id`);
  }
  return database.all<GitLabRepositoryListRow>(`${REPOSITORY_LIST_SELECT} WHERE r.project_id = ? ORDER BY r.id`, [projectId]);
}

export async function findRepositoryListRowById(
  repositoryId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabRepositoryListRow | undefined> {
  return database.get<GitLabRepositoryListRow>(`
    SELECT r.*, c.name AS connection_name, c.base_url, c.enabled AS connection_enabled, p.name AS project_name
    FROM gitlab_repositories r
    JOIN gitlab_connections c ON c.id = r.connection_id
    JOIN projects p ON p.id = r.project_id
    WHERE r.id = ?
  `, [repositoryId]);
}

export async function findRepositoryById(
  repositoryId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabRepositoryRow | undefined> {
  return database.get<GitLabRepositoryRow>(`SELECT * FROM gitlab_repositories WHERE id = ?`, [repositoryId]);
}

export async function findRepositoryProjectId(
  repositoryId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return database.get<{ project_id: number }>(
    `SELECT project_id FROM gitlab_repositories WHERE id = ?`,
    [repositoryId],
  );
}

export async function findRepositoryByConnectionAndProject(
  connectionId: number,
  gitlabProjectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM gitlab_repositories WHERE connection_id = ? AND gitlab_project_id = ?`,
    [connectionId, gitlabProjectId],
  );
}

export async function insertRepository(
  input: GitLabRepoTemplateInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT INTO gitlab_repositories
      (project_id, connection_id, gitlab_project_id, path_with_namespace, name, default_branch, branch_patterns, sync_enabled, created_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    input.projectId,
    input.connectionId,
    input.gitlabProjectId,
    input.pathWithNamespace,
    input.name,
    input.defaultBranch,
    input.branchPatternsJson,
    input.syncEnabled ? 1 : 0,
    input.createdByUserId,
  ]);
  return result.lastInsertRowid;
}

export async function updateRepository(
  repositoryId: number,
  input: { name: string; branchPatternsJson: string; syncEnabled: boolean },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE gitlab_repositories SET name = ?, branch_patterns = ?, sync_enabled = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
    [input.name, input.branchPatternsJson, input.syncEnabled ? 1 : 0, repositoryId],
  );
  return result.changes;
}

export async function deleteRepository(
  repositoryId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM gitlab_repositories WHERE id = ?`, [repositoryId]);
  return result.changes;
}

export async function listSyncEnabledRepositoryIds(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ id: number }>(
    `SELECT id FROM gitlab_repositories WHERE project_id = ? AND sync_enabled = 1 ORDER BY id`,
    [projectId],
  );
  return rows.map((row) => Number(row.id));
}

export async function findLatestSyncRun(
  repositoryId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabSyncRunRow | undefined> {
  return database.get<GitLabSyncRunRow>(
    `SELECT * FROM gitlab_sync_runs WHERE repository_id = ? ORDER BY id DESC LIMIT 1`,
    [repositoryId],
  );
}

export async function countRepositoryStatus(
  repositoryId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ pushes: number; pending_candidates: number; failed_analysis: number }> {
  const row = await database.get<{ pushes: number; pending_candidates: number; failed_analysis: number }>(`
    SELECT
      (SELECT COUNT(*) FROM gitlab_pushes WHERE repository_id = ?) AS pushes,
      (SELECT COUNT(*) FROM regression_candidates WHERE repository_id = ? AND status = 'pending') AS pending_candidates,
      (SELECT COUNT(*) FROM gitlab_pushes WHERE repository_id = ? AND analysis_status = 'failed') AS failed_analysis
  `, [repositoryId, repositoryId, repositoryId]);
  return {
    pushes: Number(row?.pushes || 0),
    pending_candidates: Number(row?.pending_candidates || 0),
    failed_analysis: Number(row?.failed_analysis || 0),
  };
}

/* ---------------- 推送历史 ---------------- */

export async function listPushPage(
  filter: GitLabPushFilter,
  page: number,
  pageSize: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; rows: GitLabPushListRow[] }> {
  const conditions: string[] = ['1=1'];
  const params: SqlParam[] = [];
  if (filter.projectId !== null) {
    conditions.push('r.project_id = ?');
    params.push(filter.projectId);
  }
  if (filter.repositoryId !== null) {
    conditions.push('p.repository_id = ?');
    params.push(filter.repositoryId);
  }
  if (filter.author) {
    conditions.push('p.author_name LIKE ?');
    params.push(`%${filter.author}%`);
  }
  if (filter.branch) {
    conditions.push('p.ref LIKE ?');
    params.push(`%${filter.branch}%`);
  }
  if (filter.keyword) {
    conditions.push(`(p.title LIKE ? OR p.author_name LIKE ? OR EXISTS (
      SELECT 1 FROM gitlab_push_commits pc JOIN gitlab_commits gc ON gc.id = pc.commit_id
      WHERE pc.push_id = p.id AND (gc.title LIKE ? OR gc.message LIKE ?)
    ))`);
    const like = `%${filter.keyword}%`;
    params.push(like, like, like, like);
  }
  if (filter.from) {
    conditions.push('p.pushed_at >= ?');
    params.push(filter.from);
  }
  if (filter.to) {
    conditions.push('p.pushed_at <= ?');
    params.push(filter.to);
  }
  if (filter.hasPending) {
    conditions.push(`EXISTS (SELECT 1 FROM regression_candidates rc WHERE rc.push_id = p.id AND rc.status = 'pending')`);
  }
  const where = conditions.join(' AND ');
  const totalRow = await database.get<{ n: number }>(`
    SELECT COUNT(*) AS n FROM gitlab_pushes p
    JOIN gitlab_repositories r ON r.id = p.repository_id
    WHERE ${where}
  `, params);
  const rows = await database.all<GitLabPushListRow>(`
    SELECT p.*, r.name AS repository_name, r.path_with_namespace, pr.name AS project_name,
      (SELECT COUNT(*) FROM gitlab_push_files f WHERE f.push_id = p.id) AS file_count,
      (SELECT COUNT(*) FROM gitlab_push_commits pc WHERE pc.push_id = p.id) AS commit_rows,
      (SELECT COUNT(*) FROM regression_candidates rc WHERE rc.push_id = p.id) AS candidate_count,
      (SELECT COUNT(*) FROM regression_candidates rc WHERE rc.push_id = p.id AND rc.status = 'pending') AS pending_count,
      (SELECT COUNT(*) FROM regression_candidates rc WHERE rc.push_id = p.id AND rc.status = 'accepted') AS accepted_count,
      (SELECT COUNT(*) FROM regression_candidates rc WHERE rc.push_id = p.id AND rc.tier = 'must') AS must_count
    FROM gitlab_pushes p
    JOIN gitlab_repositories r ON r.id = p.repository_id
    JOIN projects pr ON pr.id = r.project_id
    WHERE ${where}
    ORDER BY p.pushed_at DESC, p.id DESC
    LIMIT ? OFFSET ?
  `, [...params, pageSize, (page - 1) * pageSize]);
  return { total: Number(totalRow?.n || 0), rows };
}

export async function findPushDetail(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabPushDetailRow | undefined> {
  return database.get<GitLabPushDetailRow>(`
    SELECT p.*, r.name AS repository_name, r.path_with_namespace, r.default_branch, pr.name AS project_name, r.project_id
    FROM gitlab_pushes p
    JOIN gitlab_repositories r ON r.id = p.repository_id
    JOIN projects pr ON pr.id = r.project_id
    WHERE p.id = ?
  `, [pushId]);
}

export async function listPushCommits(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all<Record<string, unknown>>(`
    SELECT c.* FROM gitlab_push_commits pc
    JOIN gitlab_commits c ON c.id = pc.commit_id
    WHERE pc.push_id = ?
    ORDER BY c.committed_at, c.id
  `, [pushId]);
}

export async function listPushFiles(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all<Record<string, unknown>>(
    `SELECT * FROM gitlab_push_files WHERE push_id = ? ORDER BY path`,
    [pushId],
  );
}

export async function listPushCandidates(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabPushCandidateRow[]> {
  return database.all<GitLabPushCandidateRow>(`
    SELECT rc.*, c.external_id, c.title, c.priority, c.status AS case_status,
      COALESCE(m3.name, m2.name, m1.name) AS module_name
    FROM regression_candidates rc
    JOIN cases c ON c.id = rc.case_id
    LEFT JOIN modules m1 ON m1.id = c.module_id
    LEFT JOIN modules m2 ON m2.id = m1.parent_id
    LEFT JOIN modules m3 ON m3.id = m2.parent_id
    WHERE rc.push_id = ?
    ORDER BY rc.score DESC, CASE c.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END, c.id
  `, [pushId]);
}

export async function findPushProject(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; project_id: number } | undefined> {
  return database.get<{ id: number; project_id: number }>(`
    SELECT p.id, r.project_id FROM gitlab_pushes p
    JOIN gitlab_repositories r ON r.id = p.repository_id
    WHERE p.id = ?
  `, [pushId]);
}

export async function listValidPushIds(
  projectId: number,
  pushIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  if (!pushIds.length) return [];
  const rows = await database.all<{ id: number }>(`
    SELECT p.id FROM gitlab_pushes p
    JOIN gitlab_repositories r ON r.id = p.repository_id
    WHERE r.project_id = ? AND p.id IN (${pushIds.map(() => '?').join(',')})
  `, [projectId, ...pushIds]);
  return rows.map((row) => Number(row.id));
}

export async function listPushesWithProject(
  pushIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; project_id: number }>> {
  if (!pushIds.length) return [];
  return database.all<{ id: number; project_id: number }>(`
    SELECT p.id, r.project_id FROM gitlab_pushes p
    JOIN gitlab_repositories r ON r.id = p.repository_id
    WHERE p.id IN (${pushIds.map(() => '?').join(',')})
  `, pushIds);
}

export async function updatePushAnalysis(
  pushId: number,
  status: 'complete' | 'failed',
  error: string | null,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE gitlab_pushes SET analysis_status = ?, analysis_error = ? WHERE id = ?`,
    [status, error, pushId],
  );
  return result.changes;
}

/* ---------------- 候选评审 ---------------- */

export async function findCandidateWithProject(
  candidateId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; project_id: number } | undefined> {
  return database.get<{ id: number; project_id: number }>(`
    SELECT rc.id, r.project_id FROM regression_candidates rc
    JOIN gitlab_repositories r ON r.id = rc.repository_id
    WHERE rc.id = ?
  `, [candidateId]);
}

export async function listCandidatesWithProject(
  candidateIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; project_id: number }>> {
  if (!candidateIds.length) return [];
  return database.all<{ id: number; project_id: number }>(`
    SELECT rc.id, r.project_id FROM regression_candidates rc
    JOIN gitlab_repositories r ON r.id = rc.repository_id
    WHERE rc.id IN (${candidateIds.map(() => '?').join(',')})
  `, candidateIds);
}

export async function updateCandidateStatus(
  candidateId: number,
  status: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE regression_candidates SET status = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
    [status, candidateId],
  );
  return result.changes;
}
