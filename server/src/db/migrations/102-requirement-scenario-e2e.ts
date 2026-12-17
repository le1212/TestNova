import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

/**
 * 业务场景 E2E 用例关联（迁移 102）：
 * cases.scenario_id 非空表示该用例是串起场景全链路的端到端用例；
 * 场景删除时仅解绑（SET NULL），用例本身保留，避免测试资产随场景被级联删除。
 */
export const requirementScenarioE2e: Migration = {
  version: 102,
  name: 'requirement-scenario-e2e-case-link',
  up(db) {
    ensureColumns(db, 'cases', [
      { name: 'scenario_id', definition: 'INTEGER REFERENCES requirement_scenarios(id) ON DELETE SET NULL' },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_cases_scenario ON cases(scenario_id);`);
  },
};
