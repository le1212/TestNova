/** GitLab Webhook 数据访问：启用连接、仓库定位、推送幂等与待分析计数。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import type { GitLabConnectionRow, GitLabRepositorySyncRow } from './gitlab.js';

export async function listEnabledGitlabConnections(
  database: AsyncQueryable = asyncDb,
): Promise<GitLabConnectionRow[]> {
  return database.all<GitLabConnectionRow>(`SELECT * FROM gitlab_connections WHERE enabled = 1`);
}

export async function findGitlabRepositoryForWebhook(
  connectionId: number,
  gitlabProjectId: number | null,
  projectPath: string | null,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabRepositorySyncRow | undefined> {
  const baseSelect = `
    SELECT r.*, c.base_url, c.token_encrypted, c.enabled AS connection_enabled, p.name AS project_name
    FROM gitlab_repositories r JOIN gitlab_connections c ON c.id = r.connection_id
    JOIN projects p ON p.id = r.project_id
    WHERE c.id = ?`;
  if (gitlabProjectId) {
    const byId = await database.get<GitLabRepositorySyncRow>(
      `${baseSelect} AND r.gitlab_project_id = ?`,
      [connectionId, gitlabProjectId],
    );
    if (byId) return byId;
  }
  if (projectPath) {
    return database.get<GitLabRepositorySyncRow>(
      `${baseSelect} AND r.path_with_namespace = ?`,
      [connectionId, projectPath],
    );
  }
  return undefined;
}

export async function findGitlabPushByAfterSha(
  repositoryId: number,
  afterSha: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM gitlab_pushes WHERE repository_id = ? AND after_sha = ?`,
    [repositoryId, afterSha],
  );
}

export async function countPendingGitlabPushes(
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM gitlab_pushes WHERE analysis_status = 'pending'`,
  );
  return Number(row?.n || 0);
}

export async function listEnabledGitlabConnectionSecretRows(
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; name: string; base_url: string; repo_count: number }>> {
  return database.all(
    `SELECT c.id, c.name, c.base_url, (SELECT COUNT(*) FROM gitlab_repositories r WHERE r.connection_id = c.id) AS repo_count
     FROM gitlab_connections c WHERE c.enabled = 1 ORDER BY c.id`,
  );
}

export async function findEnabledGitlabConnectionBrief(
  connectionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; name: string } | undefined> {
  return database.get<{ id: number; name: string }>(
    `SELECT id, name FROM gitlab_connections WHERE id = ? AND enabled = 1`,
    [connectionId],
  );
}
