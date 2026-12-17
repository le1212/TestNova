/**
 * Mock 域应用服务：承接场景/规则校验、权限判定、事务边界、审计与数据面匹配编排，
 * 数据访问全部下沉到 repositories/mock.ts；规则匹配与模板渲染复用 services/mockEngine.ts。
 */
import { randomBytes } from 'node:crypto';
import { ApiError } from '../errors.js';
import { asyncDb, now } from '../db.js';
import { canAccessProjectAsync } from '../rbac.js';
import type { AuthedUser } from '../auth.js';
import { logAudit } from '../modules/platform/public.js';
import { matchRule, renderResponseBody, validateConditions, type MockRequest } from './mockEngine.js';
import * as mockRepository from '../repositories/mock.js';

export type MockActor = Pick<AuthedUser, 'id' | 'username' | 'display_name'>;

function actorName(actor: MockActor): string {
  return actor.display_name || actor.username || 'unknown';
}

function apiError(status: number, code: string, message: string): never {
  throw new ApiError(status, message, { error: code, message });
}

const SCENARIO_NOT_FOUND = (): never => apiError(404, 'scenario_not_found', 'Mock 场景不存在或无权访问');
const RULE_NOT_FOUND = (): never => apiError(404, 'rule_not_found', '规则不存在或无权访问');

async function requireProjectAccess(actor: MockActor, projectId: number): Promise<void> {
  if (!(await canAccessProjectAsync(actor.id, projectId))) {
    apiError(404, 'project_not_found', '项目不存在或无权访问');
  }
}

async function requireScenario(actor: MockActor, scenarioId: number): Promise<mockRepository.MockScenarioRow> {
  const scenario = await mockRepository.findScenarioById(scenarioId);
  if (!scenario || !await canAccessProjectAsync(actor.id, scenario.project_id)) return SCENARIO_NOT_FOUND();
  return scenario;
}

/** 校验并规整规则载荷；返回 {error} 或规整后的字段集。definition_id 可空，传入时必须归属场景所在项目。 */
async function validateRuleBody(body: Record<string, unknown>, projectId?: number): Promise<{ error: string } | {
  priority: number; name: string; conditions: string; response_status: number;
  response_headers: string; response_body: string; response_body_type: string; delay_ms: number;
  delay_mode: string; delay_min_ms: number; delay_max_ms: number;
  definition_id: number | null;
}> {
  const priority = Number(body.priority ?? 100);
  if (!Number.isInteger(priority) || priority < 0 || priority > 10000) return { error: '优先级必须是 0-10000 的整数（数字越小越先匹配）' };
  const name = String(body.name ?? '').trim();
  const conditionError = validateConditions(body.conditions);
  if (conditionError) return { error: conditionError };
  let definitionId: number | null = null;
  if (body.definition_id !== undefined && body.definition_id !== null && Number(body.definition_id) > 0) {
    definitionId = Number(body.definition_id);
    const definition = await mockRepository.findApiDefinitionRef(definitionId);
    if (!definition || (projectId !== undefined && definition.project_id !== projectId)) {
      return { error: '挂接的接口定义不存在或不在当前项目' };
    }
    if (definition.status !== 'active') return { error: '挂接的接口定义已删除，请先解除挂接' };
  }
  const responseStatus = Number(body.response_status ?? 200);
  if (!Number.isInteger(responseStatus) || responseStatus < 100 || responseStatus > 599) return { error: '响应状态码必须是 100-599' };
  let responseHeaders = '{}';
  if (body.response_headers !== undefined && String(body.response_headers).trim()) {
    try {
      const parsed = typeof body.response_headers === 'string' ? JSON.parse(body.response_headers) : body.response_headers;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: '响应头必须是 JSON 对象' };
      // Node setHeader 对非 Latin1 值抛 ERR_INVALID_CHAR；延迟响应路径的异常会绕过全局错误处理
      // 直接击穿进程（无 uncaughtException 兜底），必须在落库前拦死。
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (!/^[\x21-\x7e]+$/.test(String(key)) || !/^[\x20-\x7e]*$/.test(String(value))) {
          return { error: '响应头名称/值只能包含 ASCII 可见字符（不含中文与换行符）' };
        }
      }
      responseHeaders = JSON.stringify(parsed);
    } catch {
      return { error: '响应头必须是合法 JSON 对象' };
    }
  }
  const bodyType = ['json', 'text', 'xml', 'html'].includes(String(body.response_body_type || 'json'))
    ? String(body.response_body_type || 'json')
    : 'json';
  if (Buffer.byteLength(String(body.response_body ?? ''), 'utf8') > 2 * 1024 * 1024) return { error: '响应体过大（上限 2MB）' };
  const delayMode = body.delay_mode === 'random' ? 'random' : 'fixed';
  const delay = Number(body.delay_ms ?? 0);
  if (!Number.isInteger(delay) || delay < 0 || delay > 60000) return { error: '延迟必须是 0-60000 毫秒' };
  const delayMin = Number(body.delay_min_ms ?? 0);
  const delayMax = Number(body.delay_max_ms ?? 0);
  if (!Number.isInteger(delayMin) || !Number.isInteger(delayMax) || delayMin < 0 || delayMax < 0 || delayMin > 60000 || delayMax > 60000) {
    return { error: '随机延迟区间必须是 0-60000 毫秒' };
  }
  if (delayMode === 'random' && delayMax <= 0) return { error: '随机延迟的区间上限必须大于 0' };
  return { priority, name, conditions: JSON.stringify(body.conditions ?? []), response_status: responseStatus, response_headers: responseHeaders, response_body: String(body.response_body ?? ''), response_body_type: bodyType, delay_ms: delay, delay_mode: delayMode, delay_min_ms: delayMin, delay_max_ms: delayMax, definition_id: definitionId };
}

