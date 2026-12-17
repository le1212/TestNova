import type { Migration } from './types.js';

/**
 * 批注留言的回复与提及：
 * reply_to_id 支撑「点击某条留言回复」的引用关系，mentions 存被 @ 的用户 id（JSON 数组），
 * 两者都是通知提醒的依据。内容里的 @记号 仍按原文存储，渲染时高亮。
 */
export const requirementAnnotationCommentReply: Migration = {
  version: 51,
  name: 'requirement-annotation-comment-reply',
  up(db) {
    db.exec(`
      ALTER TABLE requirement_annotation_comments ADD COLUMN reply_to_id INTEGER REFERENCES requirement_annotation_comments(id) ON DELETE SET NULL;
      ALTER TABLE requirement_annotation_comments ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]';
      CREATE INDEX IF NOT EXISTS idx_req_annotation_comments_reply ON requirement_annotation_comments(reply_to_id);
    `);
  },
};
