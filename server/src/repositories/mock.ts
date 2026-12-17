/**
 * Mock 域数据访问：只允许出现 SQL 与行映射，不含业务规则与 HTTP 语义。
 * 所有函数接收可选 AsyncQueryable，便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

export type MockResponseBodyType = 'json' | 'text' | 'xml' | 'html';
export type MockConditionSource = 'body' | 'query' | 'header';

/** mock_rules.conditions 的元素形态；与 services/mockEngine.ts 的 MockCondition 结构一致。 */
export interface MockConditionRow {
  source: MockConditionSource;
  path?: string;
  operator: string;
  value?: unknown;
}

export interface MockScenarioRow {
  id: number;
  project_id: number;
  name: string;
  token: string;
  description: string;
  enabled: number;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface MockScenarioSummaryRow {
  id: number;
  project_id: number;
  name: string;
  token: string;
  description: string;
  enabled: number;
  created_at: string;
  updated_at: string;
  rule_count: number;
}

/** 管理面出参列（与原 RULE_SELECT 完全一致，不含延迟模式三列）。 */
export interface MockRuleSummaryRow {
  id: number;
  scenario_id: number;
  definition_id: number | null;
  priority: number;
  name: string;
  conditions: MockConditionRow[];
  response_status: number;
  response_headers: Record<string, string>;
  response_body: string;
  response_body_type: MockResponseBodyType;
  delay_ms: number;
  enabled: number;
  hit_count: number;
  created_at: string;
  updated_at: string;
}

/** 数据面匹配需要的完整规则行（含延迟模式三列）。 */
export interface MockRuleRow extends MockRuleSummaryRow {
  delay_mode: 'fixed' | 'random';
  delay_min_ms: number;
  delay_max_ms: number;
}

/** 原始行：conditions/response_headers 保持 TEXT 原样，供更新场景以历史默认值透传校验。 */
export interface MockRuleRawRow extends Omit<MockRuleRow, 'conditions' | 'response_headers'> {
  conditions: string;
  response_headers: string;
}

export interface MockRuleSummaryRawRow extends Omit<MockRuleSummaryRow, 'conditions' | 'response_headers'> {
  conditions: string;
  response_headers: string;
}

export interface MockRuleWithProjectRow extends MockRuleRawRow {
  project_id: number;
}

export interface ApiDefinitionRefRow {
  id: number;
  project_id: number;
  status: string;
}

export interface InsertMockScenarioInput {
  projectId: number;
  name: string;
  token: string;
  description: string;
  createdByUserId: number;
}

export interface UpdateMockScenarioInput {
  name: string;
  description: string;
  enabled: number;
  updatedAt: string;
}

export interface InsertMockRuleInput {
  scenarioId: number;
  definitionId: number | null;
  priority: number;
  name: string;
  /** 已序列化的 JSON 数组文本。 */
  conditions: string;
  responseStatus: number;
  /** 已序列化的 JSON 对象文本。 */
  responseHeaders: string;
  responseBody: string;
  responseBodyType: string;
  delayMs: number;
  delayMode: string;
  delayMinMs: number;
  delayMaxMs: number;
}

export interface UpdateMockRuleInput extends Omit<InsertMockRuleInput, 'scenarioId'> {
  enabled: number;
  updatedAt: string;
}

const SCENARIO_COLUMNS = 'id, project_id, name, token, description, enabled, created_by_user_id, created_at, updated_at';
/** 管理面规则出参列：与原 RULE_SELECT 一致，避免多返回延迟模式三列。 */
const RULE_SUMMARY_COLUMNS = 'id, scenario_id, definition_id, priority, name, conditions, response_status, response_headers, response_body, response_body_type, delay_ms, enabled, hit_count, created_at, updated_at';
const RULE_COLUMNS = `${RULE_SUMMARY_COLUMNS}, delay_mode, delay_min_ms, delay_max_ms`;

/** 非法 JSON 按空数组处理（与历史管理面口径一致）。 */
function safeParseJsonArray(raw: unknown): MockConditionRow[] {
  if (Array.isArray(raw)) return raw as MockConditionRow[];
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed as MockConditionRow[] : [];
    } catch { return []; }
  }
  return [];
}

/** 非法 JSON 按空对象处理（与历史管理面口径一致）。 */
function safeParseJsonObject(raw: unknown): Record<string, string> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, string>;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, string>;
    } catch { /* 非法配置按空对象 */ }
  }
  return {};
}

/** conditions/response_headers 是 TEXT 列：出参必须反序列化，否则管理面编辑表单会按「无条件」兜底并清空真实条件。 */
function mapRuleSummaryRow(row: MockRuleSummaryRawRow): MockRuleSummaryRow {
  return {
    ...row,
    conditions: safeParseJsonArray(row.conditions),
    response_headers: safeParseJsonObject(row.response_headers),
  };
}

function mapRuleRow(row: MockRuleRawRow): MockRuleRow {
  return {
    ...row,
    conditions: safeParseJsonArray(row.conditions),
    response_headers: safeParseJsonObject(row.response_headers),
  };
}

/* ---------- 场景 ---------- */

export async function findScenarioById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<MockScenarioRow | undefined> {
  return database.get<MockScenarioRow>(`SELECT ${SCENARIO_COLUMNS} FROM mock_scenarios WHERE id = ?`, [id]);
}

