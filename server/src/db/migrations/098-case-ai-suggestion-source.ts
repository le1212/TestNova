import type { Migration } from './types.js';
import { ensureColumns, ensureIndex } from '../migrationUtils.js';

/**
 * 用例 AI 改进稿区分诊断来源。
 *
 * 背景：改进稿原先只来自「可执行性检查」（decision_run_id 必填的语义）。新增「基于执行记录备注」
 * 后，同一张草稿表要容纳两种来源：可执行性检查（source=executability_check，默认值兼容存量）
 * 与执行证据（source=execution_evidence，decision_run_id 为空）。evidence_json 记录本次引用的
 * 执行记录 id、快照一致性与分类结论，用于审计「为什么改」。
 */
export const caseAiSuggestionSource: Migration = {
  version: 98,
  name: 'case-ai-suggestion-source',
  up(db) {
    ensureColumns(db, 'case_ai_suggestions', [
      { name: 'source', definition: "TEXT NOT NULL DEFAULT 'executability_check'" },
      { name: 'evidence_json', definition: 'TEXT' },
    ]);
    ensureIndex(db, `CREATE INDEX IF NOT EXISTS idx_case_ai_suggestions_case_source ON case_ai_suggestions(case_id, source, id DESC)`);
  },
};
