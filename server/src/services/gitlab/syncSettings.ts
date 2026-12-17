/** GitLab 同步设置、项目回归开关与保留期清理。 */
import { asyncDb } from '../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../db/async.js';
import * as gitlabRepo from '../../repositories/gitlab.js';
import * as regressionRepo from '../../repositories/regression.js';
import { findSettingValue, upsertSettingValue } from '../../modules/settings/index.js';
import { addDays } from './syncModel.js';

const RETENTION_MAX_DAYS = 365;

export interface GitLabSyncSettings {
  enabled: boolean;
  hour: number;
  lookback_days: number;
  retention_days: number;
  last_auto_date?: string;
  /** 分析聚合窗口（分钟）：窗口内同仓库多推送合并为一次 AI 分析，减少同功能多推送重复候选。0 = 逐推送分析 */
  analysis_group_minutes: number;
  /** 核心回归定时批次：每周几自动生成（0=周日…6=周六；-1=关闭） */
  core_batch_weekday: number;
}

export interface ProjectRegressionSettings {
  core_baseline_enabled: boolean;
  core_baseline_max: number;
}

export interface SyncRepositoryOptions {
  database?: AsyncDatabase;
  fetchImpl?: typeof fetch;
  trigger?: 'auto' | 'manual';
  now?: Date;
  lookbackDays?: number;
}

export interface SyncRepositoryResult {
  repository_id: number;
  status: 'success' | 'partial' | 'failed' | 'skipped';
  pushes_found: number;
  pushes_created: number;
  commits_found: number;
  files_found: number;
  candidates_created: number;
  errors: string[];
}

export class GitLabSyncBusyError extends Error {
  constructor() {
    super('该仓库正在同步，请稍后再试');
    this.name = 'GitLabSyncBusyError';
  }
}

export const DEFAULT_SYNC_SETTINGS: GitLabSyncSettings = {
  enabled: true,
  hour: 2,
  lookback_days: 7,
  retention_days: 180,
  analysis_group_minutes: 60,
  core_batch_weekday: -1,
};

export const runningRepositories = new Set<number>();

export function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

export async function readSetting(database: AsyncQueryable, key: string): Promise<string | null> {
  return findSettingValue(key, database);
}

export async function writeSetting(database: AsyncQueryable, key: string, value: string): Promise<void> {
  await upsertSettingValue(key, value, database);
}

function parseJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  return fallback;
}

export async function getGitLabSyncSettings(database: AsyncQueryable = asyncDb): Promise<GitLabSyncSettings> {
  const parsed = parseJsonObject(await readSetting(database, 'gitlab.sync'));
  return {
    enabled: asBoolean(parsed.enabled, DEFAULT_SYNC_SETTINGS.enabled),
    hour: clampInteger(parsed.hour, DEFAULT_SYNC_SETTINGS.hour, 0, 23),
    lookback_days: clampInteger(parsed.lookback_days, DEFAULT_SYNC_SETTINGS.lookback_days, 1, 90),
    retention_days: clampInteger(parsed.retention_days, DEFAULT_SYNC_SETTINGS.retention_days, 7, RETENTION_MAX_DAYS),
    last_auto_date: typeof parsed.last_auto_date === 'string' ? parsed.last_auto_date : undefined,
    analysis_group_minutes: clampInteger(parsed.analysis_group_minutes, DEFAULT_SYNC_SETTINGS.analysis_group_minutes, 0, 1440),
    core_batch_weekday: clampInteger(parsed.core_batch_weekday, DEFAULT_SYNC_SETTINGS.core_batch_weekday, -1, 6),
  };
}

export async function saveGitLabSyncSettings(patch: Partial<GitLabSyncSettings>, database: AsyncQueryable = asyncDb): Promise<GitLabSyncSettings> {
  const merged: GitLabSyncSettings = { ...(await getGitLabSyncSettings(database)), ...patch };
  merged.hour = clampInteger(merged.hour, DEFAULT_SYNC_SETTINGS.hour, 0, 23);
  merged.lookback_days = clampInteger(merged.lookback_days, DEFAULT_SYNC_SETTINGS.lookback_days, 1, 90);
  merged.retention_days = clampInteger(merged.retention_days, DEFAULT_SYNC_SETTINGS.retention_days, 7, RETENTION_MAX_DAYS);
  await writeSetting(database, 'gitlab.sync', JSON.stringify(merged));
  return merged;
}

export async function getProjectRegressionSettings(database: AsyncQueryable, projectId: number): Promise<ProjectRegressionSettings> {
  const row = await regressionRepo.findProjectRegressionSettingsRow(projectId, database);
  return {
    // 与匹配器保持一致：未显式开启时基线关闭，变更候选只来自 AI 影响分析
    core_baseline_enabled: row ? Boolean(row.core_baseline_enabled) : false,
    core_baseline_max: row ? clampInteger(row.core_baseline_max, 30, 0, 200) : 30,
  };
}

export async function saveProjectRegressionSettings(input: Partial<ProjectRegressionSettings>, projectId: number, database: AsyncQueryable = asyncDb): Promise<ProjectRegressionSettings> {
  const merged: ProjectRegressionSettings = {
    ...(await getProjectRegressionSettings(database, projectId)),
    ...(input.core_baseline_enabled === undefined ? {} : { core_baseline_enabled: Boolean(input.core_baseline_enabled) }),
    ...(input.core_baseline_max === undefined ? {} : { core_baseline_max: clampInteger(input.core_baseline_max, 30, 0, 200) }),
  };
  await regressionRepo.upsertProjectRegressionSettings({
    projectId,
    coreBaselineEnabled: merged.core_baseline_enabled,
    coreBaselineMax: merged.core_baseline_max,
  }, database);
  return merged;
}

/** 保留期清理：已被回归批次引用的推送不删，避免历史批次丢失来源。 */
export async function pruneGitLabData(retentionDays?: number, database: AsyncQueryable = asyncDb): Promise<{ pushes: number; commits: number; runs: number }> {
  const settings = await getGitLabSyncSettings(database);
  const days = clampInteger(retentionDays ?? settings.retention_days, DEFAULT_SYNC_SETTINGS.retention_days, 7, RETENTION_MAX_DAYS);
  const cutoff = addDays(new Date(), -days).toISOString();
  const pushes = await gitlabRepo.prunePushes(cutoff, database);
  const commits = await gitlabRepo.pruneOrphanCommits(database);
  const runs = await gitlabRepo.pruneSyncRuns(cutoff, database);
  return { pushes: Number(pushes), commits: Number(commits), runs: Number(runs) };
}