/* ---------- 场景 ---------- */

export async function listScenarios(
  actor: MockActor,
  rawProjectId: unknown,
): Promise<{ scenarios: mockRepository.MockScenarioSummaryRow[] }> {
  const projectId = Number(rawProjectId);
  await requireProjectAccess(actor, projectId);
  return { scenarios: await mockRepository.listScenariosByProjectId(projectId) };
}

export async function createScenario(
  actor: MockActor,
  body: Record<string, unknown> | undefined,
): Promise<{ scenario: mockRepository.MockScenarioRow | undefined; rules: [] }> {
  const projectId = Number(body?.project_id);
  await requireProjectAccess(actor, projectId);
  const name = String(body?.name || '').trim();
  if (!name) apiError(400, 'invalid_body', '场景名称必填');
  if (await mockRepository.findScenarioByName(projectId, name)) {
    apiError(409, 'duplicate_name', `同名 Mock 场景已存在：${name}`);
  }
  const token = randomBytes(8).toString('hex');
  const id = await mockRepository.insertScenario({
    projectId,
    name,
    token,
    description: String(body?.description || ''),
    createdByUserId: actor.id,
  });
  logAudit(actorName(actor), 'mock_scenario_create', `mock_scenario:${id}`, `创建 Mock 场景 ${name}`);
  return { scenario: await mockRepository.findScenarioById(id), rules: [] };
}

export async function updateScenario(
  actor: MockActor,
  scenarioId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ scenario: mockRepository.MockScenarioRow | undefined }> {
  const scenario = await requireScenario(actor, scenarioId);
  const name = String(body?.name ?? scenario.name).trim();
  const enabled = body?.enabled !== undefined ? (body.enabled ? 1 : 0) : scenario.enabled;
  if (!name) apiError(400, 'invalid_body', '场景名称必填');
  if (await mockRepository.findScenarioByName(scenario.project_id, name, scenario.id)) {
    apiError(409, 'duplicate_name', `同名 Mock 场景已存在：${name}`);
  }
  await mockRepository.updateScenario(scenario.id, {
    name,
    description: String(body?.description ?? scenario.description),
    enabled,
    updatedAt: now(),
  });
  logAudit(actorName(actor), 'mock_scenario_update', `mock_scenario:${scenario.id}`, `更新 Mock 场景 ${name}${enabled !== scenario.enabled ? `（启用状态 → ${Boolean(enabled)}）` : ''}`);
  return { scenario: await mockRepository.findScenarioById(scenario.id) };
}

