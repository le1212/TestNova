/** 决策模型运行留痕的数据访问：decision_runs 的写入与最近一次读取（含操作人）。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export type DecisionEntity = 'defect' | 'execution' | 'requirement_point' | 'case';

/** 决策运行创建时间：cases/defects 两个域共用同一查询。 */
export async function findDecisionRunCreatedAtRow(
  runId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ created_at: string } | undefined> {
  return database.get<{ created_at: string }>(`SELECT created_at FROM decision_runs WHERE id = ?`, [runId]);
}

export interface DecisionRunRecordRow {
  scenario: string;
  scenarioVersion: string;
  projectId: number;
  entityType: DecisionEntity;
  entityId: number;
  stateSnapshot: string;
  sourceHash: string;
  outputJson: string;
  model: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  createdByUserId: number | null;
}

export interface DecisionRunView {
  id: number;
  scenario: string;
  scenario_version: string;
  entity_type: string;
  entity_id: number;
  source_hash: string;
  output: Record<string, unknown>;
  model: string;
  latency_ms: number;
  creator_name: string | null;
  created_at: string;
}

export async function insertDecisionRun(
  input: DecisionRunRecordRow,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`INSERT INTO decision_runs
        (scenario, scenario_version, project_id, entity_type, entity_id, state_snapshot, source_hash, output_json, model, status, latency_ms, input_tokens, output_tokens, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'succeeded', ?, ?, ?, ?)`, [
    input.scenario,
    input.scenarioVersion,
    input.projectId,
    input.entityType,
    input.entityId,
    input.stateSnapshot,
    input.sourceHash,
    input.outputJson,
    input.model,
    input.latencyMs,
    input.inputTokens,
    input.outputTokens,
    input.createdByUserId,
  ]);
  return Number(result.lastInsertRowid);
}

interface DecisionRunRawRow {
  id: number;
  scenario: string;
  scenario_version: string;
  entity_type: string;
  entity_id: number;
  source_hash: string;
  output_json: string | null;
  model: string;
  latency_ms: number;
  creator_name: string | null;
  created_at: string;
}

export async function findLatestDecisionRun(
  entityType: DecisionEntity,
  entityId: number,
  scenario: string,
  database: AsyncQueryable = asyncDb,
): Promise<DecisionRunView | null> {
  const row = await database.get<DecisionRunRawRow>(`SELECT r.id, r.scenario, r.scenario_version, r.entity_type, r.entity_id, r.source_hash, r.output_json, r.model, r.latency_ms, r.created_at,
              u.display_name AS creator_name
       FROM decision_runs r LEFT JOIN users u ON u.id = r.created_by_user_id
       WHERE r.entity_type = ? AND r.entity_id = ? AND r.scenario = ? AND r.status = 'succeeded'
       ORDER BY r.id DESC LIMIT 1`, [entityType, entityId, scenario]);
  if (!row) return null;
  return {
    id: row.id,
    scenario: row.scenario,
    scenario_version: row.scenario_version,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    source_hash: row.source_hash,
    output: JSON.parse(row.output_json || '{}'),
    model: row.model,
    latency_ms: row.latency_ms,
    creator_name: row.creator_name || null,
    created_at: row.created_at,
  };
}
