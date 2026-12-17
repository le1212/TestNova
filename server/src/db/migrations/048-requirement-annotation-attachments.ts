import type { Migration } from './types.js';

/**
 * 批注/留言的图片附件：与缺陷附件同一套「附件表为唯一事实 + 引用计数物理删除」的模式，
 * 文件复用 ATTACH_DIR（文件名全局唯一），读取走既有的 /execution/attachments/:name?token= 路由。
 * annotation_id / comment_id 允许同时为空 = 先上传后保存的孤儿记录，由 24 小时机会式清理兜底。
 */
export const requirementAnnotationAttachments: Migration = {
  version: 48,
  name: 'requirement-annotation-attachments',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS requirement_annotation_attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        annotation_id INTEGER REFERENCES requirement_annotations(id) ON DELETE CASCADE,
        comment_id INTEGER REFERENCES requirement_annotation_comments(id) ON DELETE CASCADE,
        storage_key TEXT NOT NULL,
        original_name TEXT NOT NULL DEFAULT '',
        mime TEXT NOT NULL DEFAULT '',
        size INTEGER NOT NULL DEFAULT 0,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_req_annotation_att_annotation ON requirement_annotation_attachments(annotation_id);
      CREATE INDEX IF NOT EXISTS idx_req_annotation_att_comment ON requirement_annotation_attachments(comment_id);
      CREATE INDEX IF NOT EXISTS idx_req_annotation_att_orphan ON requirement_annotation_attachments(created_at) WHERE annotation_id IS NULL AND comment_id IS NULL;
    `);
  },
};