export async function listScenariosByProjectId(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<MockScenarioSummaryRow[]> {
  return database.all<MockScenarioSummaryRow>(
    `SELECT s.id, s.project_id, s.name, s.token, s.description, s.enabled, s.created_at, s.updated_at,
       (SELECT COUNT(*) FROM mock_rules r WHERE r.scenario_id = s.id AND r.enabled = 1) AS rule_count
     FROM mock_scenarios s WHERE s.project_id = ? ORDER BY s.updated_at DESC`,
    [projectId],
  );
}

/** 同名场景查重；excludeId 用于更新时排除自身。 */
export async function findScenarioByName(
  projectId: number,
  name: string,
  excludeId?: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return excludeId === undefined
    ? database.get<{ id: number }>(`SELECT 1 AS id FROM mock_scenarios WHERE project_id = ? AND name = ?`, [projectId, name])
    : database.get<{ id: number }>(`SELECT 1 AS id FROM mock_scenarios WHERE project_id = ? AND name = ? AND id != ?`, [projectId, name, excludeId]);
}

export async function findScenarioByToken(
  token: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; enabled: number } | undefined> {
  return database.get<{ id: number; enabled: number }>(`SELECT id, enabled FROM mock_scenarios WHERE token = ?`, [token]);
}

export async function insertScenario(
  input: InsertMockScenarioInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO mock_scenarios(project_id, name, token, description, created_by_user_id) VALUES (?, ?, ?, ?, ?)`,
    [input.projectId, input.name, input.token, input.description, input.createdByUserId],
  );
  return result.lastInsertRowid;
}

export async function updateScenario(
  id: number,
  input: UpdateMockScenarioInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE mock_scenarios SET name = ?, description = ?, enabled = ?, updated_at = ? WHERE id = ?`,
    [input.name, input.description, input.enabled, input.updatedAt, id],
  );
  return result.changes;
}

export async function updateScenarioToken(
  id: number,
  token: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE mock_scenarios SET token = ?, updated_at = ? WHERE id = ?`,
    [token, updatedAt, id],
  );
  return result.changes;
}

export async function touchScenario(
  id: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`UPDATE mock_scenarios SET updated_at = ? WHERE id = ?`, [updatedAt, id]);
  return result.changes;
}

export async function deleteScenario(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM mock_scenarios WHERE id = ?`, [id]);
  return result.changes;
}

/* ---------- 规则 ---------- */

export async function listRulesByScenarioId(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<MockRuleSummaryRow[]> {
  const rows = await database.all<MockRuleSummaryRawRow>(
    `SELECT ${RULE_SUMMARY_COLUMNS} FROM mock_rules WHERE scenario_id = ? ORDER BY priority, id`,
    [scenarioId],
  );
  return rows.map(mapRuleSummaryRow);
}

/** 数据面只取启用规则；优先级排序由 mockEngine.matchRule 承担。 */
export async function listEnabledRulesByScenarioId(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<MockRuleRow[]> {
  const rows = await database.all<MockRuleRawRow>(
    `SELECT ${RULE_COLUMNS} FROM mock_rules WHERE scenario_id = ? AND enabled = 1`,
    [scenarioId],
  );
  return rows.map(mapRuleRow);
}

export async function findRuleById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<MockRuleSummaryRow | undefined> {
  const row = await database.get<MockRuleSummaryRawRow>(`SELECT ${RULE_SUMMARY_COLUMNS} FROM mock_rules WHERE id = ?`, [id]);
  return row ? mapRuleSummaryRow(row) : undefined;
}

export async function findRuleWithProjectById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<MockRuleWithProjectRow | undefined> {
  const row = await database.get<MockRuleRawRow & { project_id: number }>(
    `SELECT r.*, s.project_id FROM mock_rules r JOIN mock_scenarios s ON s.id = r.scenario_id WHERE r.id = ?`,
    [id],
  );
  if (!row) return undefined;
  return row;
}

export async function insertRule(
  input: InsertMockRuleInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO mock_rules(scenario_id, definition_id, priority, name, conditions, response_status, response_headers, response_body, response_body_type, delay_ms, delay_mode, delay_min_ms, delay_max_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.scenarioId, input.definitionId, input.priority, input.name, input.conditions, input.responseStatus, input.responseHeaders, input.responseBody, input.responseBodyType, input.delayMs, input.delayMode, input.delayMinMs, input.delayMaxMs],
  );
  return result.lastInsertRowid;
}

export async function updateRule(
  id: number,
  input: UpdateMockRuleInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE mock_rules SET definition_id = ?, priority = ?, name = ?, conditions = ?, response_status = ?, response_headers = ?, response_body = ?, response_body_type = ?, delay_ms = ?, delay_mode = ?, delay_min_ms = ?, delay_max_ms = ?, enabled = ?, updated_at = ? WHERE id = ?`,
    [input.definitionId, input.priority, input.name, input.conditions, input.responseStatus, input.responseHeaders, input.responseBody, input.responseBodyType, input.delayMs, input.delayMode, input.delayMinMs, input.delayMaxMs, input.enabled, input.updatedAt, id],
  );
  return result.changes;
}

export async function deleteRule(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM mock_rules WHERE id = ?`, [id]);
  return result.changes;
}

export async function incrementRuleHitCount(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`UPDATE mock_rules SET hit_count = hit_count + 1 WHERE id = ?`, [id]);
  return result.changes;
}

/* ---------- 挂接的接口定义 ---------- */

export async function findApiDefinitionRef(
  definitionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ApiDefinitionRefRow | undefined> {
  return database.get<ApiDefinitionRefRow>(`SELECT id, project_id, status FROM api_definitions WHERE id = ?`, [definitionId]);
}