export async function deleteScenario(actor: MockActor, scenarioId: number): Promise<{ ok: true }> {
  const scenario = await requireScenario(actor, scenarioId);
  await mockRepository.deleteScenario(scenario.id);
  logAudit(actorName(actor), 'mock_scenario_delete', `mock_scenario:${scenario.id}`, `删除 Mock 场景 ${scenario.name}`);
  return { ok: true };
}

export async function resetScenarioToken(
  actor: MockActor,
  scenarioId: number,
): Promise<{ scenario: mockRepository.MockScenarioRow | undefined }> {
  const scenario = await requireScenario(actor, scenarioId);
  await mockRepository.updateScenarioToken(scenario.id, randomBytes(8).toString('hex'), now());
  logAudit(actorName(actor), 'mock_token_reset', `mock_scenario:${scenario.id}`, '重置调用凭据');
  return { scenario: await mockRepository.findScenarioById(scenario.id) };
}

/* ---------- 规则 ---------- */

export async function listRules(
  actor: MockActor,
  scenarioId: number,
  definitionFilter: unknown,
): Promise<{ rules: mockRepository.MockRuleSummaryRow[] }> {
  const scenario = await requireScenario(actor, scenarioId);
  let rules = await mockRepository.listRulesByScenarioId(scenario.id);
  // 按定义过滤（定义详情 Mock tab 场景）；definition_id=0 显式表示「未挂接」
  if (definitionFilter !== undefined) {
    const definitionId = Number(definitionFilter);
    rules = rules.filter((rule) => (definitionId === 0 ? !rule.definition_id : rule.definition_id === definitionId));
  }
  return { rules };
}

export async function createRule(
  actor: MockActor,
  scenarioId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ rule: mockRepository.MockRuleSummaryRow | undefined }> {
  const scenario = await requireScenario(actor, scenarioId);
  const validated = await validateRuleBody(body || {}, scenario.project_id);
  if ('error' in validated) apiError(400, 'invalid_body', validated.error);
  const ruleId = await asyncDb.tx(async (tx) => {
    const id = await mockRepository.insertRule({
      scenarioId: scenario.id,
      definitionId: validated.definition_id,
      priority: validated.priority,
      name: validated.name,
      conditions: validated.conditions,
      responseStatus: validated.response_status,
      responseHeaders: validated.response_headers,
      responseBody: validated.response_body,
      responseBodyType: validated.response_body_type,
      delayMs: validated.delay_ms,
      delayMode: validated.delay_mode,
      delayMinMs: validated.delay_min_ms,
      delayMaxMs: validated.delay_max_ms,
    }, tx);
    await mockRepository.touchScenario(scenario.id, now(), tx);
    return id;
  });
  logAudit(actorName(actor), 'mock_rule_create', `mock_rule:${ruleId}`, `为场景 ${scenario.name} 新增响应规则`);
  return { rule: await mockRepository.findRuleById(ruleId) };
}

