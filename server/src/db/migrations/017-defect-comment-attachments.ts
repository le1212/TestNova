import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

export const defectCommentAttachments: Migration = {
  version: 17,
  name: '缺陷评论附件',
  up(db) {
    ensureColumns(db, 'defect_comments', [{ name: 'attachments', definition: "TEXT NOT NULL DEFAULT '[]'" }]);
  },
};
