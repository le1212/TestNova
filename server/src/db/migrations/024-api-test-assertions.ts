import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/** 接口测试：用例断言配置与历史运行结果判定。 */
export const apiTestAssertions: Migration = {
  version: 24,
  name: 'api-test-assertions',
  up(db) {
    ensureColumns(db, 'api_cases', [
      { name: 'assertions', definition: "TEXT NOT NULL DEFAULT '[]'" },
    ]);
    ensureColumns(db, 'api_history', [
      { name: 'result', definition: 'TEXT' },
      { name: 'assertion_summary', definition: 'TEXT' },
    ]);
  },
};
