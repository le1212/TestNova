import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

/**
 * 测试点升级为「测试设计对象」，并打通用例级追溯：
 *
 * - 测试点不再只有一句话 detail：补前置条件、方法、数据/条件、预期、设计方法、优先级、
 *   需求原文依据与定位，AI 生成用例时才能拿到可执行信息，而不是靠模型按经验补全。
 * - case_test_points 记录「用例 ↔ 测试点」多对多关联：一条场景用例可以覆盖多个测试条件，
 *   覆盖统计也从需求点级下沉到测试点级（每个测试点是否至少有一条用例）。
 * - quality_status 只做质量标记（complete/incomplete/unknown），不阻塞落库；存量行标记 unknown，
 *   由后续提取/维护逐步补齐，避免对历史数据做不可靠的猜测式回填。
 */
export const testPointDesignStructure: Migration = {
  version: 100,
  name: 'test-point-design-structure',
  up(db) {
    ensureColumns(db, 'test_points', [
      { name: 'priority', definition: 'TEXT' },
      { name: 'technique', definition: 'TEXT' },
      { name: 'precondition', definition: 'TEXT' },
      { name: 'method', definition: 'TEXT' },
      { name: 'test_data', definition: 'TEXT' },
      { name: 'expected', definition: 'TEXT' },
      { name: 'source_excerpt', definition: 'TEXT' },
      { name: 'source_ref', definition: 'TEXT' },
      { name: 'quality_status', definition: "TEXT NOT NULL DEFAULT 'unknown'" },
    ]);
    db.exec(`
      CREATE TABLE IF NOT EXISTS case_test_points (
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        test_point_id INTEGER NOT NULL REFERENCES test_points(id) ON DELETE CASCADE,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source TEXT NOT NULL DEFAULT 'ai',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        PRIMARY KEY (case_id, test_point_id)
      );
      CREATE INDEX IF NOT EXISTS idx_case_test_points_point ON case_test_points(test_point_id, case_id);
      CREATE INDEX IF NOT EXISTS idx_case_test_points_project ON case_test_points(project_id, created_at);
    `);
  },
};
