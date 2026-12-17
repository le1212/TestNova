/** 缺陷仓储 · 关注者写/SLA/事件/质量门/导出/分享/禅道/AI/模板/meta。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';
import { placeholders, inClause } from './sql.js';
import { listProjectModuleBriefRows } from '../../modtree/public.js';
import { findDecisionRunCreatedAtRow } from '../../decisions/public.js';
import type { DefectRow } from './types.js';

export async function insertWatcher(defectId: number, userId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`INSERT OR IGNORE INTO defect_watchers (defect_id, user_id) VALUES (?, ?)`, [defectId, userId]);
}

export async function deleteWatcher(defectId: number, userId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM defect_watchers WHERE defect_id = ? AND user_id = ?`, [defectId, userId]);
}

export async function findActiveUser(userId: number, database: AsyncQueryable = asyncDb): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(`SELECT id FROM users WHERE id = ? AND status='active'`, [userId]);
}

/* ---------------- 报表读取 ---------------- */

export async function findDefectSlaRow(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(
    `SELECT id, status, created_at, first_response_at, resolved_at, verified_at, target_fix_date, sla_paused_seconds
     FROM defects WHERE id = ? AND deleted_at IS NULL`,
    [id],
  );
}

export async function listDefectEvents(defectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT e.*, COALESCE(u.display_name, u.username, '系统') AS user_name
     FROM defect_events e LEFT JOIN users u ON u.id = e.user_id
     WHERE e.defect_id = ? ORDER BY e.id DESC`,
    [defectId],
  );
}

export async function listDefectFlow(defectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT a.*, COALESCE(ab.display_name, ab.username, '系统') AS assigned_by_name,
      COALESCE(at.display_name, at.username, '未指派') AS assigned_to_name
     FROM defect_node_assignments a
     LEFT JOIN users ab ON ab.id = a.assigned_by_user_id
     LEFT JOIN users at ON at.id = a.assigned_to_user_id
     WHERE a.defect_id = ? ORDER BY a.id ASC`,
    [defectId],
  );
}

export async function getQualityGateCounts(projectId: number, openStatuses: string[], database: AsyncQueryable = asyncDb): Promise<{ p0p1: number; overdue: number; pendingVerification: number }> {
  const row = await database.get<DefectRow>(
    `SELECT
      COALESCE(SUM(CASE WHEN ${inClause('status', openStatuses)} AND priority IN ('P0','P1') THEN 1 ELSE 0 END), 0) AS p0p1,
      COALESCE(SUM(CASE WHEN ${inClause('status', openStatuses)} AND target_fix_date IS NOT NULL AND date(target_fix_date) < date('now','localtime') THEN 1 ELSE 0 END), 0) AS overdue,
      COALESCE(SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END), 0) AS pending_verification
     FROM defects WHERE project_id = ? AND deleted_at IS NULL`,
    [...openStatuses, ...openStatuses, projectId],
  );
  return {
    p0p1: Number(row?.p0p1 || 0),
    overdue: Number(row?.overdue || 0),
    pendingVerification: Number(row?.pending_verification || 0),
  };
}

