/**
 * 接口用例/定义写入服务层 + MCP 写工具单测：
 * - 服务层：校验归一（方法/路径/headers/body_type 白名单）、CRUD、定义查重、
 *   spawn 派生（同名加序号+definition_hash 回填）、sync 同步（覆盖契约要素/保留实例化资产）
 * - MCP 工具：create/update api_case + api_definition、spawn/sync 全链
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAsyncDatabase } from '../src/db/async.js';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-apicase-write-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { seedRbac } = await import('../src/rbac.js');
const {
  createApiCase, updateApiCase, createApiDefinition, updateApiDefinition,
  spawnApiCaseFromDefinition, syncApiCaseFromDefinition, ApiWriteError,
} = await import('../src/modules/apitest/index.js');
const { normalizeApiCaseInput, normalizeApiDefinitionInput } = await import('../src/modules/apitest/services/caseWrite.js');
const { definitionContentHash } = await import('../src/db/migrations/124-api-definition-sync.js');

seedRbac(db);
const projectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('接口写入项目', 'APIW')`).run().lastInsertRowid);

test('校验归一：方法/路径/headers/body_type 白名单 + 必填拒绝', () => {
  // 合法方法原样保留
  assert.equal(normalizeApiCaseInput({ name: 'A', url: '/x', method: 'post' }).method, 'POST');
  // 白名单外**报错**而非静默回落（回落会改变请求语义：D6）
  assert.throws(() => normalizeApiCaseInput({ name: 'A', url: '/x', method: 'FOO' }), /请求方法无效/);
  assert.throws(() => normalizeApiCaseInput({ name: 'A', url: '/x', body_type: 'weird' }), /请求体类型无效/);
  // 路径自动补前导斜杠
  assert.equal(normalizeApiDefinitionInput({ name: 'B', path: 'api/orders' }).path, '/api/orders');
  assert.equal(normalizeApiDefinitionInput({ name: 'B', path: '/api/orders' }).path, '/api/orders');
  // headers 必须是数组
  assert.throws(() => normalizeApiCaseInput({ name: 'A', url: '/x', headers: '{"a":1}' }), /数组/);
  assert.equal(normalizeApiCaseInput({ name: 'A', url: '/x', headers: '[{"key":"X","value":"1"}]' }).headers, '[{"key":"X","value":"1"}]');
  // 必填拒绝
  assert.throws(() => normalizeApiCaseInput({ name: '', url: '/x' }), /名称必填/);
  assert.throws(() => normalizeApiCaseInput({ name: 'A', url: '' }), /地址必填/);
  assert.throws(() => normalizeApiDefinitionInput({ name: '', path: '/x' }), /名称必填/);
  // 超大 body 拒绝
  assert.throws(() => normalizeApiCaseInput({ name: 'A', url: '/x', body: 'x'.repeat(2 * 1024 * 1024 + 1) }), /过大/);
  // 挂接 ID 必须是正整数：NaN 会被 SQLite 当 NULL 静默丢掉挂接，提前报错
  assert.throws(() => normalizeApiCaseInput({ name: 'A', url: '/x', definition_id: 'abc' }), /定义 ID 无效/);
  assert.throws(() => normalizeApiCaseInput({ name: 'A', url: '/x', definition_id: 0 }), /定义 ID 无效/);
});

test('定义 CRUD：创建/更新 + method+path 组合查重（active 排除自身）', async () => {
  const def1 = await createApiDefinition(projectId, { name: '查询订单', method: 'GET', path: '/api/orders/{id}', folder: '订单/查询' }, 'admin');
  assert.ok(Number(def1.id) > 0);
  assert.equal(def1.method, 'GET');
  assert.equal(def1.path, '/api/orders/{id}');
  assert.ok(String(def1.content_hash).length > 0, 'content_hash 必须落库');
  // 查重：同 method+path 组合拒绝
  await assert.rejects(() => createApiDefinition(projectId, { name: '重复', method: 'GET', path: '/api/orders/{id}' }, 'admin'), /已存在/);
  // 更新：查重排除自身（改名不撞）
  const updated = await updateApiDefinition(Number(def1.id), projectId, { name: '查询订单V2' }, 'admin');
  assert.equal(updated.name, '查询订单V2');
  // 更新：改成与另一条定义完全相同的 method+path 组合才撞（method 不同不算撞）
  const def2 = await createApiDefinition(projectId, { name: '创建订单', method: 'POST', path: '/api/orders' }, 'admin');
  await assert.rejects(() => updateApiDefinition(Number(def2.id), projectId, { method: 'GET', path: '/api/orders/{id}' }, 'admin'), /已存在/);
  void def2;
});

test('用例 CRUD：创建（含 definition_id 挂接）+ 更新（编辑重算 definition_hash）', async () => {
  const def = await createApiDefinition(projectId, { name: '登录', method: 'POST', path: '/api/login', headers: '[{"key":"Content-Type","value":"application/json"}]', body: '{"user":"a"}', body_type: 'json' }, 'admin');
  // 无挂接创建
  const c1 = await createApiCase(projectId, { name: '裸用例', url: '/api/ping', method: 'GET' }, 'admin');
  assert.equal(c1.definition_id, null);
  assert.equal(c1.definition_hash, '');
  // 挂接创建：definition_hash 自动回填 = 定义当前指纹
  const c2 = await createApiCase(projectId, { name: '登录-正常', url: '/api/login', method: 'POST', definition_id: Number(def.id) }, 'admin');
  assert.equal(c2.definition_id, Number(def.id));
  assert.equal(c2.definition_hash, definitionContentHash({ method: 'POST', path: '/api/login', headers: String(def.headers), body_type: String(def.body_type), body: String(def.body) } as any));
  // 更新：编辑 url（实例化资产）不改契约要素 → definition_hash 不变（口径与 REST PUT 一致）
  const before = String(c2.definition_hash);
  const c2edited = await updateApiCase(Number(c2.id), { name: '登录-正常', url: '/api/login?x=1', method: 'POST', headers: String(def.headers), body: String(def.body), body_type: 'json' }, 'admin');
  assert.equal(c2edited.definition_hash, before, '仅改 url 不影响契约指纹');
  // 编辑契约要素（body）→ definition_hash 随之变化
  const c2body = await updateApiCase(Number(c2.id), { name: '登录-正常', url: '/api/login?x=1', method: 'POST', headers: String(def.headers), body: '{"user":"b"}', body_type: 'json' }, 'admin');
  assert.notEqual(c2body.definition_hash, before, '编辑契约要素后 hash 应变化');
  // 挂接不存在的定义拒绝
  await assert.rejects(() => createApiCase(projectId, { name: 'X', url: '/x', definition_id: 99999 }, 'admin'), /定义不存在/);
});

test('spawn 派生：同名加序号 + definition_id/definition_hash 回填进同步链', async () => {
  const def = await createApiDefinition(projectId, { name: '支付', method: 'POST', path: '/api/pay' }, 'admin');
  const s1 = await spawnApiCaseFromDefinition(Number(def.id), projectId, undefined, 'admin');
  assert.equal(s1.name, '支付');
  assert.equal(s1.definition_id, Number(def.id));
  assert.ok(String(s1.definition_hash).length > 0);
  const s2 = await spawnApiCaseFromDefinition(Number(def.id), projectId, undefined, 'admin');
  assert.equal(s2.name, '支付-2', '同名自动加序号');
  const s3 = await spawnApiCaseFromDefinition(Number(def.id), projectId, '支付-自定义', 'admin');
  assert.equal(s3.name, '支付-自定义');
});

test('sync 同步：覆盖契约要素保留实例化资产 + 未挂接/无快照拒绝', async () => {
  const def = await createApiDefinition(projectId, { name: '退款', method: 'POST', path: '/api/refund', headers: '[]', body: '{"amt":1}', body_type: 'json' }, 'admin');
  const spawned = await spawnApiCaseFromDefinition(Number(def.id), projectId, '退款-用例', 'admin');
  // 改定义（body 变了 → content_hash 变）
  await updateApiDefinition(Number(def.id), projectId, { body: '{"amt":2}' }, 'admin');
  const defAfter = db.prepare(`SELECT content_hash FROM api_definitions WHERE id = ?`).get(Number(def.id)) as any;
  // 同步：method/headers/body_type/body 按定义覆盖，url/name 保留，definition_hash 刷成新指纹
  const synced = await syncApiCaseFromDefinition(Number(def.id), projectId, Number(spawned.id), 'admin');
  assert.equal(synced.body, '{"amt":2}');
  assert.equal(synced.name, '退款-用例', '名称保留');
  assert.equal(synced.url, '/api/refund', 'URL 保留');
  assert.equal(synced.definition_hash, defAfter.content_hash, 'hash 刷为定义当前指纹');
  // 未挂接定义拒绝
  const orphan = await createApiCase(projectId, { name: '孤儿', url: '/x' }, 'admin');
  await assert.rejects(() => syncApiCaseFromDefinition(Number(def.id), projectId, Number(orphan.id), 'admin'), /未挂接/);
  // 无快照拒绝
  const noSnapshot = db.prepare(`INSERT INTO api_cases(project_id, name, url, definition_id, definition_hash) VALUES (?, '无快照', '/y', ?, '')`).run(projectId, Number(def.id));
  await assert.rejects(() => syncApiCaseFromDefinition(Number(def.id), projectId, Number(noSnapshot.lastInsertRowid), 'admin'), /无定义快照/);
});

test('定义查重冲突：回带既有定义 ID + 软删行复用激活 + 冲突说明软删状态', async () => {
  const def = await createApiDefinition(projectId, { name: '冲突源', method: 'GET', path: '/api/conflict' }, 'admin');
  let dup: any = null;
  try {
    await createApiDefinition(projectId, { name: '冲突副本', method: 'GET', path: '/api/conflict' }, 'admin');
  } catch (error) {
    dup = error;
  }
  assert.ok(dup instanceof ApiWriteError, '同 method+path 必须拒绝');
  assert.equal(dup.detail.definitionId, Number(def.id), '冲突必须回带既有定义 ID（路由直接透出，无需重查）');
  // 软删行仍占唯一键：重建复用同一行并激活（不再撞 UNIQUE 抛 500）
  db.prepare(`UPDATE api_definitions SET status = 'retired' WHERE id = ?`).run(Number(def.id));
  const revived = await createApiDefinition(projectId, { name: '冲突复活', method: 'GET', path: '/api/conflict' }, 'admin');
  assert.equal(Number(revived.id), Number(def.id));
  assert.equal(revived.status, 'active');
  // 更新撞上已软删的同方法同路径行：拒绝并说明对方处于已删除状态
  const other = await createApiDefinition(projectId, { name: '另一条', method: 'POST', path: '/api/other' }, 'admin');
  db.prepare(`UPDATE api_definitions SET status = 'retired' WHERE id = ?`).run(Number(def.id));
  let conflict: any = null;
  try {
    await updateApiDefinition(Number(other.id), projectId, { method: 'GET', path: '/api/conflict' }, 'admin');
  } catch (error) {
    conflict = error;
  }
  assert.ok(conflict instanceof ApiWriteError, '更新撞唯一键必须被拦截');
  assert.equal(conflict.detail.definitionId, Number(def.id));
  assert.match(conflict.message, /已删除状态/, 'message 必须说明冲突行处于软删状态');
});

test('MCP 部分更新：只改实例化资产不重算指纹（不把 stale 用例洗成已同步）', async () => {
  const def = await createApiDefinition(projectId, {
    name: '洗白检查', method: 'POST', path: '/api/wash',
    headers: '[{"key":"X-Token","value":"t1"}]', body: '{"v":1}', body_type: 'json',
  }, 'admin');
  const spawned = await spawnApiCaseFromDefinition(Number(def.id), projectId, undefined, 'admin');
  const snapshot = String(spawned.definition_hash);
  // 定义侧变更 → 用例进入 stale（指纹落后于定义）
  await updateApiDefinition(Number(def.id), projectId, { path: '/api/wash/v2', body: '{"v":2}' }, 'admin');
  // 仅改描述：指纹必须保持旧值（若按定义新路径重算会产出混合指纹，把 stale 洗成已同步）
  const renamed = await updateApiCase(Number(spawned.id), { description: '只改描述' }, 'admin', { partial: true });
  assert.equal(renamed.definition_hash, snapshot, '非契约字段更新不得改指纹');
  // null 视为未传：非空请求头必须原样保留（夹具非空才能区分「保留」与「清空」）
  assert.equal(spawned.headers, '[{"key":"X-Token","value":"t1"}]');
  const kept = await updateApiCase(Number(spawned.id), { headers: null }, 'admin', { partial: true });
  assert.equal(kept.headers, String(spawned.headers), 'null 不得当成清空');
  // 改契约要素：指纹刷新为定义当前值（出 stale 态）
  const synced = await updateApiCase(Number(spawned.id), { body: '{"v":2}' }, 'admin', { partial: true });
  const defNow = db.prepare(`SELECT content_hash FROM api_definitions WHERE id = ?`).get(Number(def.id)) as any;
  assert.equal(synced.definition_hash, defNow.content_hash, '契约要素变更后指纹必须对齐定义');
});

test('MCP 工具注册：6 个接口用例/定义写工具在注册表中', async () => {
  // 工具注册是 write.ts 模块副作用（顶层循环 registerMcpTool），必须先 import 写工具模块
  await import('../src/mcpServer/tools/write.js');
  const { listMcpServerTools } = await import('../src/mcpServer/registry.js');
  const names = listMcpServerTools().map((t: any) => t.name);
  for (const expected of ['create_api_case', 'update_api_case', 'create_api_definition', 'update_api_definition', 'spawn_api_case', 'sync_api_case']) {
    assert.ok(names.includes(expected), `MCP 工具 ${expected} 未注册`);
  }
});

test('MCP 工具调用链：create/spawn/sync 真实落库（权限与审计走既有门禁）', async () => {
  await import('../src/mcpServer/tools/write.js');
  const { listMcpServerTools, callMcpTool, resolveMcpToolContext } = await import('../src/mcpServer/registry.js');
  const tools = listMcpServerTools();
  const find = (name: string) => tools.find((t: any) => t.name === name)!;
  const audits: string[] = [];
  const ctx = resolveMcpToolContext({ id: 1, display_name: '管理员', username: 'admin', role: 'admin' }, createAsyncDatabase(db), (action) => { audits.push(action); });

  // 创建接口定义
  const defResult = await callMcpTool(find('create_api_definition'), {
    project_id: projectId, name: 'MCP定义', method: 'POST', path: '/api/mcp', body: '{"a":1}', body_type: 'json',
  }, ctx);
  const defPayload = JSON.parse((defResult.content[0] as any).text) as { definition: { id: number } };
  assert.ok(defPayload.definition.id > 0);
  assert.ok(audits.includes('mcp_api_definition_create'), 'MCP 审计必须落');

  // 创建接口用例（挂接定义）
  const caseResult = await callMcpTool(find('create_api_case'), {
    project_id: projectId, name: 'MCP用例', method: 'POST', url: '/api/mcp', definition_id: defPayload.definition.id,
  }, ctx);
  const casePayload = JSON.parse((caseResult.content[0] as any).text) as { case: { id: number; definition_hash: string } };
  assert.ok(casePayload.case.id > 0);
  assert.ok(casePayload.case.definition_hash.length > 0, '挂接后必须回填 definition_hash');

  // 从定义派生用例
  const spawnResult = await callMcpTool(find('spawn_api_case'), { definition_id: defPayload.definition.id }, ctx);
  const spawnPayload = JSON.parse((spawnResult.content[0] as any).text) as { case: { id: number; name: string } };
  assert.equal(spawnPayload.case.name, 'MCP定义');

  // 同步定义变更到用例
  await callMcpTool(find('update_api_definition'), { definition_id: defPayload.definition.id, body: '{"a":2}' }, ctx);
  const syncResult = await callMcpTool(find('sync_api_case'), { definition_id: defPayload.definition.id, case_id: casePayload.case.id }, ctx);
  const syncPayload = JSON.parse((syncResult.content[0] as any).text) as { case: { body: string } };
  assert.equal(syncPayload.case.body, '{"a":2}', '同步应覆盖契约要素');
});

test('MCP update_api_case：只传一个字段，其余字段保持原值（部分更新不丢数据）', async () => {
  await import('../src/mcpServer/tools/write.js');
  const { listMcpServerTools, callMcpTool, resolveMcpToolContext } = await import('../src/mcpServer/registry.js');
  const tools = listMcpServerTools();
  const find = (name: string) => tools.find((t: any) => t.name === name)!;
  const ctx = resolveMcpToolContext({ id: 1, display_name: '管理员', username: 'admin', role: 'admin' }, createAsyncDatabase(db), () => undefined);

  const created = await callMcpTool(find('create_api_case'), {
    project_id: projectId,
    name: '部分更新用例',
    method: 'POST',
    url: '/api/partial',
    headers: [{ key: 'X-Token', value: 'abc' }],
    body: '{"a":1}',
    body_type: 'json',
    assertions: [{ kind: 'status', expected: 200 }],
    scripts: 'pm.test()',
    description: '原描述',
    folder: '用户端/登录',
  }, ctx);
  const caseId = (JSON.parse((created.content[0] as any).text) as { case: { id: number } }).case.id;

  // 只传 description：其余 9 个字段必须保持原值
  const updated = await callMcpTool(find('update_api_case'), { case_id: caseId, description: '新描述' }, ctx);
  const row = JSON.parse((updated.content[0] as any).text) as { case: Record<string, any> };
  assert.equal(row.case.description, '新描述');
  assert.equal(row.case.method, 'POST', 'method 未传须保持');
  assert.equal(row.case.url, '/api/partial', 'url 未传须保持');
  assert.equal(row.case.body, '{"a":1}', 'body 未传须保持');
  assert.equal(row.case.body_type, 'json', 'body_type 未传须保持');
  assert.deepEqual(JSON.parse(String(row.case.headers)), [{ key: 'X-Token', value: 'abc' }], 'headers 未传须保持');
  assert.deepEqual(JSON.parse(String(row.case.assertions)), [{ kind: 'status', expected: 200 }], 'assertions 未传须保持');
  assert.equal(row.case.scripts, 'pm.test()', 'scripts 未传须保持');
  assert.equal(row.case.folder, '用户端/登录', 'folder 未传须保持');
  assert.equal(row.case.name, '部分更新用例', 'name 未传须保持');
});
