/**
 * 原型自动同步：定时对配置了监视模式（sync_parent_path + sync_keyword）的原型执行同步。
 * - 变化检测：拉包前比对包源目录内容指纹，无变化跳过——不刷空版本、不刷通知；
 * - 结果可见：同步出包/失败都给系统管理员写站内通知，失败按「原型 + 当日」去重防刷屏；
 * - 开关：settings 键 prototype.auto_sync_hours，0 或缺省 = 关闭（默认关闭）。
 */
import { asyncDb, getSetting, setSetting, now } from '../../../db/index.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { createNotifications, notifyFailureHandler } from '../../notifications/public.js';
import {
  hasNotificationSince,
  listAdminUserIds,
  listAutoSyncPrototypes,
} from '../repositories/prototypes.js';
import { computeDirectoryFingerprint, resolveWatchedDirectory } from './watch.js';

export const AUTO_SYNC_HOURS_KEY = 'prototype.auto_sync_hours';
/** 下次自动同步到点时刻（epoch ms）：持久化到 settings，进程重启不再顺延节拍。
 *  旧版节拍只在内存（启动即视为刚跑过），频繁部署会无限推迟到点轮次，新包永远追不上。 */
export const AUTO_SYNC_NEXT_RUN_KEY = 'prototype.auto_sync_next_run_at';
/** 允许的间隔（小时）：0 = 关闭，其余在 0.5~168 之间任意值，落库前钳制 */
export const AUTO_SYNC_MIN_HOURS = 0.5;
export const AUTO_SYNC_MAX_HOURS = 168;
/** 轮询节拍：每 10 分钟检查一次「是否到了该跑的时间」 */
const TICK_MS = 10 * 60 * 1000;

export interface AutoSyncItemOutcome {
  prototypeId: number;
  name: string;
  status: 'synced' | 'skipped' | 'failed';
  error?: string;
}

export interface AutoSyncSummary {
  checked: number;
  synced: number;
  skipped: number;
  failed: number;
  outcomes: AutoSyncItemOutcome[];
}

export function clampAutoSyncHours(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(AUTO_SYNC_MAX_HOURS, Math.max(AUTO_SYNC_MIN_HOURS, num));
}

export function getAutoSyncHours(): number {
  const raw = getSetting(AUTO_SYNC_HOURS_KEY);
  if (raw === null || raw === '') return 0;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? clampAutoSyncHours(num) : 0;
}

export function setAutoSyncHours(hours: number): void {
  setSetting(AUTO_SYNC_HOURS_KEY, String(clampAutoSyncHours(hours)));
  resetAutoSyncSchedule();
}

/** 配置变更后清零到点时刻：下一次 tick（≤10 分钟）立即执行首轮，不用干等一个完整间隔。 */
export function resetAutoSyncSchedule(): void {
  setSetting(AUTO_SYNC_NEXT_RUN_KEY, '0');
  nextRunAt = 0;
}

/** 读取持久化的到点时刻；无记录/非法值视为「从未跑过」（0 = 立即到点）。 */
function loadNextRunAt(): number {
  const raw = getSetting(AUTO_SYNC_NEXT_RUN_KEY);
  if (raw === null || raw === '') return 0;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

async function notifyAdmins(type: 'proto_doc_task' | 'proto_auto_sync', title: string, content: string, projectId: number | null): Promise<void> {
  const admins = await listAdminUserIds();
  await createNotifications(admins, { projectId, type, title, content });
}

/** 失败通知去重：同一（用户, 类型, 标题）当日已发过就不再发，避免每小时失败一次刷屏 */
async function failureAlreadyNotifiedToday(type: string, title: string, today: string): Promise<boolean> {
  return hasNotificationSince(type, title, today);
}

/**
 * 执行一轮自动同步。syncFn 可注入（测试用）；生产传服务层真实同步。
 * 单个原型失败不影响其余；返回汇总供调用方记录日志。
 */
export async function runAutoSyncOnce(
  syncFn: (prototypeId: number) => Promise<{ board_count?: number }> = defaultSyncFn,
  database: AsyncQueryable = asyncDb
): Promise<AutoSyncSummary> {
  const rows = await listAutoSyncPrototypes(database);

  const summary: AutoSyncSummary = { checked: rows.length, synced: 0, skipped: 0, failed: 0, outcomes: [] };
  const today = now().slice(0, 10);

  for (const row of rows) {
    try {
      // 先解析 + 指纹比对：包源无变化直接跳过，不做版本更替
      const resolvedDir = resolveWatchedDirectory(row.sync_parent_path, row.sync_keyword);
      const fingerprint = computeDirectoryFingerprint(resolvedDir);
      if (fingerprint && fingerprint === row.sync_fingerprint) {
        summary.skipped += 1;
        summary.outcomes.push({ prototypeId: row.id, name: row.name, status: 'skipped' });
        continue;
      }
      const result = await syncFn(row.id);
      summary.synced += 1;
      summary.outcomes.push({ prototypeId: row.id, name: row.name, status: 'synced' });
      await notifyAdmins(
        'proto_auto_sync',
        `原型「${row.name}」自动同步到新包`,
        `监视目录发现新包（${resolvedDir}），已自动完成版本更替：${result?.board_count ?? '?'} 个画板，章节绑定按画板名自动迁移。`,
        row.project_id
      ).catch(notifyFailureHandler('原型同步通知'));
    } catch (error) {
      summary.failed += 1;
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      summary.outcomes.push({ prototypeId: row.id, name: row.name, status: 'failed', error: message });
      const title = `原型「${row.name}」自动同步失败`;
      if (!(await failureAlreadyNotifiedToday('proto_auto_sync', title, today))) {
        await notifyAdmins('proto_auto_sync', title, `自动同步出错：${message}。可到原型库手动同步验证，或检查监视目录与关键词配置。`, row.project_id).catch(notifyFailureHandler('原型同步通知'));
      }
    }
  }
  return summary;
}

function defaultSyncFn(prototypeId: number): Promise<{ board_count?: number }> {
  // 动态 import 避免与 index.ts 的循环依赖（index → autoSync → index）
  return import('./index.js').then((mod) => mod.syncPrototypeFromDirectory({ prototypeId, userId: null }));
}

let nextRunAt = loadNextRunAt();
let running = false;

/** 定时器入口：到点即跑一轮，跑完立刻写入下一次到点时刻（持久化，跨重启有效）；
 *  并发保护 + 失败只告警，不影响主进程。 */
async function tick(): Promise<void> {
  const hours = getAutoSyncHours();
  if (hours <= 0) return;
  if (Date.now() < nextRunAt) return;
  if (running) return;
  running = true;
  nextRunAt = Date.now() + hours * 3600 * 1000;
  setSetting(AUTO_SYNC_NEXT_RUN_KEY, String(nextRunAt));
  try {
    const summary = await runAutoSyncOnce();
    if (summary.synced || summary.failed) {
      console.log(`[proto-autosync] 监视原型 ${summary.checked} 个：同步 ${summary.synced}、跳过 ${summary.skipped}、失败 ${summary.failed}`);
    }
  } catch (error) {
    console.warn(`[proto-autosync] 轮次异常: ${error instanceof Error ? error.message : error}`);
  } finally {
    running = false;
  }
}

/** 启动定时器：到点时刻已在模块加载时从 settings 恢复——重启不顺延节拍（首次部署无记录 = 立即到点，
 *  首个 tick ≤10 分钟内自愈补跑；到点轮次对无变化包按指纹跳过，成本可忽略）。 */
export function startPrototypeAutoSync(): void {
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
}
