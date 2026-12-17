/**
 * GitLab 推送同步：
 * - 按仓库增量拉取 pushed 事件，写入推送/提交/变更文件事实；
 * - 推送入库后标记待分析，AI 语义匹配（RAG 召回 + LLM 精排）由 analyzePendingPushes 统一执行；
 * - 单仓库失败隔离、每次同步留痕、每日调度持久化，重启后不会无限顺延。
 */

import { asyncDb } from '../../db.js';
import { createNotifications } from '../../modules/notifications/public.js';
import type { AsyncDatabase, AsyncQueryable } from '../../db/async.js';
import { getSecretBox } from '../../lib/secretBox.js';
import {
  createGitLabClient,
  type GitLabClient,
  type GitLabEvent,
  type GitLabPushData,
} from './client.js';
import { listBaselineCases } from '../regression/baseline.js';
import { insertRoundWithCases } from '../../modules/execution/public.js';
import { runCapability } from '../../ai/capabilities/index.js';
import * as gitlabRepo from '../../repositories/gitlab.js';
import * as regressionRepo from '../../repositories/regression.js';
import { findProjectById } from '../../modules/projects/index.js';

async function repoRow(database: AsyncQueryable, repositoryId: number): Promise<any> {
  return await gitlabRepo.findRepositorySyncContext(repositoryId, database);
}
import { GitLabSyncBusyError, runningRepositories, clampInteger, readSetting, writeSetting, getGitLabSyncSettings, getProjectRegressionSettings, pruneGitLabData, saveGitLabSyncSettings, saveProjectRegressionSettings, type GitLabSyncSettings, type ProjectRegressionSettings, type SyncRepositoryOptions, type SyncRepositoryResult } from './syncSettings.js';
import { addDays, branchAllowed, datePart, dedupeFiles, isPushEvent, isZeroSha, normalizeCommit, normalizeDiff, normalizeRef, nowIso, parseBranchPatterns, pushEventKey, toIso } from './syncModel.js';
import { buildCapabilityContext } from '../../modules/ai/index.js';

export { parseBranchPatterns } from './syncModel.js';
export { GitLabSyncBusyError, getGitLabSyncSettings, getProjectRegressionSettings, pruneGitLabData, saveGitLabSyncSettings, saveProjectRegressionSettings, type GitLabSyncSettings, type ProjectRegressionSettings, type SyncRepositoryOptions, type SyncRepositoryResult } from './syncSettings.js';

const EVENT_PAGE_SIZE = 100;
const MAX_EVENT_PAGES = 20;
const MAX_COMMITS_PER_PUSH = 50;
const MAX_DIFF_COMMITS = 20;

interface IngestPushInput {
  database: AsyncDatabase;
  client: GitLabClient;
  repository: any;
  event: GitLabEvent;
  stats: { pushes_found: number; pushes_created: number; commits_found: number; files_found: number; candidates_created: number };
  errors: string[];
}