export async function listDefectExportRows(projectId: number, statuses: string[], keyword: string, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  const clauses = ['d.project_id = ?', 'd.deleted_at IS NULL'];
  const params: SqlParam[] = [projectId];
  if (statuses.length) {
    clauses.push(`d.status IN (${placeholders(statuses)})`);
    params.push(...statuses);
  }
  if (keyword) {
    clauses.push('(d.title LIKE ? OR d.defect_no LIKE ? OR d.description LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }
  return database.all<DefectRow>(
    `SELECT d.defect_no, d.external_no, d.title, d.description, d.status, d.severity, d.priority, d.defect_type,
      d.environment, d.snapshot, d.resolution_type, d.target_fix_date, d.labels, d.custom_fields, d.created_at, d.updated_at,
      au.display_name AS assignee_name, ru.display_name AS reporter_name,
      fv.name AS found_version_name, fxv.name AS fixed_version_name,
      (SELECT m.name FROM modules m WHERE m.id = json_extract(d.snapshot, '$.module_id')) AS module_name
    FROM defects d
    LEFT JOIN users au ON au.id = d.assignee_user_id
    LEFT JOIN users ru ON ru.id = d.reporter_user_id
    LEFT JOIN versions fv ON fv.id = d.found_in_version_id
    LEFT JOIN versions fxv ON fxv.id = d.fixed_in_version_id
    WHERE ${clauses.join(' AND ')} ORDER BY d.id DESC`,
    params,
  );
}

/* ---------------- 分享 ---------------- */

export async function listDefectShares(defectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT ds.id, ds.expires_at, ds.created_by_user_id, ds.created_at, ds.revoked_at, u.name AS creator_name
     FROM defect_shares ds LEFT JOIN users u ON u.id = ds.created_by_user_id
     WHERE ds.defect_id = ? ORDER BY ds.id DESC`,
    [defectId],
  );
}

export async function insertDefectShare(input: {
  defectId: number;
  tokenHash: string;
  expiresAt: string | null;
  passwordHash: string | null;
  createdByUserId: number | null;
}, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `INSERT INTO defect_shares (defect_id, token_hash, expires_at, password_hash, created_by_user_id) VALUES (?, ?, ?, ?, ?)`,
    [input.defectId, input.tokenHash, input.expiresAt, input.passwordHash, input.createdByUserId],
  );
}

export async function revokeDefectShare(id: number, revokedAt: string, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`UPDATE defect_shares SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, [revokedAt, id]);
  return result.changes;
}

export async function findLiveShareByTokenHash(tokenHash: string, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(
    `SELECT ds.* FROM defect_shares ds WHERE ds.token_hash = ? AND ds.revoked_at IS NULL AND (ds.expires_at IS NULL OR ds.expires_at > datetime('now','localtime'))`,
    [tokenHash],
  );
}

/* ---------------- 禅道连接 ---------------- */

export async function findZentaoConnection(projectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(`SELECT * FROM zentao_connections WHERE project_id = ?`, [projectId]);
}

export async function insertZentaoConnection(input: {
  projectId: number;
  baseUrl: string;
  apiCode: string;
  apiKeyEncrypted: string;
  productId: number;
  createdByUserId: number | null;
}, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `INSERT INTO zentao_connections (project_id, base_url, api_code, api_key_encrypted, product_id, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?)`,
    [input.projectId, input.baseUrl, input.apiCode, input.apiKeyEncrypted, input.productId, input.createdByUserId],
  );
}

export async function updateZentaoConnection(input: {
  id: number;
  baseUrl: string;
  apiCode: string;
  productId: number;
  apiKeyEncrypted?: string;
  updatedAt: string;
}, database: AsyncQueryable = asyncDb): Promise<void> {
  if (input.apiKeyEncrypted === undefined) {
    await database.run(
      `UPDATE zentao_connections SET base_url = ?, api_code = ?, product_id = ?, enabled = 1, last_sync_status = 'idle', last_error = NULL, updated_at = ? WHERE id = ?`,
      [input.baseUrl, input.apiCode, input.productId, input.updatedAt, input.id],
    );
    return;
  }
  await database.run(
    `UPDATE zentao_connections SET base_url = ?, api_code = ?, api_key_encrypted = ?, product_id = ?, enabled = 1, last_sync_status = 'idle', last_error = NULL, updated_at = ? WHERE id = ?`,
    [input.baseUrl, input.apiCode, input.apiKeyEncrypted, input.productId, input.updatedAt, input.id],
  );
}

