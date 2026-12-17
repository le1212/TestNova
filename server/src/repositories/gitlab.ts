export * from './gitlabTypes.js';
import type { GitLabPointPathInput, GitLabRepositoryRow, GitLabSyncRunRow, GitLabPushRow } from './gitlabTypes.js';
export * from './gitlabCore.js';
export * from './gitlabRules.js';

/**
 * GitLab 变更回归数据访问：连接/仓库、推送历史、匹配规则、候选评审、回归批次读取、
 * 需求点路径映射、同步运行记录与项目概览。
 * 只包含 SQL 与行映射，不含业务规则与 HTTP 语义；每个函数最后一个参数可注入连接，
 * 便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable, SqlParam } from '../db/async.js';

/* ---------------- 需求点 ↔ 代码路径映射 ---------------- */

export async function listPointPathRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all<Record<string, unknown>>(`
    SELECT m.*, p.title AS point_title, r.name AS repository_name
    FROM requirement_point_paths m
    JOIN requirement_points p ON p.id = m.requirement_point_id
    LEFT JOIN gitlab_repositories r ON r.id = m.repository_id
    WHERE m.project_id = ?
    ORDER BY p.id, m.id
  `, [projectId]);
}

export async function findRequirementPointInProject(
  pointId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(`
    SELECT p.id FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
    WHERE p.id = ? AND r.project_id = ?
  `, [pointId, projectId]);
}

export async function insertPointPath(
  input: GitLabPointPathInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT INTO requirement_point_paths (project_id, requirement_point_id, repository_id, path_glob, keyword, note, created_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [
    input.projectId,
    input.requirementPointId,
    input.repositoryId,
    input.pathGlob,
    input.keyword,
    input.note,
    input.createdByUserId,
  ]);
  return result.lastInsertRowid;
}