export async function updateRule(
  actor: MockActor,
  ruleId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ rule: mockRepository.MockRuleSummaryRow | undefined }> {
  const rule = await mockRepository.findRuleWithProjectById(ruleId);
  if (!rule || !await canAccessProjectAsync(actor.id, rule.project_id)) return RULE_NOT_FOUND();
  const validated = await validateRuleBody({
    priority: body?.priority ?? rule.priority,
    name: body?.name ?? rule.name,
    conditions: body?.conditions ?? JSON.parse(rule.conditions || '[]'),
    response_status: body?.response_status ?? rule.response_status,
    response_headers: body?.response_headers ?? rule.response_headers,
    response_body: body?.response_body ?? rule.response_body,
    response_body_type: body?.response_body_type ?? rule.response_body_type,
    delay_ms: body?.delay_ms ?? rule.delay_ms,
    delay_mode: body?.delay_mode ?? rule.delay_mode,
    delay_min_ms: body?.delay_min_ms ?? rule.delay_min_ms,
    delay_max_ms: body?.delay_max_ms ?? rule.delay_max_ms,
    definition_id: body?.definition_id !== undefined ? body.definition_id : rule.definition_id,
  }, rule.project_id);
  if ('error' in validated) apiError(400, 'invalid_body', validated.error);
  const enabled = body?.enabled !== undefined ? (body.enabled ? 1 : 0) : rule.enabled;
  await asyncDb.tx(async (tx) => {
    await mockRepository.updateRule(rule.id, {
      definitionId: validated.definition_id,
      priority: validated.priority,
      name: validated.name,
      conditions: validated.conditions,
      responseStatus: validated.response_status,
      responseHeaders: validated.response_headers,
      responseBody: validated.response_body,
      responseBodyType: validated.response_body_type,
      delayMs: validated.delay_ms,
      delayMode: validated.delay_mode,
      delayMinMs: validated.delay_min_ms,
      delayMaxMs: validated.delay_max_ms,
      enabled,
      updatedAt: now(),
    }, tx);
    await mockRepository.touchScenario(rule.scenario_id, now(), tx);
  });
  logAudit(actorName(actor), 'mock_rule_update', `mock_rule:${rule.id}`, `更新响应规则 ${validated.name || `#${rule.id}`}`);
  return { rule: await mockRepository.findRuleById(rule.id) };
}

export async function deleteRule(actor: MockActor, ruleId: number): Promise<{ ok: true }> {
  const rule = await mockRepository.findRuleWithProjectById(ruleId);
  if (!rule || !await canAccessProjectAsync(actor.id, rule.project_id)) return RULE_NOT_FOUND();
  await asyncDb.tx(async (tx) => {
    await mockRepository.deleteRule(rule.id, tx);
    await mockRepository.touchScenario(rule.scenario_id, now(), tx);
  });
  logAudit(actorName(actor), 'mock_rule_delete', `mock_rule:${rule.id}`, `删除响应规则 ${rule.name || `#${rule.id}`}`);
  return { ok: true };
}

/* ---------- 数据面（免 JWT 调用） ---------- */

export interface MockInvocationResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  bodyType: string;
  /** 0 表示不延迟；由 HTTP 适配层 await 后写响应。 */
  delayMs: number;
}

/** 延迟解析：fixed 用 delay_ms；random 在 [min, max] 均匀取值（区间颠倒时按 [min,max] 排序兜底，0 区间回退 delay_ms）。 */
function resolveDelayMs(rule: { delay_mode?: string; delay_ms: number; delay_min_ms?: number; delay_max_ms?: number }): number {
  if (rule.delay_mode !== 'random') return Math.max(0, rule.delay_ms);
  const min = Math.max(0, Math.min(rule.delay_min_ms ?? 0, rule.delay_max_ms ?? 0));
  const max = Math.max(rule.delay_max_ms ?? 0, rule.delay_min_ms ?? 0);
  if (max <= 0) return Math.max(0, rule.delay_ms);
  return min + Math.floor(Math.random() * (max - min + 1));
}

export async function invokeMock(token: string, request: MockRequest): Promise<MockInvocationResult> {
  const scenario = await mockRepository.findScenarioByToken(token);
  if (!scenario || !scenario.enabled) {
    apiError(404, 'mock_not_found', 'Mock 场景不存在或已停用');
  }
  const rules = await mockRepository.listEnabledRulesByScenarioId(scenario.id);
  const matched = matchRule(rules, request);
  if (!matched) apiError(404, 'mock_not_matched', '没有命中的响应规则');
  await mockRepository.incrementRuleHitCount(matched.id);
  return {
    status: matched.response_status,
    headers: matched.response_headers,
    body: renderResponseBody(matched, request),
    bodyType: matched.response_body_type,
    delayMs: matched.delay_ms > 0 || matched.delay_mode === 'random' ? resolveDelayMs(matched) : 0,
  };
}
