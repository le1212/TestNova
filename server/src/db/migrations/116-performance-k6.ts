import type { Migration } from './types.js';

/**
 * 性能测试模块（对标 Grafana k6 官方运行模型）：
 * - performance_scenarios：压测场景（k6 JS 脚本 + options_json 压力配置）。
 * - performance_runs：每次运行的事实记录。summary_json 存 k6 --summary-export 汇总
 *   （metrics.values 聚合值 + thresholds 判定），series_json 存采样后的时间序列
 *   （源 NDJSON 落盘 data/workspace/performance/<runId>.ndjson 留档）。
 * - 约定：脚本体禁止写 export const options，压力配置由 UI 表单生成 options_json，
 *   运行时注入脚本头部，避免 k6 双重声明冲突。
 */
export const performanceK6: Migration = {
  version: 116,
  name: 'performance-k6',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS performance_scenarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        script TEXT NOT NULL DEFAULT '',
        options_json TEXT NOT NULL DEFAULT '{}',
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(project_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_performance_scenarios_project
        ON performance_scenarios(project_id);

      CREATE TABLE IF NOT EXISTS performance_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scenario_id INTEGER REFERENCES performance_scenarios(id) ON DELETE SET NULL,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'passed', 'failed', 'canceled', 'error')),
        exit_code INTEGER,
        duration_ms INTEGER,
        summary_json TEXT NOT NULL DEFAULT '{}',
        series_json TEXT NOT NULL DEFAULT '[]',
        thresholds_ok INTEGER,
        error TEXT,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_performance_runs_project
        ON performance_runs(project_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_performance_runs_scenario
        ON performance_runs(scenario_id, created_at);
    `);
  },
};