export async function findPointPathById(
  pointPathId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, unknown> | undefined> {
  return database.get<Record<string, unknown>>(`SELECT * FROM requirement_point_paths WHERE id = ?`, [pointPathId]);
}

export async function deletePointPath(
  pointPathId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM requirement_point_paths WHERE id = ?`, [pointPathId]);
  return result.changes;
}

/* ---------------- 同步运行记录 / 概览 ---------------- */

export async function listSyncRunRows(
  projectId: number,
  repositoryId: number | null,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabSyncRunRow[]> {
  const conditions = ['r.project_id = ?'];
  const params: SqlParam[] = [projectId];
  if (repositoryId !== null) {
    conditions.push('sr.repository_id = ?');
    params.push(repositoryId);
  }
  return database.all<GitLabSyncRunRow>(`
    SELECT sr.*, r.name AS repository_name, r.path_with_namespace
    FROM gitlab_sync_runs sr
    LEFT JOIN gitlab_repositories r ON r.id = sr.repository_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY sr.id DESC
    LIMIT ?
  `, [...params, limit]);
}

export async function getProjectOverview(
  projectId: number,
  weekAgo: string,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, unknown> | undefined> {
  return database.get<Record<string, unknown>>(`
    SELECT
      (SELECT COUNT(*) FROM gitlab_repositories WHERE project_id = ? AND sync_enabled = 1) AS repositories,
      (SELECT COUNT(*) FROM gitlab_pushes p JOIN gitlab_repositories r ON r.id = p.repository_id WHERE r.project_id = ? AND p.pushed_at >= ?) AS pushes_7d,
      (SELECT COUNT(*) FROM regression_candidates WHERE project_id = ? AND status = 'pending') AS pending_candidates,
      (SELECT COUNT(*) FROM regression_candidates WHERE project_id = ? AND tier = 'must' AND status = 'pending') AS must_pending,
      (SELECT COUNT(*) FROM regression_candidates WHERE project_id = ? AND status = 'accepted') AS accepted_candidates,
      (SELECT COUNT(*) FROM regression_candidates WHERE project_id = ? AND reason_type IN ('ai_impact', 'requirement_chain') AND status = 'accepted') AS ai_accepted,
      (SELECT COUNT(*) FROM regression_candidates WHERE project_id = ? AND reason_type IN ('ai_impact', 'requirement_chain') AND status = 'rejected') AS ai_rejected,
      (SELECT COUNT(*) FROM regression_batches WHERE project_id = ?) AS batches,
      (SELECT MAX(p.pushed_at) FROM gitlab_pushes p JOIN gitlab_repositories r ON r.id = p.repository_id WHERE r.project_id = ?) AS latest_push_at,
      (SELECT MAX(sr.started_at) FROM gitlab_sync_runs sr JOIN gitlab_repositories r ON r.id = sr.repository_id WHERE r.project_id = ?) AS last_sync_at
  `, [projectId, projectId, weekAgo, projectId, projectId, projectId, projectId, projectId, projectId, projectId, projectId]);
}

/* ---------------- 推送同步（services/gitlab/sync.ts） ---------------- */

export interface GitLabRepositorySyncRow extends GitLabRepositoryRow {
  base_url: string;
  token_encrypted: string;
  connection_enabled: number;
  project_name: string;
}

export async function findRepositorySyncContext(
  repositoryId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabRepositorySyncRow | undefined> {
  return database.get<GitLabRepositorySyncRow>(`
    SELECT r.*, c.base_url, c.token_encrypted, c.enabled AS connection_enabled, p.name AS project_name
    FROM gitlab_repositories r
    JOIN gitlab_connections c ON c.id = r.connection_id
    JOIN projects p ON p.id = r.project_id
    WHERE r.id = ?
  `, [repositoryId]);
}

export interface GitLabPushInsertInput {
  repositoryId: number;
  eventKey: string;
  ref: string;
  beforeSha: string | null;
  afterSha: string | null;
  action: string;
  authorName: string;
  authorEmail: string;
  title: string;
  pushedAt: string;
  commitCount: number;
  syncedAt: string;
}

export async function insertPush(
  input: GitLabPushInsertInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT INTO gitlab_pushes
      (repository_id, event_key, ref, before_sha, after_sha, action, author_name, author_email, title, pushed_at, commit_count, files_complete, analysis_status, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending', ?)
  `, [
    input.repositoryId,
    input.eventKey,
    input.ref,
    input.beforeSha,
    input.afterSha,
    input.action,
    input.authorName,
    input.authorEmail,
    input.title,
    input.pushedAt,
    input.commitCount,
    input.syncedAt,
  ]);
  return result.lastInsertRowid;
}

export async function findPushByEventKey(
  repositoryId: number,
  eventKey: string,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabPushRow | undefined> {
  return database.get<GitLabPushRow>(
    `SELECT * FROM gitlab_pushes WHERE repository_id = ? AND event_key = ?`,
    [repositoryId, eventKey],
  );
}

export interface GitLabPushFactsInput {
  pushId: number;
  ref: string;
  beforeSha: string | null;
  afterSha: string | null;
  action: string;
  authorName: string;
  authorEmail: string;
  title: string;
  pushedAt: string;
  commitCount: number;
  filesComplete: boolean;
  syncedAt: string;
}

export async function updatePushFacts(
  input: GitLabPushFactsInput,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    UPDATE gitlab_pushes SET
      ref = ?, before_sha = ?, after_sha = ?, action = ?, author_name = ?, author_email = ?,
      title = ?, pushed_at = ?, commit_count = ?, files_complete = ?, synced_at = ?
    WHERE id = ?
  `, [
    input.ref,
    input.beforeSha,
    input.afterSha,
    input.action,
    input.authorName,
    input.authorEmail,
    input.title,
    input.pushedAt,
    input.commitCount,
    input.filesComplete ? 1 : 0,
    input.syncedAt,
    input.pushId,
  ]);
}

export async function deletePushCommits(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM gitlab_push_commits WHERE push_id = ?`, [pushId]);
}

