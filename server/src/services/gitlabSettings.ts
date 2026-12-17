/** GitLab 需求点路径映射、核心回归、同步设置与概览。 */
import { asyncDb } from '../db.js';
import type { AuthedUser } from '../auth.js';
import { fail } from '../errors.js';
import { logAudit } from '../modules/platform/public.js';
import { isValidGlob } from './regression/glob.js';
import { createRegressionBatch } from './regression/batches.js';
import { listBaselineCases } from './regression/baseline.js';
import { getGitLabSyncSettings, saveGitLabSyncSettings, getProjectRegressionSettings, saveProjectRegressionSettings } from './gitlab/sync.js';
import * as gitlabRepo from '../repositories/gitlab.js';
import * as regressionRepo from '../repositories/regression.js';
import { actorName, positiveId, requireId, requireProject, requireSystemAdmin } from './gitlabShared.js';

/* ---------------- 需求点 ↔ 代码路径映射 ---------------- */

function normalizePathPattern(pattern: string): string {
  const value = String(pattern || '').trim();
  if (!value) fail(400, '路径规则不能为空');
  if (value.length > 500) fail(400, '路径规则不能超过 500 字符');
  if (!isValidGlob(value)) fail(400, `路径规则格式不正确：${value}`);
  return value;
}

export async function listPointPaths(actor: AuthedUser, rawProjectId: unknown): Promise<unknown> {
  const projectId = positiveId(rawProjectId);
  await requireProject(actor, projectId);
  return gitlabRepo.listPointPathRows(projectId!);
}

export async function createPointPath(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number }> {
  const projectId = positiveId(body?.project_id);
  await requireProject(actor, projectId, 'case.write');
  const pointId = positiveId(body?.requirement_point_id);
  if (!pointId) fail(400, '请选择需求点');
  const point = await gitlabRepo.findRequirementPointInProject(pointId, projectId!);
  if (!point) fail(400, '需求点不属于当前项目');
  const repositoryId = positiveId(body?.repository_id);
  if (repositoryId) {
    const repo = await gitlabRepo.findRepositoryInProject(repositoryId, projectId!);
    if (!repo) fail(400, '仓库不属于当前项目');
  }
  const pathGlob = String(body?.path_glob || '').trim();
  const keyword = String(body?.keyword || '').trim();
  if (pathGlob) normalizePathPattern(pathGlob);
  if (pathGlob.length > 500) fail(400, '路径规则不能超过 500 字符');
  if (keyword.length > 200) fail(400, '关键词不能超过 200 字符');
  if (!pathGlob && !keyword) fail(400, '路径规则与关键词至少填一项');
  const id = await gitlabRepo.insertPointPath({
    projectId: projectId!,
    requirementPointId: pointId,
    repositoryId,
    pathGlob,
    keyword,
    note: String(body?.note || '').trim().slice(0, 300) || null,
    createdByUserId: actor.id,
  });
  logAudit(
    actorName(actor),
    'point_path_mapping_create',
    `requirement_point:${pointId}`,
    `glob=${pathGlob || '—'}，keyword=${keyword || '—'}`,
  );
  return { id };
}

export async function deletePointPath(actor: AuthedUser, rawId: unknown): Promise<{ ok: true }> {
  const id = requireId(rawId, '映射 ID 不正确');
  const current = await gitlabRepo.findPointPathById(id);
  if (!current) fail(404, '映射不存在');
  await requireProject(actor, Number(current.project_id), 'case.write');
  await gitlabRepo.deletePointPath(id);
  logAudit(
    actorName(actor),
    'point_path_mapping_delete',
    `requirement_point:${current.requirement_point_id}`,
    `glob=${current.path_glob || '—'}，keyword=${current.keyword || '—'}`,
  );
  return { ok: true };
}

/* ---------------- 核心回归 ---------------- */

function boundedLimit(value: unknown, fallback: number, max: number): number {
  return Math.max(1, Math.min(max, Number(value) || fallback));
}

