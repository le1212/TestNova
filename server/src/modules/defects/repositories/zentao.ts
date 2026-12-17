/** 禅道同步数据访问：连接、缺陷匹配/写入与推送候选。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ZentaoConnectionRow {
  id: number;
  project_id: number;
  base_url: string;
  api_code: string;
  api_key_encrypted: string;
  product_id: number;
  enabled: number;
  last_synced_at: string | null;
  last_sync_status: string;
  last_error: string | null;
}

export interface ZentaoDefectMatchRow {
  id: number;
  title: string;
  status: string;
  severity: string;
  priority: string;
  resolution_type: string | null;
}

export interface ZentaoPushCandidateRow {
  id: number;
  title: string;
  description: string | null;
  severity: string;
  priority: string;
  status: string;
  resolution_type: string | null;
  external_no: string | null;
}

export async function findEnabledZentaoConnection(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ZentaoConnectionRow | undefined> {
  return database.get<ZentaoConnectionRow>(
    `SELECT * FROM zentao_connections WHERE project_id = ? AND enabled = 1`,
    [projectId],
  );
}

export async function findZentaoDefectByExternalNo(
  projectId: number,
  externalNo: string,
  database: AsyncQueryable = asyncDb,
): Promise<ZentaoDefectMatchRow | undefined> {
  return database.get<ZentaoDefectMatchRow>(
    `SELECT id, title, status, severity, priority, resolution_type FROM defects WHERE project_id = ? AND external_no = ? AND deleted_at IS NULL`,
    [projectId, externalNo],
  );
}

/** 禅道侧字段全量镜像：resolution_type 直接覆盖（重开时禅道会清空 resolution）。 */
export async function updateZentaoPulledDefect(
  input: {
    id: number;
    title: string;
    status: string;
    resolutionType: string | null;
    severity: string;
    priority: string;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE defects SET title = ?, status = ?, resolution_type = ?, severity = ?, priority = ?, updated_at = ? WHERE id = ?`,
    [input.title, input.status, input.resolutionType, input.severity, input.priority, input.updatedAt, input.id],
  );
}

export async function findZentaoDefectByTitle(
  projectId: number,
  title: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT 1 AS id FROM defects WHERE project_id = ? AND title = ? AND deleted_at IS NULL`,
    [projectId, title],
  );
}

export async function insertZentaoDefect(
  input: {
    projectId: number;
    defectNo: string;
    externalNo: string;
    title: string;
    description: string;
    severity: string;
    priority: string;
    status: string;
    createdAt: string;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO defects (project_id, defect_no, external_no, title, description, severity, priority, status, source, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'zentao', ?, ?)`,
    [
      input.projectId,
      input.defectNo,
      input.externalNo,
      input.title,
      input.description,
      input.severity,
      input.priority,
      input.status,
      input.createdAt,
      input.updatedAt,
    ],
  );
  return result.lastInsertRowid;
}

export async function markZentaoConnectionSync(
  input: {
    id: number;
    /** null = 保留原 last_synced_at（推送整体失败时与旧行为一致，不刷新同步时间）。 */
    syncedAt: string | null;
    status: 'ok' | 'partial' | 'error';
    error: string | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE zentao_connections SET last_synced_at = COALESCE(?, last_synced_at), last_sync_status = ?, last_error = ?, updated_at = ? WHERE id = ?`,
    [input.syncedAt, input.status, input.error, input.updatedAt, input.id],
  );
}

export async function listZentaoPushCandidates(
  projectId: number,
  defectId: number | undefined,
  database: AsyncQueryable = asyncDb,
): Promise<ZentaoPushCandidateRow[]> {
  const scope = defectId ? ' AND id = ?' : '';
  const params: Array<number> = defectId ? [projectId, defectId] : [projectId];
  return database.all<ZentaoPushCandidateRow>(
    `SELECT id, title, description, severity, priority, status, resolution_type, external_no FROM defects WHERE project_id = ? AND deleted_at IS NULL AND external_no IS NULL${scope} ORDER BY id DESC LIMIT 200`,
    params,
  );
}

export async function setZentaoDefectExternalNo(
  defectId: number,
  externalNo: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE defects SET external_no = ?, updated_at = ? WHERE id = ?`, [externalNo, updatedAt, defectId]);
}
