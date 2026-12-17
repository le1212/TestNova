import type { Migration } from './types.js';

/**
 * 需求原文批注：划重点（高亮）与选中评论。
 * 锚点同时保存「章节 + 字符区间」与「原文引用 + 前后文」，前者用于精确定位，
 * 后者在文档内容变动导致偏移漂移时兜底重新定位。
 */
export const requirementAnnotations: Migration = {
  version: 40,
  name: 'requirement-annotations',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS requirement_annotations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        section_id TEXT NOT NULL,
        section_title TEXT NOT NULL DEFAULT '',
        quote TEXT NOT NULL,
        prefix TEXT NOT NULL DEFAULT '',
        suffix TEXT NOT NULL DEFAULT '',
        start_offset INTEGER NOT NULL DEFAULT 0,
        end_offset INTEGER NOT NULL DEFAULT 0,
        color TEXT NOT NULL DEFAULT 'yellow',
        note TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_req_annotations_doc ON requirement_annotations(requirement_id, section_id, start_offset);

      CREATE TABLE IF NOT EXISTS requirement_annotation_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        annotation_id INTEGER NOT NULL REFERENCES requirement_annotations(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        author TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_req_annotation_comments ON requirement_annotation_comments(annotation_id, id);
    `);
  },
};
