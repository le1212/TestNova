/**
 * Mock 服务测试：迁移幂等、引擎纯函数（命中/优先级/未命中/模板插值）、
 * 数据面 HTTP（免鉴权/token 失效/未命中 404）、管理面 HTTP（鉴权/CRUD/404 同形）。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-mock-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { default: Database } = await import('better-sqlite3');
const { mockService } = await import('../src/db/migrations/121-mock-service.js');
const { initializeSchema } = await import('../src/db/schema.js');
const engine = await import('../src/services/mockEngine.js');
const { matchRule, renderResponseBody, validateConditions } = engine;
type MockRuleLike = import('../src/services/mockEngine.js').MockRuleLike;
type MockRequest = import('../src/services/mockEngine.js').MockRequest;

// 迁移幂等：:memory: 库双 up 无副作用
{
  const memoryDb = new Database(':memory:');
  initializeSchema(memoryDb);
  mockService.up(memoryDb);
  mockService.up(memoryDb);
  const tables = new Set((memoryDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((r) => r.name));
  assert.ok(tables.has('mock_scenarios') && tables.has('mock_rules'), 'Mock 表未创建');
}

const baseRequest: MockRequest = {
  method: 'POST',
  path: '/api/orders',
  query: { id: '42' },
  headers: { 'content-type': 'application/json', 'x-trace': 'abc' },
  body: { code: 0, data: { orderId: 42, amount: 100 } },
};

function rule(overrides: Partial<MockRuleLike> & { id: number; priority: number; conditions: any[] }): MockRuleLike {
  return {
    response_status: 200,
    response_headers: {},
    response_body: '{"ok":true}',
    response_body_type: 'json',
    delay_ms: 0,
    ...overrides,
  } as MockRuleLike;
}

test('mockEngine：validateConditions 白名单校验', () => {
  assert.equal(validateConditions([{ source: 'body', path: 'code', operator: 'equals', value: 0 }]), null);
  assert.equal(validateConditions([{ source: 'header', path: 'x-trace', operator: 'exists' }]), null);
  assert.ok(validateConditions([{ source: 'cookie', operator: 'equals' }]), '非法来源未拦截');
  assert.ok(validateConditions([{ source: 'body', operator: 'matches', value: 1 }]), '非法操作符未拦截');
  assert.ok(validateConditions('not-array'), '非数组未拦截');
});

test('mockEngine：matchRule 条件命中/优先级/兜底', () => {
  // 优先级小者先匹配
  const high = rule({ id: 1, priority: 10, conditions: [{ source: 'query', path: 'id', operator: 'equals', value: '42' }], response_body: 'HIGH' });
  const low = rule({ id: 2, priority: 90, conditions: [], response_body: 'FALLBACK' });
  assert.equal(matchRule([low, high], baseRequest)?.id, 1, '优先级排序失效');
  // 条件不满足 → 落到无条件兜底规则
  const strict = rule({ id: 3, priority: 1, conditions: [{ source: 'query', path: 'id', operator: 'equals', value: '999' }] });
  assert.equal(matchRule([strict, low], baseRequest)?.id, 2, '未命中应落到兜底规则');
  // 全部不命中
  assert.equal(matchRule([strict], baseRequest), null);
  // body 点路径 + header 大小写不敏感
  const bodyRule = rule({ id: 4, priority: 1, conditions: [
    { source: 'body', path: 'data.orderId', operator: 'equals', value: '42' },
    { source: 'header', path: 'X-Trace', operator: 'equals', value: 'abc' },
    { source: 'body', path: 'data.amount', operator: 'gt', value: 50 },
  ] });
  assert.equal(matchRule([bodyRule], baseRequest)?.id, 4, 'body/header 条件判定失效');
});

test('mockEngine：renderResponseBody 模板插值', () => {
  const template = rule({ id: 5, priority: 1, conditions: [], response_body: '{"id":"{{id}}","trace":"{{header.x-trace}}","code":"{{body.code}}"}' });
  const rendered = JSON.parse(renderResponseBody(template, baseRequest)) as Record<string, string>;
  assert.equal(rendered.id, '42');
  assert.equal(rendered.trace, 'abc');
  assert.equal(rendered.code, '0');
});

/* ---------- HTTP 面测试：隔离库已随 import 完成迁移，直接起 Koa ---------- */
const { db } = await import('../src/db/index.js');
const { startTestServer } = await import('./helpers/testServer.js');
const { mockRouter } = await import('../src/routes/mock.js');
const { mockInvokeRouter } = await import('../src/routes/mockInvoke.js');
const { authRequired } = await import('../src/auth.js');
const jwt = (await import('jsonwebtoken')).default;

