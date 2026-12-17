import type { Migration } from './types.js';

/**
 * 需求业务场景：场景是需求点的有序串联（跨模块），覆盖口径仍由需求点是否有用例派生。
 * requirement_point_id 可空：未挂到需求点的步骤以 label 保留（自由步骤），删除需求点后不丢步骤。
 */
export const requirementScenarios: Migration = {
  version: 36,
  name: 'requirement-scenarios',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS requirement_scenarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'main',
        description TEXT,
        sort INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_requirement_scenarios_doc ON requirement_scenarios(requirement_id);

      CREATE TABLE IF NOT EXISTS requirement_scenario_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scenario_id INTEGER NOT NULL REFERENCES requirement_scenarios(id) ON DELETE CASCADE,
        requirement_point_id INTEGER REFERENCES requirement_points(id) ON DELETE SET NULL,
        label TEXT NOT NULL DEFAULT '',
        position INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_req_scenario_items_scenario ON requirement_scenario_items(scenario_id);
      CREATE INDEX IF NOT EXISTS idx_req_scenario_items_point ON requirement_scenario_items(requirement_point_id);
    `);
  },
};
