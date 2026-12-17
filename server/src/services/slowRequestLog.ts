/**
 * 慢请求日志（运营可观测性）：
 * - 落盘 <data>/logs/slow-requests-YYYY-MM-DD.log，按天轮转；同步 appendFileSync
 *   （better-sqlite3 同款风格，慢请求本身低频，同步写不构成瓶颈）。
 * - 内容只含方法/路径/状态码/耗时/时间戳：query 里的 token 类敏感参数一律剥除。
 * - 保留 N 天（默认 14），扫描时顺带清理过期文件。
 * - readSlowRequestStats 供告警/报表读取「过去 24h 慢请求条数与 TOP 路径」。
 */
import { appendFile, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from '../db/connection.js';

const LOG_DIR = join(DATA_DIR, 'logs');
const RETENTION_DAYS = 14;
let directoryReady = false;
let lastWriteWarningAt = 0;

function ensureLogDirectory(): void {
  if (directoryReady) return;
  mkdirSync(LOG_DIR, { recursive: true });
  directoryReady = true;
}

function logFilePath(date = new Date()): string {
  const stamp = date.toLocaleDateString('sv-SE');
  return join(LOG_DIR, `slow-requests-${stamp}.log`);
}

/** 剥除 query 中的 token/凭据类参数，路径保留到 pathname（不含 query）。 */
export function sanitizeUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl, 'http://internal');
    return url.pathname;
  } catch {
    return rawUrl.split('?')[0] || rawUrl;
  }
}

export function appendSlowRequest(method: string, rawUrl: string, statusCode: number, durationMs: number): void {
  try {
    ensureLogDirectory();
    const line = `${new Date().toLocaleString('sv-SE').replace('T', ' ')}\t${method}\t${sanitizeUrl(rawUrl)}\t${statusCode}\t${Math.round(durationMs)}ms\n`;
    // 异步落盘：慢请求观测不能反过来阻塞事件循环与响应结束路径。
    void new Promise<void>((resolve) => {
      appendFile(logFilePath(), line, 'utf-8', (error) => {
        if (error) {
          // 观测失败不反噬业务请求，但要留下可见诊断（每分钟最多一次，避免故障时刷屏）。
          const now = Date.now();
          if (now - lastWriteWarningAt > 60000) {
            lastWriteWarningAt = now;
            console.error('[slow-request] 日志落盘失败：', error instanceof Error ? error.message : String(error));
          }
          directoryReady = false;
        }
        resolve();
      });
    });
  } catch (error) {
    // 目录创建失败同样不能影响正在结束的响应。
    const now = Date.now();
    if (now - lastWriteWarningAt > 60000) {
      lastWriteWarningAt = now;
      console.error('[slow-request] 日志目录创建失败：', error instanceof Error ? error.message : String(error));
    }
  }
}

/** 过去 N 毫秒（默认 24h）慢请求统计：总数 + 按路径聚合 TOP（供告警/每日摘要）。 */
export function readSlowRequestStats(windowMs = 24 * 60 * 60 * 1000, topN = 5): { total: number; top: Array<{ path: string; count: number; maxMs: number }> } {
  if (!existsSync(LOG_DIR)) return { total: 0, top: [] };
  const cutoff = Date.now() - windowMs;
  const byPath = new Map<string, { count: number; maxMs: number }>();
  let total = 0;
  // 当天与前一天的文件都读：跨 0 点的窗口不漏数据
  const candidates = new Set([logFilePath(), logFilePath(new Date(Date.now() - 24 * 60 * 60 * 1000))]);
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    const lines = readFileSync(file, 'utf-8').split('\n');
    for (const line of lines) {
      const parts = line.trim().split('\t');
      if (parts.length !== 5) continue;
      const at = new Date(parts[0]).getTime();
      if (!Number.isFinite(at) || at < cutoff) continue;
      total += 1;
      const path = parts[2];
      const ms = Number.parseInt(parts[4], 10) || 0;
      const entry = byPath.get(path) || { count: 0, maxMs: 0 };
      entry.count += 1;
      entry.maxMs = Math.max(entry.maxMs, ms);
      byPath.set(path, entry);
    }
  }
  const top = [...byPath.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, topN)
    .map(([path, entry]) => ({ path, count: entry.count, maxMs: entry.maxMs }));
  return { total, top };
}

/** 清理超过保留期的慢日志文件（每日扫描调用）。 */
export function pruneSlowRequestLogs(): number {
  if (!existsSync(LOG_DIR)) return 0;
  const cutoffStamp = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toLocaleDateString('sv-SE');
  let removed = 0;
  for (const name of readdirSync(LOG_DIR)) {
    const match = name.match(/^slow-requests-(\d{4}-\d{2}-\d{2})\.log$/);
    if (!match) continue;
    if (match[1] < cutoffStamp) {
      try {
        unlinkSync(join(LOG_DIR, name));
        removed += 1;
      } catch {
        // 删除失败下轮再试
      }
    }
  }
  return removed;
}
