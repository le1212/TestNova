import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * AI 对话图片：附件独立表（随会话删除、未落库的临时上传可清理）+ 消息附件列。
 * 已建库补齐 ai_work_messages.attachments；新库由 schema 直接创建。
 */
export const aiChatImages: Migration = {
  version: 37,
  name: 'ai-chat-images',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        task_id INTEGER REFERENCES ai_work_tasks(id) ON DELETE SET NULL,
        storage_key TEXT NOT NULL,
        original_name TEXT NOT NULL DEFAULT '',
        mime TEXT NOT NULL DEFAULT 'image/png',
        size INTEGER NOT NULL DEFAULT 0,
        width INTEGER,
        height INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_ai_attachments_task ON ai_attachments(task_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_ai_attachments_owner ON ai_attachments(owner_user_id, id DESC)`);
    ensureColumns(db, 'ai_work_messages', [
      { name: 'attachments', definition: "TEXT NOT NULL DEFAULT '[]'" },
    ]);
  },
};