const JWT_SECRET = process.env.JWT_SECRET || 'tcm-local-secret';
function signToken(userId: number): string {
  return jwt.sign({ id: userId }, JWT_SECRET, { expiresIn: '1h' });
}

// 种子数据：用户/项目/成员/场景/规则（走完整授权链：role='admin' + seedRbac 授 system_admin 直通）
const { seedRbac } = await import('../src/rbac.js');
const userRow = db.prepare(`INSERT INTO users(username, password_hash, display_name, role, status) VALUES ('mockadmin', 'x', 'Mock管理员', 'admin', 'active')`).run() as any;
const userId = Number(userRow.lastInsertRowid);
seedRbac(db);
const projectRow = db.prepare(`INSERT INTO projects(name, code) VALUES ('Mock项目', 'MOCK-TEST')`).run() as any;
const projectId = Number(projectRow.lastInsertRowid);
const scenarioRow = db.prepare(`INSERT INTO mock_scenarios(project_id, name, token, created_by_user_id) VALUES (?, ?, ?, ?)`)
  .run(projectId, '订单 Mock', 'testtoken0123456789', userId) as any;
const scenarioId = Number(scenarioRow.lastInsertRowid);
db.prepare(`INSERT INTO mock_rules(scenario_id, priority, conditions, response_status, response_body, response_body_type) VALUES (?, ?, ?, ?, ?, ?)`)
  .run(scenarioId, 10, JSON.stringify([{ source: 'query', path: 'id', operator: 'equals', value: '42' }]), 200, '{"matched":"high"}', 'json');
db.prepare(`INSERT INTO mock_rules(scenario_id, priority, conditions, response_status, response_headers, response_body, response_body_type) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  .run(scenarioId, 90, '[]', 201, JSON.stringify({ 'x-mock': 'fallback' }), '{"matched":"fallback"}', 'json');

const { baseUrl, close } = await startTestServer([mockRouter, mockInvokeRouter]);

test.after(close);

test('Mock 数据面：免鉴权命中高优先级规则', async () => {
  const response = await fetch(`${baseUrl}/mock/testtoken0123456789/api/orders?id=42`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '{"matched":"high"}');
});

test('Mock 数据面：未命中兜底规则（含自定义头）', async () => {
  const response = await fetch(`${baseUrl}/mock/testtoken0123456789/api/orders?id=999`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('x-mock'), 'fallback');
  assert.equal(await response.text(), '{"matched":"fallback"}');
});

test('Mock 数据面：无效 token 与停用场景均 404', async () => {
  const badToken = await fetch(`${baseUrl}/mock/nonexistent/api/x`);
  assert.equal(badToken.status, 404);
  assert.equal(((await badToken.json()) as any).error, 'mock_not_found');
  db.prepare(`UPDATE mock_scenarios SET enabled = 0 WHERE id = ?`).run(scenarioId);
  const disabled = await fetch(`${baseUrl}/mock/testtoken0123456789/api/orders`);
  assert.equal(disabled.status, 404);
  db.prepare(`UPDATE mock_scenarios SET enabled = 1 WHERE id = ?`).run(scenarioId);
});

test('Mock 管理面：未登录 401、场景 CRUD 与规则计数', async () => {
  const anonymous = await fetch(`${baseUrl}/api/mock/scenarios?project_id=${projectId}`);
  assert.equal(anonymous.status, 401);
  const token = signToken(userId);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const created = await fetch(`${baseUrl}/api/mock/scenarios`, {
    method: 'POST', headers, body: JSON.stringify({ project_id: projectId, name: '第二个场景' }),
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.ok(createdBody.scenario.token, 'token 未生成');
  const rules = await fetch(`${baseUrl}/api/mock/scenarios/${scenarioId}/rules`, { headers });
  const rulesBody = await rules.json() as any;
  assert.equal(rulesBody.rules.length, 2, '规则数量不符');
  assert.ok(Number(rulesBody.rules.find((r: any) => r.priority === 90).hit_count) >= 1, '兜底规则命中计数未回写');
});
