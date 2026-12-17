import type { Migration } from './types.js';

/**
 * 用例生成批次断点：每个成功批次单独落库，服务重启后按测试点覆盖复用，避免整单从头重跑。
 * - batch_key 由模式+文档+点集合+目标条数构成，同一任务内唯一；
 * - cases_json 保存该批已映射完成的用例，恢复时直接合并；
 * - 只保留成功行，失败批次不落库，恢复时自然重试。
 */
export const caseGenerationBatches: Migration = {
  version: 105,
  name: 'case-generation-batches',
  up(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS requirement_extraction_task_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      batch_key TEXT NOT NULL,
      mode TEXT NOT NULL,
      doc_key INTEGER,
      point_indexes TEXT NOT NULL,
      target INTEGER NOT NULL,
      status TEXT NOT NULL,
      cases_json TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_req_extract_task_batches_key
      ON requirement_extraction_task_batches(task_id, batch_key)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_req_extract_task_batches_task
      ON requirement_extraction_task_batches(task_id, status)`);
  },
};
