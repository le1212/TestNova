import type { Migration } from './types.js';

/** 缺陷附件升级为一等数据：独立表可审计、可安全删除，snapshot.attachments 冻结为只读历史。 */
export const defectAttachments: Migration = {
  version: 30,
  name: 'defect-attachments',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS defect_attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
        storage_key TEXT NOT NULL,
        filename TEXT NOT NULL,
        mime TEXT,
        size INTEGER,
        uploaded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        UNIQUE(defect_id, storage_key)
      );
      CREATE INDEX IF NOT EXISTS idx_defect_attachments_defect ON defect_attachments(defect_id, id);
      CREATE INDEX IF NOT EXISTS idx_defect_attachments_storage ON defect_attachments(storage_key);
    `);
    // 回填存量：snapshot.attachments 是唯一的既有来源，上传时间以缺陷创建时间近似，上传人记报告人。
    const defects = db.prepare(`SELECT id, reporter_user_id, created_at, snapshot FROM defects`).all() as Array<{ id: number; reporter_user_id: number | null; created_at: string | null; snapshot: string }>;
    const insert = db.prepare(`INSERT OR IGNORE INTO defect_attachments (defect_id, storage_key, filename, mime, size, uploaded_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const defect of defects) {
      let attachments: Array<{ stored_name?: string; name?: string; mime?: string; size?: number }> = [];
      try { attachments = JSON.parse(defect.snapshot || '{}')?.attachments || []; } catch { attachments = []; }
      for (const item of attachments) {
        if (!item?.stored_name) continue;
        insert.run(defect.id, String(item.stored_name), String(item.name || item.stored_name), item.mime || null, item.size ?? null, defect.reporter_user_id ?? null, defect.created_at || '');
      }
    }
  },
};
