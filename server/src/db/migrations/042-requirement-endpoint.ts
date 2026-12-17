import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 需求文档的端归属：需求点级端字段（requirement_points.endpoint_id）实际未被使用，
 * 而端信息的可靠锚点在文档粒度（本项目 5 份文档即按端拆分）。
 * 增加文档级端后，需求点的生效端 = 点级覆盖 > 用例推导 > 文档继承。
 */
export const requirementEndpoint: Migration = {
  version: 42,
  name: 'requirement-endpoint',
  up(db) {
    ensureColumns(db, 'requirements', [
      { name: 'endpoint_id', definition: 'INTEGER REFERENCES project_endpoints(id) ON DELETE SET NULL' },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_requirements_endpoint ON requirements(endpoint_id);`);
  },
};
