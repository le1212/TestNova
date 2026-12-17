import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 缺陷导入导出（禅道格式）：
 * - defects.external_no：禅道「缺陷编号」列的落库键，导入时用于唯一匹配（更新/跳过），导出时原样带回。
 *   系统编号 defect_no 保持自治生成，不拿禅道编号当系统键（两套编号语义不同）。
 * - defects.import_batch_id：标记缺陷来源批次，撤销时按批次定位（与 cases.import_batch_id 同语义）。
 * - import_sessions/import_batches.kind：区分 case（存量）与 defect 会话/批次，撤销与历史列表按域过滤。
 *   各列都经 ensureColumns 幂等加列，存量行默认 'case' / NULL，不需要数据回填。
 */
export const defectImportExport: Migration = {
  version: 86,
  name: 'defect-import-export',
  up(db) {
    ensureColumns(db, 'defects', [
      { name: 'external_no', definition: 'TEXT' },
      { name: 'import_batch_id', definition: 'INTEGER REFERENCES import_batches(id) ON DELETE SET NULL' },
    ]);
    ensureColumns(db, 'import_sessions', [
      { name: 'kind', definition: "TEXT NOT NULL DEFAULT 'case'" },
    ]);
    ensureColumns(db, 'import_batches', [
      { name: 'kind', definition: "TEXT NOT NULL DEFAULT 'case'" },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_defects_external_no ON defects(project_id, external_no);`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_defects_import_batch ON defects(import_batch_id);`);
  },
};