export async function ingestPushEvent(input: IngestPushInput): Promise<void> {
  const { database, client, repository, event, stats, errors } = input;
  const push = event.push_data || {};
  const ref = normalizeRef(push.ref);
  const pushedAt = toIso(event.created_at) || nowIso();
  const eventKey = pushEventKey(event);
  const action = String(push.action || 'updated');
  const existing = await gitlabRepo.findPushByEventKey(repository.id, eventKey, database);
  let pushId: number;
  if (existing) {
    pushId = Number(existing.id);
    if (existing.files_complete && existing.analysis_status === 'complete') return;
  } else {
    pushId = await gitlabRepo.insertPush({
      repositoryId: repository.id,
      eventKey,
      ref,
      beforeSha: push.commit_from || null,
      afterSha: push.commit_to || null,
      action,
      authorName: String(event.author?.name || '').slice(0, 200),
      authorEmail: String(event.author?.email || '').slice(0, 200),
      title: String(push.commit_title || event.target_title || '').slice(0, 500),
      pushedAt,
      commitCount: Number(push.commit_count || 0),
      syncedAt: nowIso(),
    }, database);
    stats.pushes_created++;
  }

  let commits: ReturnType<typeof normalizeCommit>[] = [];
  let files: NonNullable<ReturnType<typeof normalizeDiff>>[] = [];
  let filesComplete = true;
  let compareSucceeded = false;

  if (action !== 'removed') {
    const beforeSha = push.commit_from || null;
    const afterSha = push.commit_to || null;
    if (!isZeroSha(beforeSha) && !isZeroSha(afterSha) && beforeSha !== afterSha) {
      try {
        const compare = await client.compare(repository.gitlab_project_id, String(beforeSha), String(afterSha));
        compareSucceeded = true;
        commits = (compare.commits || []).map(normalizeCommit).filter((commit) => Boolean(commit.sha));
        if (commits.length > MAX_COMMITS_PER_PUSH) {
          commits = commits.slice(0, MAX_COMMITS_PER_PUSH);
          filesComplete = false;
        }
        files = (compare.diffs || []).map(normalizeDiff).filter((file): file is NonNullable<typeof file> => Boolean(file));
        filesComplete = filesComplete && !compare.compare_timeout && !files.some((file) => file.incomplete);
        if (files.length === 0 && commits.length > 0 && compare.compare_timeout) filesComplete = false;
      } catch (error) {
        errors.push(`推送 ${eventKey} 的 compare 失败，改用提交接口补全：${error instanceof Error ? error.message : error}`);
        filesComplete = false;
      }
    }

    // compare 不可用（新分支/超时/force push）时，回退到按提交拉取 diff。
    if (!compareSucceeded && (!commits.length || !files.length)) {
      const pushedDate = new Date(pushedAt);
      try {
        const listed = await client.listCommits(repository.gitlab_project_id, {
          refName: ref || repository.default_branch || '',
          since: addDays(pushedDate, -1).toISOString(),
          until: addDays(pushedDate, 1).toISOString(),
          perPage: 100,
          page: 1,
        });
        const selected = listed.slice(0, MAX_COMMITS_PER_PUSH).map(normalizeCommit).filter((commit) => Boolean(commit.sha));
        if (selected.length) commits = selected;
        if (listed.length > MAX_COMMITS_PER_PUSH) filesComplete = false;
        if (!files.length) {
          const collected: NonNullable<ReturnType<typeof normalizeDiff>>[] = [];
          for (const commit of commits.slice(0, MAX_DIFF_COMMITS)) {
            try {
              const diffs = await client.commitDiff(repository.gitlab_project_id, commit.sha);
              for (const item of diffs) {
                const normalized = normalizeDiff(item);
                if (normalized) collected.push(normalized);
              }
            } catch (error) {
              filesComplete = false;
              errors.push(`提交 ${commit.sha.slice(0, 8)} 的文件明细获取失败：${error instanceof Error ? error.message : error}`);
            }
          }
          files = collected;
        }
      } catch (error) {
        filesComplete = false;
        errors.push(`推送 ${eventKey} 的提交列表获取失败：${error instanceof Error ? error.message : error}`);
      }
    }
  }

  const deduped = dedupeFiles(files);
  files = deduped.files;
  if (deduped.truncated) filesComplete = false;

  await database.tx(async (tx) => {
    await gitlabRepo.updatePushFacts({
      pushId,
      ref,
      beforeSha: push.commit_from || null,
      afterSha: push.commit_to || null,
      action,
      authorName: String(event.author?.name || '').slice(0, 200),
      authorEmail: String(event.author?.email || '').slice(0, 200),
      title: String(push.commit_title || event.target_title || '').slice(0, 500),
      pushedAt,
      commitCount: Number(push.commit_count || commits.length || 0),
      filesComplete,
      syncedAt: nowIso(),
    }, tx);
    await gitlabRepo.deletePushCommits(pushId, tx);
    await gitlabRepo.deletePushFiles(pushId, tx);
    for (const commit of commits) {
      // RETURNING 为 SQLite 方言：阶段 2 切 MySQL 时改为 upsert 后按业务键回查
      const commitId = await gitlabRepo.upsertCommitReturningId({
        repositoryId: repository.id,
        sha: commit.sha,
        title: commit.title,
        message: commit.message,
        authorName: commit.author_name,
        authorEmail: commit.author_email,
        committedAt: commit.committed_at,
      }, tx);
      if (commitId) {
        await gitlabRepo.insertPushCommitIgnore(pushId, commitId, tx);
      }
    }
    for (const file of files) {
      await gitlabRepo.upsertPushFile({
        pushId,
        path: file.path,
        oldPath: file.old_path,
        changeType: file.change_type,
        additions: file.additions,
        deletions: file.deletions,
        diffExcerpt: file.excerpt,
        diffComplete: file.complete,
      }, tx);
    }
  });

  stats.commits_found += commits.length;
  stats.files_found += files.length;

  try {
    // AI 语义匹配（RAG 召回 + LLM 精排）是异步流程；推送同步内只标记待分析，
    // 由「批量分析 / 每日同步后置分析」统一执行，避免同步被模型时延拖住。
    await gitlabRepo.markPushAnalysisPending(pushId, database);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await gitlabRepo.updatePushAnalysis(pushId, 'failed', message.slice(0, 500), database);
    errors.push(`推送 ${eventKey} 的状态更新失败：${message}`);
  }
}

