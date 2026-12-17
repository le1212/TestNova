/** 版本风险登记：独立仓储文件，避免 versions 主仓储超限。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

export interface VersionRiskRow {
  id: number;
  version_id: number;
  title: string;
  level: string;
  status: string;
  mitigation: string | null;
  owner: string | null;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
  creator_name: string | null;
  [_key: string]: unknown;
}

export interface VersionRiskInput {
  versionId: number;
  title: string;
  level: string;
  status: string;
  mitigation: string | null;
  owner: string | null;
  createdByUserId: number | null;
}

export type VersionRiskPatch = Partial<Pick<VersionRiskInput, 'title' | 'level' | 'status' | 'mitigation' | 'owner'>>;

export async function listVersionRisks(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionRiskRow[]> {
  return database.all<VersionRiskRow>(`
    SELECT r.*, u.display_name AS creator_name
    FROM version_risks r LEFT JOIN users u ON u.id = r.created_by_user_id
    WHERE r.version_id = ?
    ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'mitigated' THEN 1 ELSE 2 END, r.id DESC
  `, [versionId]);
}

export async function findVersionRisk(
  riskId: number,
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionRiskRow | undefined> {
  return database.get<VersionRiskRow>(`SELECT * FROM version_risks WHERE id = ? AND version_id = ?`, [riskId, versionId]);
}

export async function findVersionRiskById(
  riskId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionRiskRow | undefined> {
  return database.get<VersionRiskRow>(`SELECT * FROM version_risks WHERE id = ?`, [riskId]);
}

export async function insertVersionRisk(
  input: VersionRiskInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO version_risks (version_id, title, level, status, mitigation, owner, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [input.versionId, input.title, input.level, input.status, input.mitigation, input.owner, input.createdByUserId],
  );
  return result.lastInsertRowid;
}

const RISK_PATCH_COLUMNS = ['title', 'level', 'status', 'mitigation', 'owner'] as const;

export async function updateVersionRisk(
  riskId: number,
  patch: VersionRiskPatch,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const columns = RISK_PATCH_COLUMNS.filter((column) => patch[column] !== undefined);
  if (!columns.length) return 0;
  const updates = columns.map((column) => `${column} = ?`).join(', ');
  const result = await database.run(
    `UPDATE version_risks SET ${updates}, updated_at = ? WHERE id = ?`,
    [...columns.map((column) => patch[column] as string | null), updatedAt, riskId],
  );
  return result.changes;
}

export async function deleteVersionRisk(riskId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM version_risks WHERE id = ?`, [riskId]);
  return result.changes;
}
