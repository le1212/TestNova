/**
 * 运营健康每日扫描（对齐企业级运营基线：备份必须「被证明活着」）：
 * - 备份新鲜度：最近一份备份目录超过 26h（>24h 间隔 + 2h 余量）视为过期告警；
 * - 磁盘水位：DATA_DIR 所在卷可用空间 <10GB 或使用率 >90% 告警；
 * - 慢请求摘要：过去 24h 慢请求统计随报告附带（>0 条时提示）。
 * - 结果发到企微群机器人 webhook（复用 sendWecomMarkdown，免 project 上下文）；
 *   未配置 OPS_ALERT_WEBHOOK 时只写审计与控制台，不阻断启动。
 * 每日 09:00 到点扫描（nextRunAt 落 settings，重启不顺延——沿用 autoSync 持久化范式）。
 */
import { readdirSync, statSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { asyncDb, DATA_DIR, BACKUP_DIR } from '../db/connection.js';
import type { AsyncQueryable } from '../db/async.js';
import { logAudit } from '../modules/platform/public.js';
import { readSlowRequestStats, pruneSlowRequestLogs } from './slowRequestLog.js';
import { sendWecomMarkdown } from '../wecom/dispatch.js';
import { findSettingValue, upsertSettingValue } from '../modules/settings/index.js';

const SCAN_INTERVAL_MS = 60 * 60 * 1000; // 每小时检查一次是否到点
const BACKUP_STALE_MS = 26 * 60 * 60 * 1000;
const DISK_MIN_FREE_BYTES = 10 * 1024 * 1024 * 1024;
const DISK_USED_RATIO_LIMIT = 0.9;
const OPS_ALERT_WEBHOOK = process.env.OPS_ALERT_WEBHOOK || '';
const NEXT_RUN_KEY = 'ops_scan_next_run_at';

async function readNextRunAt(database: AsyncQueryable = asyncDb): Promise<number> {
  const raw = await findSettingValue(NEXT_RUN_KEY, database);
  return raw ? Number(raw) : 0;
}

async function writeNextRunAt(value: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await upsertSettingValue(NEXT_RUN_KEY, String(value), database);
}

function latestBackupAgeMs(): number {
  try {
    const dirs = readdirSync(BACKUP_DIR).filter((d) => d.startsWith('backup_')).sort();
    if (!dirs.length) return Number.POSITIVE_INFINITY;
    const newest = dirs[dirs.length - 1];
    return Date.now() - statSync(join(BACKUP_DIR, newest)).mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function diskStatus(): { freeBytes: number; usedRatio: number } | null {
  try {
    const info = statfsSync(DATA_DIR);
    const freeBytes = Number(info.bavail) * Number(info.bsize);
    const totalBytes = Number(info.blocks) * Number(info.bsize);
    return { freeBytes, usedRatio: totalBytes > 0 ? 1 - freeBytes / totalBytes : 0 };
  } catch {
    return null; // statfs 不可用的平台跳过磁盘告警，不误报
  }
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)}GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)}MB`;
  return `${Math.round(bytes / 1024)}KB`;
}

/** 采集当前运营状态并返回告警条目列表（空 = 全部健康）。 */
export function collectOpsFindings(): string[] {
  const findings: string[] = [];
  const backupAge = latestBackupAgeMs();
  if (backupAge > BACKUP_STALE_MS) {
    findings.push(backupAge === Number.POSITIVE_INFINITY
      ? '没有任何备份：BACKUP_DIR 为空或不可读'
      : `最近备份已 ${Math.round(backupAge / 3600000)} 小时未更新（阈值 26h）`);
  }
  const disk = diskStatus();
  if (disk) {
    if (disk.freeBytes < DISK_MIN_FREE_BYTES) {
      findings.push(`磁盘可用空间仅 ${formatBytes(disk.freeBytes)}（阈值 10GB）`);
    } else if (disk.usedRatio > DISK_USED_RATIO_LIMIT) {
      findings.push(`磁盘使用率 ${(disk.usedRatio * 100).toFixed(1)}%（阈值 90%）`);
    }
  }
  return findings;
}

async function scanOnce(): Promise<void> {
  if (Date.now() < await readNextRunAt()) return;
  // 无论 findings 多少，把下一次扫描排到次日 09:00（本地时区）
  await writeNextRunAt(nextNineAm());

  const findings = collectOpsFindings();
  const slow = readSlowRequestStats();
  const removedLogs = pruneSlowRequestLogs();
  const slowLine = slow.total > 0
    ? `过去24h慢请求 ${slow.total} 条，TOP：${slow.top.map((t) => `${t.path}×${t.count}`).join('、')}`
    : '过去24h慢请求 0 条';
  const lines = findings.length
    ? [`**【运营告警】${findings.length} 项异常**`, ...findings.map((f) => `- ${f}`), slowLine]
    : [`**【运营日报】全部正常**`, slowLine];
  if (removedLogs > 0) lines.push(`已清理过期慢日志 ${removedLogs} 个`);
  const message = lines.join('\n');

  console.log(`[ops] ${message.replace(/\*\*/g, '')}`);
  logAudit('system', 'ops_daily_scan', 'ops', message.replace(/\*\*/g, ''));
  if (OPS_ALERT_WEBHOOK) {
    const result = await sendWecomMarkdown(OPS_ALERT_WEBHOOK, message);
    if (!result.ok) console.warn(`[ops] 告警外发失败：${result.error}`);
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await scanOnce();
  } catch (e) {
    console.warn('[ops] 每日扫描异常:', e instanceof Error ? e.message : e);
  } finally {
    running = false;
  }
}

export function startOpsHealthScan(): void {
  if (timer) return;
  // 首次启动若从未排程（或排程时间已过），先写一次次日 09:00，避免启动即扫与自愈重启重复打扰。
  // 初始化异步执行：失败只告警，下一小时 tick 会再判一次，不影响启动。
  void (async () => {
    try {
      if (!(await readNextRunAt())) await writeNextRunAt(nextNineAm());
    } catch (error) {
      console.warn('[ops] 初始化扫描排程失败:', error instanceof Error ? error.message : error);
    }
  })();
  timer = setInterval(() => void tick(), SCAN_INTERVAL_MS);
  timer.unref?.();
  console.log(`[ops] 运营健康扫描已启用（每日 09:00${OPS_ALERT_WEBHOOK ? '，告警推送已配置' : '，未配置 OPS_ALERT_WEBHOOK 仅记审计'}）`);
}

function nextNineAm(): number {
  const d = new Date();
  d.setHours(9, 0, 0, 0);
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  return d.getTime();
}