export function isRepositorySyncing(repositoryId: number): boolean {
  return runningRepositories.has(repositoryId);
}

export async function syncRepository(repositoryId: number, options: SyncRepositoryOptions = {}): Promise<SyncRepositoryResult> {
  const database = options.database || asyncDb;
  if (runningRepositories.has(repositoryId)) throw new GitLabSyncBusyError();
  runningRepositories.add(repositoryId);
  const trigger = options.trigger || 'manual';
  const stats: SyncRepositoryResult = {
    repository_id: repositoryId,
    status: 'success',
    pushes_found: 0,
    pushes_created: 0,
    commits_found: 0,
    files_found: 0,
    candidates_created: 0,
    errors: [],
  };
  let runId: number | null = null;
  const startedAt = nowIso(options.now);
  try {
    const repository = await repoRow(database, repositoryId);
    if (!repository) throw new Error('仓库不存在');
    if (!Number(repository.sync_enabled) && trigger === 'auto') {
      stats.status = 'skipped';
      return stats;
    }
    if (!Number(repository.connection_enabled)) throw new Error('连接已停用，请先启用 GitLab 连接');
    let token: string;
    try {
      token = getSecretBox().decrypt(repository.token_encrypted);
    } catch {
      throw new Error('GitLab Token 解密失败，请重新保存连接凭据');
    }
    const client = createGitLabClient({
      baseUrl: repository.base_url,
      token,
      fetchImpl: options.fetchImpl,
    });

    runId = await gitlabRepo.insertSyncRun(repositoryId, trigger, startedAt, database);
    await gitlabRepo.markRepositorySyncRunning(repositoryId, database);

    const settings = await getGitLabSyncSettings(database);
    const nowDate = options.now || new Date();
    const lookbackDays = clampInteger(options.lookbackDays ?? settings.lookback_days, 7, 1, 90);
    const lastSynced = repository.last_synced_at ? new Date(repository.last_synced_at) : null;
    let since = lastSynced && !Number.isNaN(lastSynced.getTime())
      ? addDays(lastSynced, -1)
      : addDays(nowDate, -lookbackDays);
    const earliest = addDays(nowDate, -90);
    if (since.getTime() < earliest.getTime()) since = earliest;
    const after = datePart(since);
    const before = datePart(addDays(nowDate, 1));
    const patterns = parseBranchPatterns(repository.branch_patterns);

    let page: number | null = 1;
    let pages = 0;
    while (page && pages < MAX_EVENT_PAGES) {
      const result = await client.listProjectEvents(Number(repository.gitlab_project_id), {
        after,
        before,
        page,
        perPage: EVENT_PAGE_SIZE,
      });
      for (const event of result.items) {
        if (!isPushEvent(event)) continue;
        const push = event.push_data || ({} as GitLabPushData);
        if (push.ref_type && push.ref_type !== 'branch') continue;
        const ref = normalizeRef(push.ref);
        if (!branchAllowed(ref, repository.default_branch || null, patterns)) continue;
        stats.pushes_found++;
        try {
          await ingestPushEvent({ database, client, repository, event, stats, errors: stats.errors });
        } catch (error) {
          stats.errors.push(`推送 ${pushEventKey(event)} 同步失败：${error instanceof Error ? error.message : error}`);
        }
      }
      page = result.nextPage;
      pages++;
    }
    if (pages >= MAX_EVENT_PAGES) stats.errors.push('推送事件超过单次同步上限，已截断；下次同步会从游标继续。');

    stats.status = stats.errors.length ? 'partial' : 'success';
    const errorText = stats.errors.length ? stats.errors.slice(0, 10).join('\n').slice(0, 2000) : null;
    await gitlabRepo.finishRepositorySync({
      repositoryId,
      syncedAt: nowIso(options.now),
      status: stats.status,
      error: errorText,
      errorAt: errorText ? nowIso(options.now) : null,
    }, database);
    await gitlabRepo.finishSyncRun({
      runId,
      status: stats.status,
      finishedAt: nowIso(options.now),
      pushesFound: stats.pushes_found,
      pushesCreated: stats.pushes_created,
      commitsFound: stats.commits_found,
      filesFound: stats.files_found,
      candidatesCreated: stats.candidates_created,
      error: errorText,
    }, database);
    return stats;
  } catch (error) {
    stats.status = 'failed';
    stats.errors.push(error instanceof Error ? error.message : String(error));
    const message = stats.errors.join('\n').slice(0, 2000);
    await gitlabRepo.markRepositorySyncFailed(repositoryId, message, nowIso(options.now), database);
    if (runId) {
      await gitlabRepo.markSyncRunFailed({
        runId,
        status: 'failed',
        finishedAt: nowIso(options.now),
        pushesFound: stats.pushes_found,
        pushesCreated: stats.pushes_created,
        commitsFound: stats.commits_found,
        filesFound: stats.files_found,
        candidatesCreated: stats.candidates_created,
        error: message,
      }, database);
    }
    throw error;
  } finally {
    runningRepositories.delete(repositoryId);
  }
}

