import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 原型同步源升级为「父级目录 + 子目录关键词」监视模式：
 * 设计侧每次出包都是带时间戳的新子目录（如 …【标注】xx-20260917 11.25_1791600127657），
 * 固定精确路径 sync_source_path 一出新包即失效。监视模式下：
 * - sync_parent_path = 父级目录；sync_keyword = 子目录名关键词（不区分大小写包含匹配）；
 * - 同步时动态解析关键词命中的最新子目录（按 mtime），并把解析结果回写 sync_source_path 供展示。
 * 两个字段同时为空 = 传统精确路径模式，两者互不干扰。
 */
export const prototypeSyncWatch: Migration = {
  version: 78,
  name: 'prototype-sync-watch',
  up(db) {
    ensureColumns(db, 'prototypes', [
      { name: 'sync_parent_path', definition: "TEXT NOT NULL DEFAULT ''" },
      { name: 'sync_keyword', definition: "TEXT NOT NULL DEFAULT ''" },
    ]);
  },
};
