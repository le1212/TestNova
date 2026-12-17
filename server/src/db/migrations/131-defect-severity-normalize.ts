import type { Migration } from './types.js';

/**
 * 存量缺陷严重度归一：历史导入把禅道 S1-S4 原样落库，而系统枚举只有
 * critical/high/medium/low，列表显示成裸「S3」且色点没有对应样式。
 * 只修已知的 S 档，不改其它取值（避免误改外部系统自定义口径）。
 */
export const defectSeverityNormalize: Migration = {
  version: 131,
  name: 'defect-severity-normalize',
  up(db) {
    db.exec(`
      UPDATE defects SET severity = CASE severity
        WHEN 'S1' THEN 'critical'
        WHEN 'S2' THEN 'high'
        WHEN 'S3' THEN 'medium'
        WHEN 'S4' THEN 'low'
      END
      WHERE severity IN ('S1', 'S2', 'S3', 'S4');
    `);
  },
};