export interface SyncAllResult {
  repositories: number;
  succeeded: number;
  failed: number;
  pushes_created: number;
  candidates_created: number;
  errors: string[];
}

/** 待分析推送的批量上限：单次 AI 分析不超过此数，避免每次调度无限耗时。 */
const MAX_ANALYZE_PER_RUN = 20;

/**
 * 后置 AI 分析：对 analysis_status='pending' 的推送执行 RAG 召回 + LLM 精排。
 * 聚合窗口（settings.analysis_group_minutes > 0）内同仓库的多条推送合并为一次分析：
 * 以窗口内最新推送为「主推送」，其余推送的候选生成逻辑全部跳过（标记 complete 但记 grouped），
 * LLM 判定命中的用例只落在主推送上——同功能多推送不再各自产生重复候选。
 * 手动同步与每日调度共用；单条失败标记 failed 不阻塞其余推送。
 */
export async function analyzePendingPushes(trigger: 'auto' | 'manual', options: { database?: AsyncDatabase; limit?: number } = {}): Promise<{ analyzed: number; failed: number; candidates: number; errors: string[] }> {
  const database = options.database || asyncDb;
  const settings = await getGitLabSyncSettings(database);
  const groupMinutes = Math.max(0, settings.analysis_group_minutes || 0);
  const rows = await gitlabRepo.listPendingPushRows(
    Math.max(1, Math.min(100, options.limit ?? MAX_ANALYZE_PER_RUN)),
    database,
  );
  const summary = { analyzed: 0, failed: 0, candidates: 0, errors: [] as string[] };
  const groupedDone = new Set<number>();
  for (const row of rows) {
    if (groupMinutes > 0 && groupedDone.has(Number(row.repository_id))) {
      // 同仓库窗口内已有更新的推送被分析：本推送作为组员跳过独立分析
      await gitlabRepo.updatePushAnalysis(row.id, 'complete', 'grouped', database);
      continue;
    }
    if (groupMinutes > 0) {
      // 注意格式：pushed_at 是 ISO「T」分隔（ingestPush 的 nowIso），datetime() 输出空格分隔，
      // 字符串比较时 'T' > ' ' 恒真，必须先用 datetime() 归一两边再比较。
      const grouped = await gitlabRepo.countNewerPushesInAnalysisWindow(
        Number(row.repository_id),
        Number(row.id),
        row.pushed_at,
        `+${groupMinutes} minutes`,
        database,
      );
      if (grouped > 0) {
        // 存在窗口内更新的推送（它将成为主推送）：本推送标记 grouped，跳过分析
        await gitlabRepo.updatePushAnalysis(row.id, 'complete', 'grouped', database);
        groupedDone.add(Number(row.repository_id));
        continue;
      }
      groupedDone.add(Number(row.repository_id));
    }
    try {
      const analyzed = await runCapability('regression-match', { push_id: Number(row.id) }, buildCapabilityContext(
        { id: 0, username: 'gitlab-sync' },
        {},
        { internal: true },
      ));
      const result = analyzed.data as { created: number };
      await gitlabRepo.updatePushAnalysis(row.id, 'complete', null, database);
      summary.analyzed++;
      summary.candidates += result.created;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await gitlabRepo.updatePushAnalysis(row.id, 'failed', message.slice(0, 500), database);
      summary.failed++;
      summary.errors.push(`推送 #${row.id}：${message}`);
    }
  }
  return summary;
}

