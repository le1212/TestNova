import type { Migration } from './types.js';

/**
 * 用例 AI 改进稿：以可执行性检查结论为诊断的生成式起草留痕（镜像 defect_ai_suggestions）。
 * 草稿必须经人工预览、逐字段确认后才写回用例本体；status 记录 draft → applied 的去向，
 * decision_run_id 关联依据的检查结论，保证「为什么改」可追溯。
 */
const CASE_AI_SUGGESTIONS_SQL = `
CREATE TABLE IF NOT EXISTS case_ai_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  decision_run_id INTEGER REFERENCES decision_runs(id) ON DELETE SET NULL,
  input_snapshot TEXT NOT NULL,
  output_json TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  applied_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  applied_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_case_ai_suggestions_case ON case_ai_suggestions(case_id, id DESC);
`;

export const caseAiSuggestions: Migration = {
  version: 74,
  name: 'case-ai-suggestions',
  up(db) {
    db.exec(CASE_AI_SUGGESTIONS_SQL);
  },
};
