/**
 * 开放 API 数据访问：只包含 SQL 与行映射，不含参数校验、审计与 HTTP 语义。
 * 异步函数接收可选 AsyncQueryable，便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ApiKeyRow {
  id: number;
  project_id: number;
  name: string;
  key_hash: string;
  key_prefix: string;
  scopes: string;
  last_used_at: string | null;
  created_by_user_id: number | null;
  created_at: string;
  revoked_at: string | null;
}

export interface ApiKeyLookupRow {
  id: number;
  project_id: number;
  revoked_at: string | null;
}

export interface ApiKeySummaryRow {
  id: number;
  name: string;
  key_prefix: string;
  scopes: string;
  last_used_at: string | null;
  created_by_user_id: number | null;
  created_at: string;
  revoked_at: string | null;
}

export interface OpenApiScenarioRow {
  id: number;
  name: string;
  description: string;
  format: string;
  status: string;
  timeout_ms: number;
  updated_at: string;
}

export interface ScenarioRunScopeRow {
  id: number;
  project_id: number;
}

export interface ScenarioRunDetailRow {
  id: number;
  status: string;
  total_count: number;
  passed_count: number;
  failed_count: number;
  error_count: number;
  environment_name: string;
  trigger_type: string;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

export interface ScenarioRunItemRow {
  scenario_id: number | null;
  scenario_name: string | null;
  status: string;
  result: string | null;
  duration_ms: number;
  error_message: string | null;
  finished_at: string | null;
}

/** 开放 API 列出的活跃场景（上限 200，按 id 倒序）。 */
export async function listActiveScenarios(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<OpenApiScenarioRow[]> {
  return database.all<OpenApiScenarioRow>(
    `SELECT id, name, description, format, status, timeout_ms, updated_at
     FROM automation_scenarios WHERE project_id = ? AND status = 'active' ORDER BY id DESC LIMIT 200`,
    [projectId],
  );
}

/** 场景必须属于 key 的项目且活跃：越权/不存在统一视为不存在。 */
export async function findActiveScenarioInProject(
  scenarioId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; project_id: number; name: string } | undefined> {
  return database.get<{ id: number; project_id: number; name: string }>(
    `SELECT id, project_id, name FROM automation_scenarios WHERE id = ? AND project_id = ? AND status = 'active'`,
    [scenarioId, projectId],
  );
}

export async function findRunInProject(
  runId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRunScopeRow | undefined> {
  return database.get<ScenarioRunScopeRow>(
    `SELECT id, project_id FROM automation_scenario_runs WHERE id = ? AND project_id = ?`,
    [runId, projectId],
  );
}

export async function findScenarioRunDetail(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRunDetailRow | undefined> {
  return database.get<ScenarioRunDetailRow>(
    `SELECT id, status, total_count, passed_count, failed_count, error_count, environment_name, trigger_type,
       started_at, finished_at, created_at
     FROM automation_scenario_runs WHERE id = ?`,
    [runId],
  );
}

export async function listScenarioRunItems(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioRunItemRow[]> {
  return database.all<ScenarioRunItemRow>(
    `SELECT i.scenario_id, s.name AS scenario_name, i.status, i.result, i.duration_ms, i.error_message, i.finished_at
     FROM automation_scenario_run_items i LEFT JOIN automation_scenarios s ON s.id = i.scenario_id
     WHERE i.run_id = ? ORDER BY i.id`,
    [runId],
  );
}

/* ---------- 密钥管理 ---------- */

export async function findApiKeyByHash(
  keyHash: string,
  database: AsyncQueryable = asyncDb,
): Promise<ApiKeyLookupRow | undefined> {
  return database.get<ApiKeyLookupRow>(`SELECT id, project_id, revoked_at FROM api_keys WHERE key_hash = ?`, [keyHash]);
}

export async function touchApiKeyLastUsed(
  id: number,
  usedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`, [usedAt, id]);
}

export async function insertApiKey(
  input: { projectId: number; name: string; keyHash: string; keyPrefix: string; createdByUserId: number | null },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO api_keys (project_id, name, key_hash, key_prefix, scopes, created_by_user_id) VALUES (?, ?, ?, ?, '["full"]', ?)`,
    [input.projectId, input.name, input.keyHash, input.keyPrefix, input.createdByUserId],
  );
  return Number(result.lastInsertRowid);
}

export async function findApiKeyCreatedAt(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ created_at: string } | undefined> {
  return database.get<{ created_at: string }>(`SELECT created_at FROM api_keys WHERE id = ?`, [id]);
}

/** 吊销幂等：仅未吊销行计入变更数。 */
export async function revokeApiKey(
  projectId: number,
  keyId: number,
  revokedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE api_keys SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND project_id = ? AND revoked_at IS NULL`,
    [revokedAt, keyId, projectId],
  );
  return Number(result.changes);
}

/** 管理端列表：永不返回哈希。 */
export async function listApiKeySummaries(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ApiKeySummaryRow[]> {
  return database.all<ApiKeySummaryRow>(
    `SELECT id, name, key_prefix, scopes, last_used_at, created_by_user_id, created_at, revoked_at FROM api_keys WHERE project_id = ? ORDER BY id DESC`,
    [projectId],
  );
}