/** 串行同步全部启用仓库：避免并发打爆 GitLab 限流，单仓库失败不影响其余仓库。 */
export async function syncAllRepositories(trigger: 'auto' | 'manual', options: Omit<SyncRepositoryOptions, 'trigger'> = {}): Promise<SyncAllResult> {
  const database = options.database || asyncDb;
  const repositories = await gitlabRepo.listSyncEnabledRepositories(database);
  const summary: SyncAllResult = { repositories: repositories.length, succeeded: 0, failed: 0, pushes_created: 0, candidates_created: 0, errors: [] };
  const perProject = new Map<number, { pushes: number; candidates: number }>();
  for (const repository of repositories) {
    try {
      const result = await syncRepository(Number(repository.id), { ...options, trigger });
      summary.succeeded++;
      summary.pushes_created += result.pushes_created;
      summary.candidates_created += result.candidates_created;
      const current = perProject.get(Number(repository.project_id)) || { pushes: 0, candidates: 0 };
      current.pushes += result.pushes_created;
      current.candidates += result.candidates_created;
      perProject.set(Number(repository.project_id), current);
      if (result.errors.length) summary.errors.push(...result.errors);
    } catch (error) {
      summary.failed++;
      summary.errors.push(`仓库 #${repository.id}：${error instanceof Error ? error.message : error}`);
    }
  }
  // AI 分析在同步完成后统一执行：RAG 召回是本地计算，LLM 精排按推送串行，不占同步窗口。
  if (summary.pushes_created > 0) {
    const analysis = await analyzePendingPushes(trigger, { database });
    summary.candidates_created += analysis.candidates;
    if (analysis.errors.length) summary.errors.push(...analysis.errors);
  }
  for (const [projectId, stats] of perProject.entries()) {
    if (stats.pushes > 0 || stats.candidates > 0) notifyProjectPushSync(database, projectId, stats.pushes, stats.candidates);
  }
  return summary;
}

async function notifyProjectPushSync(database: AsyncQueryable, projectId: number, pushes: number, candidates: number): Promise<void> {
  const project = await findProjectById(projectId, database);
  if (!project) return;
  const title = `代码推送已同步（${project.name}）`;
  const content = `新增 ${pushes} 条推送，产生 ${candidates} 条回归候选用例。请到「变更回归」查看并确认回归范围。`;
  const recipients = await regressionRepo.listProjectExecutionRecipientIds(projectId, database);
  const targets: number[] = [];
  for (const userId of recipients) {
    // 同一（用户, 标题, 当天）只通知一次，避免重复推送刷屏
    const duplicate = await gitlabRepo.hasPushSyncNotification(userId, title, database);
    if (!duplicate) targets.push(userId);
  }
  await createNotifications(targets, {
    projectId,
    type: 'gitlab_push_synced',
    title,
    content,
  }, database);
}

