import type { Migration } from './types.js';

/**
 * 决策模型（Jev System One）运行留痕：每次决策调用（缺陷质量检查、执行失败分流）落一条，
 * 记录实际发送的 state 快照与参与字段的 source_hash——后者用于「缺陷已更新、结果已过期」的派生式判定，
 * 与 requirement_doc_summaries 同一失效思路，无需在每个编辑入口埋失效钩子。
 */
const DECISION_RUNS_SQL = `
CREATE TABLE IF NOT EXISTS decision_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scenario TEXT NOT NULL,
  scenario_version TEXT NOT NULL,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  state_snapshot TEXT NOT NULL,
  source_hash TEXT NOT NULL DEFAULT '',
  output_json TEXT NOT NULL DEFAULT '{}',
  model TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'succeeded',
  latency_ms INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_decision_runs_entity ON decision_runs(entity_type, entity_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_decision_runs_scenario ON decision_runs(scenario, created_at DESC);
`;

export const decisionRuns: Migration = {
  version: 73,
  name: 'decision-runs',
  up(db) {
    db.exec(DECISION_RUNS_SQL);
  },
};
