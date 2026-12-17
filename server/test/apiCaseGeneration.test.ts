/**
 * 接口定义驱动 AI 生成用例单测：
 * - kind 路由互斥（getTaskOfKind 跨 kind 返回 null 防串任务）
 * - create：definition 校验（不存在/已删/跨项目拒绝）、幂等 requestKey、预检二段式
 * - consume 落链：api_cases 写 definition_id + definition_hash（= definitionContentHash 单一来源），stale 判定联动
 * - 通知类型注册（api_case_generation）
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-api-gen-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const {
  consumeApiCaseGenerationTask, createApiCaseGenerationTask, getApiCaseGenerationTask,
  precheckExistingDefinitionCases,
} = await import('../src/modules/apitest/index.js');
const { definitionContentHash } = await import('../src/db/migrations/124-api-definition-sync.js');
const { seedRbac } = await import('../src/rbac.js');

seedRbac(db);
const admin = { id: 1, username: 'admin', display_name: '管理员', role: 'admin', session_version: 1 };
const adminId = 1;
const projectRow = db.prepare(`INSERT INTO projects(name, code) VALUES ('接口生成项目', 'APGEN-TEST')`).run() as any;
const projectId = Number(projectRow.lastInsertRowid);
const otherProject = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('别的项目', 'APGEN-OTHER')`).run().lastInsertRowid);

const definitionRow = db.prepare(
  `INSERT INTO api_definitions(project_id, name, method, path, headers, body, body_type, response_definition, description)
   VALUES (?, '查询订单', 'GET', '/api/orders/{id}', '[{"key":"Authorization","value":"Bearer x"}]', '', 'json', '{"code":0,"data":{"orderId":"string"}}', '按 ID 查询订单')`
).run(projectId) as any;
const definitionId = Number(definitionRow.lastInsertRowid);
const definition = db.prepare(`SELECT * FROM api_definitions WHERE id = ?`).get(definitionId) as any;

test('create：正常创建（requirement_id=0 约定 + prompt_version）', async () => {
  const row = await createApiCaseGenerationTask({
    projectId, userId: adminId, definitionId,
    options: { count: 3, style: '详细' },
    requestKey: 'apgen-key-1',
  }) as any;
  assert.ok(row.id > 0);
  assert.equal(row.kind, 'api_case_generation');
  const raw = db.prepare(`SELECT requirement_id, prompt_version, scope_json FROM requirement_extraction_tasks WHERE id = ?`).get(row.id) as any;
  assert.equal(raw.requirement_id, 0, '接口来源任务 requirement_id 必须=0');
  assert.ok(raw.prompt_version.startsWith('api-case-generation-v1'));
  const scope = JSON.parse(raw.scope_json);
  assert.equal(scope.definition_id, definitionId);
  assert.equal(scope.contract.method, 'GET');
  assert.equal(scope.definition_hash, definitionContentHash(definition), '契约指纹未随 scope 冻结');
});

test('create：跨项目定义拒绝 + 已删定义拒绝 + 幂等回查', async () => {
  const otherDef = Number(db.prepare(
    `INSERT INTO api_definitions(project_id, name, method, path) VALUES (?, '他项目接口', 'GET', '/x')`
  ).run(otherProject).lastInsertRowid);
  await assert.rejects(
    () => createApiCaseGenerationTask({ projectId, userId: adminId, definitionId: otherDef, options: {} }),
    /不存在或无权访问/,
  );
  // 已删定义拒绝用本项目定义验证（跨项目会被第一个 404 同形先拦，行为正确）
  db.prepare(`UPDATE api_definitions SET status = 'retired' WHERE id = ?`).run(otherProject ? definitionId : definitionId);
  await assert.rejects(
    () => createApiCaseGenerationTask({ projectId, userId: adminId, definitionId, options: {} }),
    /已删除/,
  );
  // 恢复主定义状态供后续测试
  db.prepare(`UPDATE api_definitions SET status = 'active' WHERE id = ?`).run(definitionId);
  // 幂等：同 requestKey 回查同一任务
  const again = await createApiCaseGenerationTask({
    projectId, userId: adminId, definitionId,
    options: { count: 3 }, requestKey: 'apgen-key-1',
  }) as any;
  assert.equal(again.id, db.prepare(`SELECT id FROM requirement_extraction_tasks WHERE request_key LIKE '%apgen-key-1' AND kind='api_case_generation'`).get()!.id);
});

test('预检二段式：定义下已有用例时返回命中摘要', async () => {
  db.prepare(`INSERT INTO api_cases(project_id, name, method, url, definition_id) VALUES (?, '已有用例A', 'GET', '/api/orders/1', ?)`).run(projectId, definitionId);
  const precheck = await precheckExistingDefinitionCases(projectId, definitionId);
  assert.equal(precheck.count, 1);
  assert.deepEqual(precheck.titles, ['已有用例A']);
  const empty = await precheckExistingDefinitionCases(projectId, otherProject + 9999);
  assert.equal(empty.count, 0);
});

test('consume 落链：definition_id + definition_hash 写入并进入 stale 判定', async () => {
  const row = await createApiCaseGenerationTask({
    projectId, userId: adminId, definitionId,
    options: { count: 2 }, requestKey: 'apgen-key-consume',
  }) as any;
  // 模拟任务成功（绕过真实 AI 调用：直接写结果）
  db.prepare(`UPDATE requirement_extraction_tasks SET status = 'succeeded', result_json = ?, progress_json = ? WHERE id = ?`)
    .run(
      JSON.stringify({ cases: [
        { title: '正常查询订单', precondition: '1. 有效 token', steps: ['GET /api/orders/1'], expected: '步骤1预期：HTTP 200，data.orderId 非空', priority: 'P1', type: '接口', tags: [] },
        { title: '非法 ID 边界', precondition: '1. 有效 token', steps: ['GET /api/orders/-1'], expected: '步骤1预期：HTTP 400 或业务错误码', priority: 'P2', type: '接口', tags: [] },
      ] }),
      JSON.stringify({ done: 2, total: 2, cases: 2 }),
      row.id,
    );
  const consume1 = await consumeApiCaseGenerationTask(row.id, adminId, true, null);
  assert.equal(consume1.imported, 2);
  const imported = db.prepare(`SELECT id, name, definition_id, definition_hash FROM api_cases WHERE name LIKE '正常查询订单%' OR name LIKE '非法 ID 边界%'`).all() as Array<any>;
  assert.equal(imported.length, 2);
  for (const item of imported) {
    assert.equal(item.definition_id, definitionId, '未挂接定义');
    assert.equal(item.definition_hash, definitionContentHash(definition), 'definition_hash 未按单一来源算法写入');
  }
  // 重复消费拒绝
  await assert.rejects(() => consumeApiCaseGenerationTask(row.id, adminId, true, null), /重复导入/);
});

test('getApiCaseGenerationTask：跨用户非管理员拒绝 + kind 互斥', async () => {
  const otherUser = Number(db.prepare(`INSERT INTO users(username, password_hash, display_name, role, status) VALUES ('genuser', 'x', '生成用户', 'member', 'active')`).run().lastInsertRowid);
  const row = await createApiCaseGenerationTask({ projectId, userId: otherUser, definitionId, options: {}, requestKey: 'apgen-key-other' }) as any;
  await assert.rejects(() => getApiCaseGenerationTask(row.id, adminId, false), /仅任务创建者或管理员/);
  // kind 互斥：拿 case_generation 任务的 id 查 api kind 应报不存在
  db.prepare(`INSERT INTO requirement_extraction_tasks(project_id, requirement_id, created_by_user_id, status, kind, created_at, updated_at)
    VALUES (?, 0, ?, 'running', 'case_generation', datetime('now','localtime'), datetime('now','localtime'))`).run(projectId, adminId);
  const caseGenId = Number(db.prepare(`SELECT id FROM requirement_extraction_tasks WHERE kind='case_generation' ORDER BY id DESC LIMIT 1`).get()!.id);
  await assert.rejects(() => getApiCaseGenerationTask(caseGenId, adminId, true), /任务不存在/);
});

test('通知类型注册：api_case_generation 在 NOTIFICATION_TYPES 内', async () => {
  const { NOTIFICATION_TYPES } = await import('../src/modules/notifications/public.js');
  assert.ok((NOTIFICATION_TYPES as readonly string[]).includes('api_case_generation'), '通知类型未注册');
});
