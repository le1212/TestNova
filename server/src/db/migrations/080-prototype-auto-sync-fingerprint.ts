import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 原型自动同步（定时监视）：记录上次同步时包源的内容指纹。
 * 拉包前比对指纹，包源无变化就跳过，避免定时器每小时刷出内容相同的空版本。
 * 指纹是可再生缓存：清空只会导致下一次自动同步多做一次版本更替，无数据风险。
 */
export const prototypeAutoSyncFingerprint: Migration = {
  version: 80,
  name: 'prototype-auto-sync-fingerprint',
  up(db) {
    ensureColumns(db, 'prototypes', [
      { name: 'sync_fingerprint', definition: "TEXT NOT NULL DEFAULT ''" },
    ]);
  },
};
