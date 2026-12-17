/**
 * 通知分类计数的进程内短期缓存。
 * 键包含用户与完整过滤偏好；失效按用户清除其全部偏好版本，避免偏好更新后读到旧角标。
 * 缓存仅作读优化，数据库仍是事实源；写入路径在提交后主动失效。
 */
import type { AsyncQueryable } from '../../../db/async.js';
import * as repository from '../repositories/notifications.js';

export const NOTIFICATION_COUNTS_TTL_MS = 2500;

type CountsKey = string;

interface CacheEntry {
  value: repository.NotificationCountsRow;
  expiresAt: number;
}

const countsCache = new Map<CountsKey, CacheEntry>();
const pendingCounts = new Map<CountsKey, Promise<repository.NotificationCountsRow>>();
const userGenerations = new Map<number, number>();
/** 已失效但尚未完成的查询也持有代次，防止容量回收把代次重置为 0。 */
const inFlightUserCounts = new Map<number, number>();
const MAX_CACHE_ENTRIES = 5000;

function generationOf(userId: number): number {
  return userGenerations.get(userId) || 0;
}

function keyOf(userId: number, preferences: repository.NotificationPreferenceValues): CountsKey {
  const mutedTypes = [...new Set(preferences.mutedTypes)].sort();
  const mutedProjectIds = [...new Set(preferences.mutedProjectIds)].sort((a, b) => a - b);
  return JSON.stringify([userId, generationOf(userId), mutedTypes, mutedProjectIds]);
}

function evictExpired(nowMs: number): void {
  for (const [key, entry] of countsCache) {
    if (entry.expiresAt <= nowMs) countsCache.delete(key);
  }
  if (countsCache.size <= MAX_CACHE_ENTRIES) return;
  const overflow = countsCache.size - MAX_CACHE_ENTRIES;
  const oldest = [...countsCache.entries()]
    .sort((a, b) => a[1].expiresAt - b[1].expiresAt)
    .slice(0, overflow);
  for (const [key] of oldest) countsCache.delete(key);
}

/** 用户写入或静音标记后调用；旧在途请求即使随后完成也不能写回缓存。 */
export function invalidateNotificationCounts(userId: number): void {
  const nextGeneration = generationOf(userId) + 1;
  userGenerations.set(userId, nextGeneration);
  for (const key of countsCache.keys()) {
    if (JSON.parse(key)[0] === userId) countsCache.delete(key);
  }
  for (const key of pendingCounts.keys()) {
    if (JSON.parse(key)[0] === userId) pendingCounts.delete(key);
  }
  if (userGenerations.size > MAX_CACHE_ENTRIES) {
    const activeUsers = new Set([
      ...[...countsCache.keys(), ...pendingCounts.keys()].map((key) => JSON.parse(key)[0]),
      ...inFlightUserCounts.keys(),
    ]);
    for (const key of userGenerations.keys()) {
      if (!activeUsers.has(key)) userGenerations.delete(key);
    }
  }
}

/**
 * 返回分类计数；同一用户同一偏好版本的并发查询合并为一次数据库调用。
 * TTL 到期允许重新查询，但在途结果仍被后续调用复用，避免惊群。
 */
export async function getNotificationCountsCached(
  userId: number,
  preferences: repository.NotificationPreferenceValues,
  database: AsyncQueryable,
): Promise<repository.NotificationCountsRow> {
  const nowMs = Date.now();
  const key = keyOf(userId, preferences);
  const cached = countsCache.get(key);
  if (cached && cached.expiresAt > nowMs) return cached.value;
  evictExpired(nowMs);

  const pending = pendingCounts.get(key);
  if (pending) return pending;

  const generation = generationOf(userId);
  inFlightUserCounts.set(userId, (inFlightUserCounts.get(userId) || 0) + 1);
  const promise = repository.countNotificationCategories(userId, preferences, database)
    .then((value) => {
      if (generationOf(userId) === generation) {
        evictExpired(Date.now());
        countsCache.set(key, { value, expiresAt: Date.now() + NOTIFICATION_COUNTS_TTL_MS });
      }
      return value;
    })
    .finally(() => {
      if (pendingCounts.get(key) === promise) pendingCounts.delete(key);
      const remaining = (inFlightUserCounts.get(userId) || 1) - 1;
      if (remaining > 0) {
        inFlightUserCounts.set(userId, remaining);
      } else {
        inFlightUserCounts.delete(userId);
      }
    });
  pendingCounts.set(key, promise);
  return promise;
}

/** 测试辅助：清空本进程缓存与代次，不触碰数据库。 */
export function resetNotificationCountsCacheForTests(): void {
  countsCache.clear();
  pendingCounts.clear();
  userGenerations.clear();
  inFlightUserCounts.clear();
}
