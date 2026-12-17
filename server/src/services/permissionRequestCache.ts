/**
 * 异步权限判定的请求级缓存：与 SQLite 同步缓存同口径，生命周期仅限一次 HTTP 请求。
 * 缓存按数据库实例分桶，隔离测试库互不污染；无请求上下文时每次直查。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AsyncQueryable } from '../db/async.js';

const scopes = new WeakMap<AsyncQueryable, AsyncLocalStorage<Map<string, boolean | number | null>>>();

function scope(database: AsyncQueryable): AsyncLocalStorage<Map<string, boolean | number | null>> {
  let current = scopes.get(database);
  if (!current) {
    current = new AsyncLocalStorage<Map<string, boolean | number | null>>();
    scopes.set(database, current);
  }
  return current;
}

export async function runInPermissionScopeAsync<T>(handler: () => Promise<T>, database: AsyncQueryable): Promise<T> {
  return scope(database).run(new Map(), handler);
}

export function getCachedPermission(database: AsyncQueryable, key: string): boolean | number | null | undefined {
  return scope(database).getStore()?.get(key);
}

export function setCachedPermission(database: AsyncQueryable, key: string, value: boolean | number | null): void {
  scope(database).getStore()?.set(key, value);
}
