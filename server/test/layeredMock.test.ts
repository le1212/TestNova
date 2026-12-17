/**
 * Mock 分层重构回归：routes → services → repositories 迁移后的接口契约。
 * 覆盖管理面创建/列表/规则序列化与数据面免 JWT 调用、命中计数。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-mock-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { seedRbac } = await import('../src/rbac.js');
const { startTestServer } = await import('./helpers/testServer.js');
const { mockRouter } = await import('../src/routes/mock.js');
const { mockInvokeRouter } = await import('../src/routes/mockInvoke.js');
const jwt = (await import('jsonwebtoken')).default;

const JWT_SECRET = process.env.JWT_SECRET || 'tcm-local-secret';

// 种子：管理员用户 + 系统管理员 RBAC + 项目（走完整授权链：role='admin' + seedRbac 直通）
const userRow = db.prepare(`INSERT INTO users(username, password_hash, display_name, role, status) VALUES ('layeredmock', 'x', '分层Mock管理员', 'admin', 'active')`).run() as { lastInsertRowid: number | bigint };
const userId = Number(userRow.lastInsertRowid);
seedRbac(db);
const projectRow = db.prepare(`INSERT INTO projects(name, code) VALUES ('分层Mock项目', 'LAYERED-MOCK')`).run() as { lastInsertRowid: number | bigint };
const projectId = Number(projectRow.lastInsertRowid);
const adminToken = jwt.sign({ id: userId }, JWT_SECRET, { expiresIn: '1h' });

const { baseUrl, close } = await startTestServer([mockRouter, mockInvokeRouter]);
test.after(close);

const authHeaders = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };

test('Mock 管理面：创建场景并出现在项目列表', async () => {
  const created = await fetch(`${baseUrl}/api/mock/scenarios`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ project_id: projectId, name: '分层场景' }),
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.ok(createdBody.scenario?.id, '创建后未返回场景');
  assert.match(String(createdBody.scenario.token), /^[0-9a-f]{16}$/, 'token 生成格式不符');
  assert.deepEqual(createdBody.rules, [], '新场景规则列表应为空');

  const listed = await fetch(`${baseUrl}/api/mock/scenarios?project_id=${projectId}`, { headers: authHeaders });
  assert.equal(listed.status, 200);
  const listBody = await listed.json() as any;
  const found = listBody.scenarios.find((row: any) => row.id === createdBody.scenario.id);
  assert.ok(found, '创建的场景未出现在列表');
  assert.equal(found.rule_count, 0);

  // 同名冲突必须保持原错误码与文案（Service 抛 ApiError，由全局错误出口透出）
  const duplicate = await fetch(`${baseUrl}/api/mock/scenarios`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ project_id: projectId, name: '分层场景' }),
  });
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), { error: 'duplicate_name', message: '同名 Mock 场景已存在：分层场景' });
});

test('Mock 管理面：规则创建后 conditions/response_headers 反序列化', async () => {
  const scenarios = await fetch(`${baseUrl}/api/mock/scenarios?project_id=${projectId}`, { headers: authHeaders });
  const { scenarios: rows } = await scenarios.json() as any;
  const scenarioId = rows[0].id;

  const created = await fetch(`${baseUrl}/api/mock/scenarios/${scenarioId}/rules`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      priority: 10,
      name: '命中 id=7',
      conditions: [{ source: 'query', path: 'id', operator: 'equals', value: '7' }],
      response_status: 201,
      response_headers: { 'x-mock': 'layered' },
      response_body: '{"id":"{{query.id}}"}',
      response_body_type: 'json',
    }),
  });
  assert.equal(created.status, 200);
  const { rule } = await created.json() as any;
  assert.ok(rule?.id, '创建后未返回规则');
  assert.ok(Array.isArray(rule.conditions), 'conditions 未反序列化为数组');
  assert.equal(rule.conditions.length, 1);
  assert.deepEqual(rule.response_headers, { 'x-mock': 'layered' });
  assert.ok(!('delay_mode' in rule), '管理面出参不应多出延迟模式字段');

  const rules = await fetch(`${baseUrl}/api/mock/scenarios/${scenarioId}/rules`, { headers: authHeaders });
  assert.equal(rules.status, 200);
  const rulesBody = await rules.json() as any;
  assert.equal(rulesBody.rules.length, 1);
  assert.ok(Array.isArray(rulesBody.rules[0].conditions), '列表出参 conditions 未反序列化');

  // 更新时省略 conditions/response_headers：必须沿用库内真实值，不得被清空
  const updated = await fetch(`${baseUrl}/api/mock/rules/${rule.id}`, {
    method: 'PUT',
    headers: authHeaders,
    body: JSON.stringify({ name: '改名后仍保留条件' }),
  });
  assert.equal(updated.status, 200);
  const updatedBody = await updated.json() as any;
  assert.equal(updatedBody.rule.conditions.length, 1, '更新未保留匹配条件');
  assert.deepEqual(updatedBody.rule.response_headers, { 'x-mock': 'layered' });
});

test('Mock 数据面：免 JWT 调用命中规则并回写计数', async () => {
  const scenarios = await fetch(`${baseUrl}/api/mock/scenarios?project_id=${projectId}`, { headers: authHeaders });
  const { scenarios: rows } = await scenarios.json() as any;
  const scenario = rows[0];

  const invoked = await fetch(`${baseUrl}/mock/${scenario.token}/api/orders?id=7`, { method: 'POST', body: '{}' });
  assert.equal(invoked.status, 201);
  assert.equal(invoked.headers.get('x-mock'), 'layered');
  assert.equal(await invoked.text(), '{"id":"7"}');

  const missed = await fetch(`${baseUrl}/mock/${scenario.token}/api/orders?id=999`, { method: 'POST', body: '{}' });
  assert.equal(missed.status, 404);
  assert.equal(((await missed.json()) as any).error, 'mock_not_matched');

  const unknown = await fetch(`${baseUrl}/mock/no-such-token/api/orders`);
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: 'mock_not_found', message: 'Mock 场景不存在或已停用' });

  const rules = await fetch(`${baseUrl}/api/mock/scenarios/${scenario.id}/rules`, { headers: authHeaders });
  const rulesBody = await rules.json() as any;
  assert.equal(rulesBody.rules[0].hit_count, 1, '命中计数未回写');
});
