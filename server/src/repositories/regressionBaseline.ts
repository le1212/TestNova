/** 项目回归设置与核心回归基线。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

/* ---------------- 项目回归设置 ---------------- */

export interface ProjectRegressionSettingsRow {
  project_id: number;
  core_baseline_enabled: number;
  core_baseline_max: number;
  updated_at?: string;
}

export async function findProjectRegressionSettingsRow(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectRegressionSettingsRow | undefined> {
  return database.get<ProjectRegressionSettingsRow>(
    `SELECT * FROM regression_settings WHERE project_id = ?`,
    [projectId],
  );
}

export async function upsertProjectRegressionSettings(
  input: { projectId: number; coreBaselineEnabled: boolean; coreBaselineMax: number },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    INSERT INTO regression_settings (project_id, core_baseline_enabled, core_baseline_max, updated_at)
    VALUES (?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(project_id) DO UPDATE SET
      core_baseline_enabled = excluded.core_baseline_enabled,
      core_baseline_max = excluded.core_baseline_max,
      updated_at = excluded.updated_at
  `, [input.projectId, input.coreBaselineEnabled ? 1 : 0, input.coreBaselineMax]);
}

/* ---------------- 核心回归基线 ---------------- */

export interface BaselineCase {
  id: number;
  title: string;
  priority: string;
  module_name: string | null;
  reason: string;
}

interface BaselineRow {
  id: number;
  title: string;
  priority: string;
  module_name: string | null;
  tags: string;
}

function parseTags(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
  } catch {
    return [];
  }
}

function baselineReason(row: BaselineRow): string {
  if (row.priority === 'P0' || row.priority === 'P1') return `核心回归基线（${row.priority}）`;
  if (parseTags(row.tags).some((tag) => /^regression$|^回归$/i.test(tag.trim()))) return '回归标签';
  return '近 30 天失败用例';
}

export async function listBaselineCases(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<BaselineCase[]> {
  const rows = await database.all<BaselineRow>(`
    SELECT c.id, c.title, c.priority, c.tags,
      COALESCE(m3.name, m2.name, m1.name) AS module_name
    FROM cases c
    LEFT JOIN modules m1 ON m1.id = c.module_id
    LEFT JOIN modules m2 ON m2.id = m1.parent_id
    LEFT JOIN modules m3 ON m3.id = m2.parent_id
    WHERE c.project_id = ? AND c.deleted_at IS NULL AND c.status = 'active'
      AND (
        c.priority IN ('P0', 'P1')
        OR LOWER(c.tags) LIKE '%"regression"%'
        OR c.tags LIKE '%"回归"%'
        OR EXISTS (
          SELECT 1 FROM exec_records er
          WHERE er.case_id = c.id AND er.result = 'failed'
            AND er.executed_at >= datetime('now', '-30 days', 'localtime')
        )
      )
    ORDER BY CASE c.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, c.id DESC
    LIMIT ?
  `, [projectId, limit]);
  return rows.map((row) => ({
    id: Number(row.id),
    title: String(row.title || ''),
    priority: String(row.priority || ''),
    module_name: row.module_name ?? null,
    reason: baselineReason(row),
  }));
}

