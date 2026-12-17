import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 自愈：部分早期库在迁移 010 开发期间创建，execution_drafts 缺少 attachments 列
 * （列后来才补进该迁移文件，对已应用 v10 的库不生效），导致草稿保存报错。
 */
export const executionDraftAttachmentsRepair: Migration = {
  version: 26,
  name: 'execution-drafts-attachments-repair',
  up(db) {
    ensureColumns(db, 'execution_drafts', [
      { name: 'attachments', definition: "TEXT NOT NULL DEFAULT '[]'" },
    ]);
  },
};