function localDateString(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function nextRunAt(hour: number, now: Date): Date {
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

/**
 * 每日调度：把“今天是否已跑”持久化到 settings，服务重启不会把计划无限顺延；
 * 启动时若已过当日计划点且今天未跑，延迟 30 秒补跑一次。
 */
/** 本地日期（sv-SE 形态），与库内时间口径一致。 */
function coreBatchKey(date: Date): string {
  return `${localDateString(date)}#core`;
}

/**
 * 核心回归定时批次：按 core_batch_weekday（0=周日…6=周六；-1=关闭）每周自动生成一个
 * 核心回归批次轮次并通知项目成员。幂等键 = settings['gitlab.core_batch_last']（日期#core）。
 * 返回生成的批次数。
 */
export async function runCoreBatchSchedules(database: AsyncQueryable, now: Date): Promise<number> {
  const settings = await getGitLabSyncSettings(database);
  const weekday = settings.core_batch_weekday;
  if (weekday < 0 || now.getDay() !== weekday) return 0;
  const lastKey = await readSetting(database, 'gitlab.core_batch_last');
  const todayKey = coreBatchKey(now);
  if (lastKey === todayKey) return 0;
  // 幂等键延后到批次写入成功后落：调度中抛错（如 DB 忙）时当天仍可重试，不会静默跳过一整周
  const projects = await regressionRepo.listCoreRegressionProjects(database);
  let created = 0;
  for (const project of projects) {
    const cases = await listBaselineCases(database, Number(project.id), 100);
    if (!cases.length) continue;
    const version = await regressionRepo.findLatestProjectVersionRow(Number(project.id), database);
    if (!version) continue;
    try {
      const round = await insertRoundWithCases(database, {
        versionId: Number(version.id),
        name: `核心回归 ${localDateString(now)}`,
        createdBy: '系统定时',
        scopeEndpoints: [],
        // 传完整用例行：buildRoundSnapshot 冻结字段需要 title/steps 等，只给 id 会存出全空快照
        caseRows: await regressionRepo.listCaseRowsByIds(cases.map((item) => item.id), database),
        plan: { phase_type: 'regression', goal: `核心回归定时批次：${cases.length} 条核心用例（P0/P1、回归标签、近 30 天失败）` },
        scopeSource: 'regression',
      });
      const batchId = await regressionRepo.insertRegressionBatch({
        projectId: Number(project.id),
        versionId: Number(version.id),
        roundId: round.id,
        name: `核心回归 ${localDateString(now)}`,
        pushCount: 0,
        caseCount: cases.length,
        createdByUserId: null,
      }, database);
      for (const item of cases) {
        await regressionRepo.upsertBatchCase({
          batchId,
          caseId: item.id,
          reasonType: 'core_baseline',
          reason: '核心回归基线',
        }, database);
      }
      created++;
      const recipients = await regressionRepo.listProjectExecutionRecipientIds(Number(project.id), database);
      await createNotifications(recipients, {
        projectId: Number(project.id),
        type: 'gitlab_core_batch',
        title: `核心回归批次已生成（${project.name}）`,
        content: `本周核心回归批次「${version.name}」已自动创建（${cases.length} 条用例，轮次 #${round.id}），请安排执行。`,
      }, database);
    } catch (error) {
      console.warn(`[gitlab] 核心回归定时批次（项目 ${project.name}）失败：${error instanceof Error ? error.message : error}`);
    }
  }
  if (created > 0) await writeSetting(database, 'gitlab.core_batch_last', todayKey);
  return created;
}

export async function startGitLabSyncScheduler(): Promise<void> {
  const runDaily = async () => {
    const database = asyncDb;
    const settings = await getGitLabSyncSettings(database);
    if (!settings.enabled) {
      void scheduleNext();
      return;
    }
    const today = localDateString(new Date());
    if (settings.last_auto_date === today) {
      void scheduleNext();
      return;
    }
    await saveGitLabSyncSettings({ last_auto_date: today }, database);
    try {
      const summary = await syncAllRepositories('auto', { database });
      await pruneGitLabData(settings.retention_days, database);
      // 兜底：把此前失败/漏分析的历史待分析推送也补一轮
      const catchUp = await analyzePendingPushes('auto', { database });
      const coreBatches = await runCoreBatchSchedules(database, new Date());
      if (summary.pushes_created || summary.failed || catchUp.analyzed || coreBatches) {
        console.log(`[gitlab] 每日同步：新增推送 ${summary.pushes_created}，本轮候选 ${summary.candidates_created + catchUp.candidates}，失败仓库 ${summary.failed}，补分析 ${catchUp.analyzed} 条`);
      }
    } catch (error) {
      console.warn(`[gitlab] 每日同步失败：${error instanceof Error ? error.message : error}`);
    } finally {
      void scheduleNext();
    }
  };

  const scheduleNext = async () => {
    const settings = await getGitLabSyncSettings();
    if (!settings.enabled) return;
    const now = new Date();
    const next = nextRunAt(settings.hour, now);
    const timer = setTimeout(() => { void runDaily(); }, Math.max(1000, next.getTime() - now.getTime()));
    timer.unref?.();
  };

  const settings = await getGitLabSyncSettings();
  if (!settings.enabled) return;
  const now = new Date();
  const today = localDateString(now);
  const todayRun = new Date(now);
  todayRun.setHours(settings.hour, 0, 0, 0);
  if (settings.last_auto_date !== today && now.getTime() >= todayRun.getTime()) {
    const timer = setTimeout(() => { void runDaily(); }, 30_000);
    timer.unref?.();
  } else {
    void scheduleNext();
  }
}
