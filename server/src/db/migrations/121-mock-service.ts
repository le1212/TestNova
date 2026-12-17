import type { Migration } from './types.js';

/**
 * Mock 服务（对标 MeterSphere「接口测试 → Mock 服务」）：
 * - mock_scenarios：Mock 场景（一组规则的容器），token 为调用凭据（对标 MeterSphere Mock URL
 *   带 uuid 防猜解），调用地址形如 /mock/<token>/任意路径。
 * - mock_rules：响应规则。conditions 按 priority 取首个全条件命中的规则；
 *   操作符语义与 automationShared.assertValue 六种一致（单一来源，勿另造）。
 * - hit_count：数据面命中计数，供前端排查「为什么没匹配上」。
 */
export const mockService: Migration = {
  version: 121,
  name: 'mock-service',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS mock_scenarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_mock_scenarios_project ON mock_scenarios(project_id);

      CREATE TABLE IF NOT EXISTS mock_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scenario_id INTEGER NOT NULL REFERENCES mock_scenarios(id) ON DELETE CASCADE,
        priority INTEGER NOT NULL DEFAULT 100,
        name TEXT NOT NULL DEFAULT '',
        conditions TEXT NOT NULL DEFAULT '[]',
        response_status INTEGER NOT NULL DEFAULT 200,
        response_headers TEXT NOT NULL DEFAULT '{}',
        response_body TEXT NOT NULL DEFAULT '',
        response_body_type TEXT NOT NULL DEFAULT 'json' CHECK (response_body_type IN ('json', 'text', 'xml', 'html')),
        delay_ms INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_mock_rules_scenario ON mock_rules(scenario_id, priority);
    `);
  },
};