export async function deletePushFiles(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM gitlab_push_files WHERE push_id = ?`, [pushId]);
}

export interface GitLabCommitUpsertInput {
  repositoryId: number;
  sha: string;
  title: string;
  message: string;
  authorName: string;
  authorEmail: string;
  committedAt: string | null;
}

/** upsert 后按业务键回查 id：避免 RETURNING（MySQL 不支持）与 lastInsertRowid（冲突更新不可靠）。 */
export async function upsertCommitReturningId(
  input: GitLabCommitUpsertInput,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  await database.run(`
    INSERT INTO gitlab_commits (repository_id, sha, title, message, author_name, author_email, committed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(repository_id, sha) DO UPDATE SET
      title = excluded.title, message = excluded.message,
      author_name = excluded.author_name, author_email = excluded.author_email,
      committed_at = excluded.committed_at
  `, [input.repositoryId, input.sha, input.title, input.message, input.authorName, input.authorEmail, input.committedAt]);
  const row = await database.get<{ id: number }>(
    `SELECT id FROM gitlab_commits WHERE repository_id = ? AND sha = ?`,
    [input.repositoryId, input.sha],
  );
  return row?.id ? Number(row.id) : null;
}

export async function insertPushCommitIgnore(
  pushId: number,
  commitId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO gitlab_push_commits (push_id, commit_id) VALUES (?, ?)`,
    [pushId, commitId],
  );
}

export interface GitLabPushFileInput {
  pushId: number;
  path: string;
  oldPath: string;
  changeType: string;
  additions: number;
  deletions: number;
  diffExcerpt: string | null;
  diffComplete: boolean;
}

export async function upsertPushFile(
  input: GitLabPushFileInput,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    INSERT OR REPLACE INTO gitlab_push_files (push_id, path, old_path, change_type, additions, deletions, diff_excerpt, diff_complete)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    input.pushId,
    input.path,
    input.oldPath,
    input.changeType,
    input.additions,
    input.deletions,
    input.diffExcerpt,
    input.diffComplete ? 1 : 0,
  ]);
}

export async function markPushAnalysisPending(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE gitlab_pushes SET analysis_status = 'pending', analysis_error = NULL WHERE id = ?`,
    [pushId],
  );
}

export interface PendingPushRow {
  id: number;
  repository_id: number;
  pushed_at: string;
}

export async function listPendingPushRows(
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<PendingPushRow[]> {
  return database.all<PendingPushRow>(`
    SELECT p.id, p.repository_id, p.pushed_at FROM gitlab_pushes p
    WHERE p.analysis_status = 'pending'
    ORDER BY p.pushed_at DESC, p.id DESC
    LIMIT ?
  `, [limit]);
}

export async function countNewerPushesInAnalysisWindow(
  repositoryId: number,
  excludePushId: number,
  pushedAt: string,
  plusMinutes: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(`
    SELECT COUNT(*) AS n FROM gitlab_pushes newer
    WHERE newer.repository_id = ? AND newer.analysis_status IN ('pending', 'complete')
      AND newer.id != ?
      AND datetime(newer.pushed_at) > datetime(?, ?)
  `, [repositoryId, excludePushId, pushedAt, plusMinutes]);
  return Number(row?.n || 0);
}

export async function updatePushChangeIntent(
  pushId: number,
  changeIntent: string | null,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE gitlab_pushes SET change_intent = ? WHERE id = ?`, [changeIntent, pushId]);
}

export interface GitLabPushAnalysisRow extends GitLabPushRow {
  project_id: number;
  repository_id: number;
}

