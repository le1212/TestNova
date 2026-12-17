import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

export const mcpRequirementsCases: Migration = {
  version: 7,
  name: 'add-mcp-requirement-and-case-columns',
  up(db) {
    ensureColumns(db, 'mcp_configs', [
      { name: 'transport_type', definition: "TEXT NOT NULL DEFAULT 'http'" },
      { name: 'command', definition: 'TEXT' },
      { name: 'args', definition: 'TEXT' },
      { name: 'updated_at', definition: 'TEXT' },
      { name: 'env', definition: "TEXT NOT NULL DEFAULT '{}'" },
    ]);
    ensureColumns(db, 'requirements', [
      { name: 'raw_content', definition: 'TEXT' },
    ]);
    ensureColumns(db, 'requirement_points', [
      { name: 'endpoint_id', definition: 'INTEGER REFERENCES project_endpoints(id) ON DELETE SET NULL' },
      { name: 'business_domain_id', definition: 'INTEGER REFERENCES business_domains(id) ON DELETE SET NULL' },
    ]);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_requirement_points_endpoint ON requirement_points(endpoint_id);
      CREATE INDEX IF NOT EXISTS idx_requirement_points_domain ON requirement_points(business_domain_id);
    `);
    ensureColumns(db, 'cases', [
      { name: 'deleted_at', definition: 'TEXT' },
      { name: 'requirement_point_id', definition: 'INTEGER REFERENCES requirement_points(id) ON DELETE SET NULL' },
      { name: 'endpoint_id', definition: 'INTEGER REFERENCES project_endpoints(id) ON DELETE SET NULL' },
      { name: 'business_domain_id', definition: 'INTEGER REFERENCES business_domains(id) ON DELETE SET NULL' },
    ]);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cases_requirement_point ON cases(requirement_point_id);
      CREATE INDEX IF NOT EXISTS idx_cases_endpoint ON cases(project_id, endpoint_id);
      CREATE INDEX IF NOT EXISTS idx_cases_business_domain ON cases(project_id, business_domain_id);
    `);
  },
};