export async function deleteZentaoConnection(projectId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM zentao_connections WHERE project_id = ?`, [projectId]);
}

/* ---------------- AI 建议 ---------------- */

export async function updateDefectAiFields(input: {
  id: number;
  title: string;
  description: string;
  severity: string;
  priority: string;
  updatedAt: string;
}, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `UPDATE defects SET title = ?, description = ?, severity = ?, priority = ?, updated_at = ? WHERE id = ?`,
    [input.title, input.description, input.severity, input.priority, input.updatedAt, input.id],
  );
}

export async function markDefectSuggestionApplied(input: {
  suggestionId: number;
  defectId: number;
  userId: number | null;
  appliedAt: string;
}, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `UPDATE defect_ai_suggestions SET status = 'applied', applied_by_user_id = ?, applied_at = ? WHERE id = ? AND defect_id = ?`,
    [input.userId, input.appliedAt, input.suggestionId, input.defectId],
  );
}

export async function findDecisionRunCreatedAt(runId: number, database: AsyncQueryable = asyncDb): Promise<string | null> {
  const row = await findDecisionRunCreatedAtRow(runId, database);
  return row?.created_at || null;
}

/* ---------------- 模板 ---------------- */

export async function listDefectTemplates(projectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT id, name, defect_type, fields, custom_fields FROM defect_templates WHERE project_id = ? ORDER BY id DESC`,
    [projectId],
  );
}

export async function insertDefectTemplate(input: {
  projectId: number;
  name: string;
  defectType: string | null;
  fields: string;
  customFields: string;
  createdByUserId: number | null;
}, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `INSERT INTO defect_templates (project_id, name, defect_type, fields, custom_fields, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?)`,
    [input.projectId, input.name, input.defectType, input.fields, input.customFields, input.createdByUserId],
  );
  return result.lastInsertRowid;
}

export async function updateDefectTemplate(input: {
  id: number;
  name: string | null;
  defectType: string | null;
  fields: string | null;
  customFields: string | null;
  updatedAt: string;
}, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `UPDATE defect_templates SET name = COALESCE(?, name), defect_type = COALESCE(?, defect_type), fields = COALESCE(?, fields), custom_fields = COALESCE(?, custom_fields), updated_at = ? WHERE id = ?`,
    [input.name, input.defectType, input.fields, input.customFields, input.updatedAt, input.id],
  );
  return result.changes;
}

export async function deleteDefectTemplate(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM defect_templates WHERE id = ?`, [id]);
  return result.changes;
}

/* ---------------- 元数据 ---------------- */

export async function listMetaUsers(projectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT u.id, u.username, u.display_name, u.role
     FROM users u
     WHERE u.status = 'active' AND u.role IN ('admin', 'member')
       AND (
         EXISTS (
           SELECT 1 FROM project_members pm
           WHERE pm.user_id = u.id AND pm.project_id = ?
         )
         OR EXISTS (
           SELECT 1 FROM user_role_assignments ura
           JOIN roles r ON r.id = ura.role_id
           WHERE ura.user_id = u.id AND ura.scope_type = 'system' AND r.code = 'system_admin' AND r.enabled = 1
         )
         OR EXISTS (
           SELECT 1 FROM projects p
           JOIN org_members om ON om.org_id = p.org_id AND om.user_id = u.id
           JOIN roles r ON r.id = om.role_id AND r.code = 'org_admin' AND r.enabled = 1
           WHERE p.id = ?
         )
       )
     ORDER BY u.display_name, u.username, u.id`,
    [projectId, projectId],
  );
}

export async function listProjectVersions(projectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(`SELECT id, name, code FROM versions WHERE project_id = ? ORDER BY id DESC`, [projectId]);
}

export async function listProjectModules(projectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return listProjectModuleBriefRows(projectId, database);
}

export async function listProjectRequirements(projectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(`SELECT id, name FROM requirements WHERE project_id = ? ORDER BY id DESC LIMIT 200`, [projectId]);
}

/* ---------------- 概览 / 看板 / 视图 ---------------- */