function localDate(): string {
  return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export async function listCoreBaselineCases(
  actor: AuthedUser,
  rawProjectId: unknown,
  rawLimit: unknown,
): Promise<Record<string, unknown>> {
  const projectId = positiveId(rawProjectId);
  await requireProject(actor, projectId);
  const limit = boundedLimit(rawLimit, 200, 500);
  const cases = await listBaselineCases(asyncDb, projectId!, limit);
  return { total: cases.length, limit, cases };
}

export async function createCoreBatch(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<unknown> {
  const projectId = positiveId(body?.project_id);
  await requireProject(actor, projectId, 'execution.write');
  const versionId = Number(body?.version_id);
  const version = await gitlabRepo.findVersionProjectId(versionId);
  if (!version) fail(400, '版本不存在');
  if (Number(version.project_id) !== projectId) fail(400, '版本不属于当前项目');
  const cases = await listBaselineCases(asyncDb, projectId!, boundedLimit(body?.limit, 500, 500));
  if (!cases.length) fail(400, '当前项目没有可纳入核心回归的用例');
  const name = String(body?.name || '').trim() || `核心回归 ${localDate()}`;
  try {
    const result = await createRegressionBatch({
      projectId: projectId!,
      versionId,
      name,
      goal: String(body?.goal || '').trim() || `核心回归：${cases.length} 条 P0/P1、回归标签或近期失败用例`,
      caseIds: cases.map((item) => item.id),
      pushIds: [],
      scopeEndpoints: Array.isArray(body?.scope_endpoints) ? body.scope_endpoints.map(Number).filter(Boolean) : [],
      exitCriteria: body?.exit_criteria == null ? null : String(body.exit_criteria),
      createdByUserId: actor.id,
      createdByName: actorName(actor),
      defaultReasonType: 'core_baseline',
      defaultReasonText: '核心回归基线',
    }, asyncDb);
    logAudit(
      actorName(actor),
      'regression_core_batch_create',
      `regression_batch:${result.batch_id}`,
      `${result.case_count} 条核心用例，轮次 #${result.round_id}`,
    );
    return result;
  } catch (error) {
    fail(400, error instanceof Error ? error.message : '创建核心回归批次失败');
  }
}

/* ---------------- 同步设置 / 运行记录 / 概览 ---------------- */

export async function getSyncSettings(actor: AuthedUser): Promise<unknown> {
  await requireSystemAdmin(actor);
  return getGitLabSyncSettings();
}

export async function updateSyncSettings(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<unknown> {
  await requireSystemAdmin(actor);
  const current = await getGitLabSyncSettings();
  const next = await saveGitLabSyncSettings({
    enabled: body?.enabled === undefined ? current.enabled : Boolean(body.enabled),
    hour: body?.hour === undefined ? current.hour : Number(body.hour),
    lookback_days: body?.lookback_days === undefined ? current.lookback_days : Number(body.lookback_days),
    retention_days: body?.retention_days === undefined ? current.retention_days : Number(body.retention_days),
    analysis_group_minutes: body?.analysis_group_minutes === undefined ? current.analysis_group_minutes : Number(body.analysis_group_minutes),
    core_batch_weekday: body?.core_batch_weekday === undefined ? current.core_batch_weekday : Number(body.core_batch_weekday),
  });
  logAudit(actorName(actor), 'gitlab_sync_settings_update', 'gitlab:sync', JSON.stringify(next));
  return next;
}

export async function getProjectSettings(actor: AuthedUser, rawProjectId: unknown): Promise<unknown> {
  const projectId = positiveId(rawProjectId);
  await requireProject(actor, projectId);
  return getProjectRegressionSettings(asyncDb, projectId!);
}

export async function updateProjectSettings(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<unknown> {
  const projectId = positiveId(body?.project_id);
  await requireProject(actor, projectId, 'case.write');
  const next = await saveProjectRegressionSettings({
    core_baseline_enabled: body?.core_baseline_enabled === undefined ? undefined : Boolean(body.core_baseline_enabled),
    core_baseline_max: body?.core_baseline_max === undefined ? undefined : Number(body.core_baseline_max),
  }, projectId!, asyncDb);
  logAudit(actorName(actor), 'regression_settings_update', `project:${projectId}`, JSON.stringify(next));
  return next;
}

export async function listSyncRuns(
  actor: AuthedUser,
  query: Record<string, unknown>,
): Promise<gitlabRepo.GitLabSyncRunRow[]> {
  const projectId = positiveId(query.project_id);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireProject(actor, projectId);
  const repositoryId = positiveId(query.repository_id);
  if (repositoryId) {
    const repo = await gitlabRepo.findRepositoryProjectId(repositoryId);
    if (!repo || Number(repo.project_id) !== projectId) fail(404, '仓库不存在');
  }
  const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
  return gitlabRepo.listSyncRunRows(projectId, repositoryId, limit);
}

export async function getOverview(
  actor: AuthedUser,
  rawProjectId: unknown,
): Promise<Record<string, unknown>> {
  const projectId = positiveId(rawProjectId);
  await requireProject(actor, projectId);
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const row = await gitlabRepo.getProjectOverview(projectId!, weekAgo);
  const aiAccepted = Number(row?.ai_accepted || 0);
  const aiRejected = Number(row?.ai_rejected || 0);
  const aiTotal = aiAccepted + aiRejected;
  return {
    repositories: Number(row?.repositories || 0),
    pushes_7d: Number(row?.pushes_7d || 0),
    pending_candidates: Number(row?.pending_candidates || 0),
    must_pending: Number(row?.must_pending || 0),
    accepted_candidates: Number(row?.accepted_candidates || 0),
    ai_accepted: aiAccepted,
    ai_rejected: aiRejected,
    ai_accept_rate: aiTotal ? Math.round((aiAccepted / aiTotal) * 100) : null,
    batches: Number(row?.batches || 0),
    latest_push_at: row?.latest_push_at || null,
    last_sync_at: row?.last_sync_at || null,
  };
}