export async function findPushForAnalysis(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabPushAnalysisRow | undefined> {
  return database.get<GitLabPushAnalysisRow>(`
    SELECT p.*, r.project_id, r.id AS repository_id
    FROM gitlab_pushes p
    JOIN gitlab_repositories r ON r.id = p.repository_id
    WHERE p.id = ?
  `, [pushId]);
}

export async function insertSyncRun(
  repositoryId: number,
  trigger: string,
  startedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT INTO gitlab_sync_runs (repository_id, \`trigger\`, status, started_at)
    VALUES (?, ?, 'running', ?)
  `, [repositoryId, trigger, startedAt]);
  return result.lastInsertRowid;
}

export async function markRepositorySyncRunning(
  repositoryId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE gitlab_repositories SET last_sync_status = 'running', last_error = NULL, last_error_at = NULL WHERE id = ?`,
    [repositoryId],
  );
}

export async function finishRepositorySync(
  input: {
    repositoryId: number;
    syncedAt: string;
    status: string;
    error: string | null;
    errorAt: string | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    UPDATE gitlab_repositories SET
      last_synced_at = ?, last_sync_status = ?, last_error = ?, last_error_at = ?
    WHERE id = ?
  `, [input.syncedAt, input.status, input.error, input.errorAt, input.repositoryId]);
}

export async function markRepositorySyncFailed(
  repositoryId: number,
  error: string,
  errorAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE gitlab_repositories SET last_sync_status = 'failed', last_error = ?, last_error_at = ? WHERE id = ?`,
    [error, errorAt, repositoryId],
  );
}

export interface SyncRunStatsInput {
  runId: number;
  status: string;
  finishedAt: string;
  pushesFound: number;
  pushesCreated: number;
  commitsFound: number;
  filesFound: number;
  candidatesCreated: number;
  error: string | null;
}

export async function finishSyncRun(
  input: SyncRunStatsInput,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    UPDATE gitlab_sync_runs SET
      status = ?, finished_at = ?, pushes_found = ?, pushes_created = ?,
      commits_found = ?, files_found = ?, candidates_created = ?, error = ?
    WHERE id = ?
  `, [
    input.status,
    input.finishedAt,
    input.pushesFound,
    input.pushesCreated,
    input.commitsFound,
    input.filesFound,
    input.candidatesCreated,
    input.error,
    input.runId,
  ]);
}

export async function markSyncRunFailed(
  input: SyncRunStatsInput,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    UPDATE gitlab_sync_runs SET status = 'failed', finished_at = ?, pushes_found = ?, pushes_created = ?,
      commits_found = ?, files_found = ?, candidates_created = ?, error = ? WHERE id = ?
  `, [
    input.finishedAt,
    input.pushesFound,
    input.pushesCreated,
    input.commitsFound,
    input.filesFound,
    input.candidatesCreated,
    input.error,
    input.runId,
  ]);
}

export async function listSyncEnabledRepositories(
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; project_id: number }>> {
  return database.all<{ id: number; project_id: number }>(
    `SELECT id, project_id FROM gitlab_repositories WHERE sync_enabled = 1 ORDER BY id`,
  );
}

export async function prunePushes(
  cutoff: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    DELETE FROM gitlab_pushes
    WHERE pushed_at < ? AND id NOT IN (SELECT push_id FROM regression_batch_pushes)
  `, [cutoff]);
  return result.changes;
}

export async function pruneOrphanCommits(
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM gitlab_commits WHERE id NOT IN (SELECT commit_id FROM gitlab_push_commits)`,
  );
  return result.changes;
}

export async function pruneSyncRuns(
  cutoff: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM gitlab_sync_runs WHERE started_at < ?`, [cutoff]);
  return result.changes;
}

export async function hasPushSyncNotification(
  userId: number,
  title: string,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  const row = await database.get<{ one: number }>(`
    SELECT 1 AS one FROM notifications
    WHERE user_id = ? AND type = 'gitlab_push_synced' AND title = ? AND substr(created_at, 1, 10) = date('now','localtime')
    LIMIT 1
  `, [userId, title]);
  return Boolean(row);
}
