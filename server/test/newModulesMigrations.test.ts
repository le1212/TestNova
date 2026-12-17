/**
 * 新模块迁移与核心逻辑单测（隔离库配方：TCM_DATA_DIR/chdir 必须先于任何 src import）。
 * 覆盖：116 性能测试表、117 接口定义表、118 组织表、121 Mock 表、124 定义同步列的建表与存量归组；
 * performanceRunner 的 options 解析/脚本冲突校验/summary 解析/NDJSON 采样；
 * apitestDefinitions 的 OpenAPI 文档解析；mockEngine 规则匹配。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 隔离库：一次性临时目录（必须是本文件第一个 import src 的动作）
const workDir = mkdtempSync(join(tmpdir(), 'tcm-newmodules-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

// db/index.js 导入即完成 initializeSchema + runMigrations（116-125 已随真实迁移链应用）
const { db } = await import('../src/db/index.js');
const { performanceK6 } = await import('../src/db/migrations/116-performance-k6.js');
const { apiDefinitions } = await import('../src/db/migrations/117-api-definitions.js');
const { organizations } = await import('../src/db/migrations/118-organizations.js');
const { mockService } = await import('../src/db/migrations/121-mock-service.js');
const { apiDefinitionSync, definitionContentHash } = await import('../src/db/migrations/124-api-definition-sync.js');
const { default: SqliteDatabase } = await import('better-sqlite3');
// 以下 src 导入必须保持 await import：静态 import 会被 ESM 提升到本文件顶部，
// 早于上方 TCM_DATA_DIR/chdir 执行，connection.ts 的 dataRoot 会指向真实库，
// 测试写入将污染 server/data/tcm.db（压测项目反复复活的事故根因，勿改回）
const {
  composeScript, parsePerformanceOptions, parseThresholdsOk, sampleNdjsonSeries, validateScriptOptionsConflict,
} = await import('../src/services/performanceRunner.js');
const { parseOpenApiDocument } = await import('../src/modules/apitest/index.js');
const { matchRule, renderResponseBody } = await import('../src/services/mockEngine.js');

// 迁移幂等性单独验证：:memory: 库先建基线再各执行两次 up（第二次必须无副作用）
const memoryDb = new SqliteDatabase(':memory:');
const { initializeSchema } = await import('../src/db/schema.js');
initializeSchema(memoryDb);
performanceK6.up(memoryDb);
performanceK6.up(memoryDb);
apiDefinitions.up(memoryDb);
apiDefinitions.up(memoryDb);
mockService.up(memoryDb);
mockService.up(memoryDb);
apiDefinitionSync.up(memoryDb);
apiDefinitionSync.up(memoryDb);

function setupProject(): number {
  const row = db.prepare(`INSERT INTO projects(name, code) VALUES (?, ?)`).run('压测项目', 'PERF-TEST') as any;
  return Number(row.lastInsertRowid);
}

test('迁移 116/117/121/124 幂等：重复 up 无副作用', () => {
  const columns = (memoryDb.prepare(`PRAGMA table_info(api_cases)`).all() as Array<{ name: string }>).map((r) => r.name);
  const definitionIdCount = columns.filter((name) => name === 'definition_id').length;
  assert.equal(definitionIdCount, 1, '重复 up 导致 definition_id 重复加列');
  const definitionHashCount = columns.filter((name) => name === 'definition_hash').length;
  assert.equal(definitionHashCount, 1, '重复 up 导致 definition_hash 重复加列');
  const mockColumns = (memoryDb.prepare(`PRAGMA table_info(mock_rules)`).all() as Array<{ name: string }>).map((r) => r.name);
  assert.equal(mockColumns.filter((name) => name === 'definition_id').length, 1, '重复 up 导致 mock_rules.definition_id 重复加列');
  const tables = new Set(
    (memoryDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((r) => r.name)
  );
  assert.ok(tables.has('performance_scenarios'));
  assert.ok(tables.has('api_definitions'));
  assert.ok(tables.has('mock_scenarios'));
  assert.ok(tables.has('mock_rules'));
});

test('隔离库迁移链：116/117/118/121 建表完整 + 124 同步列齐备', () => {
  const tables = new Set(
    (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((r) => r.name)
  );
  for (const table of ['performance_scenarios', 'performance_runs', 'api_definitions', 'organizations', 'org_members', 'mock_scenarios', 'mock_rules']) {
    assert.ok(tables.has(table), `缺少表 ${table}`);
  }
  const caseColumns = (db.prepare(`PRAGMA table_info(api_cases)`).all() as Array<{ name: string }>).map((r) => r.name);
  assert.ok(caseColumns.includes('definition_id'), 'api_cases 缺 definition_id 列');
  assert.ok(caseColumns.includes('definition_hash'), 'api_cases 缺 definition_hash 列');
  const definitionColumns = (db.prepare(`PRAGMA table_info(api_definitions)`).all() as Array<{ name: string }>).map((r) => r.name);
  assert.ok(definitionColumns.includes('content_hash'), 'api_definitions 缺 content_hash 列');
  const mockColumns = (db.prepare(`PRAGMA table_info(mock_rules)`).all() as Array<{ name: string }>).map((r) => r.name);
  assert.ok(mockColumns.includes('definition_id'), 'mock_rules 缺 definition_id 列');
  const projectColumns = (db.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name: string }>).map((r) => r.name);
  assert.ok(projectColumns.includes('org_id'), 'projects 缺 org_id 列');
});

test('迁移 124：存量定义 content_hash 回填（非空且算法稳定）', () => {
  // 隔离库带完整迁移链：直接造一行空 hash 的存量数据，重放 up（幂等）验证回填循环对存量行生效
  const project = db.prepare(`INSERT INTO projects(name, code, org_id) VALUES (?, ?, ?)`)
    .run('回填验证项目', 'BACKFILL-TEST', (db.prepare(`SELECT id FROM organizations WHERE code = 'XCSB-ORG'`).get() as { id: number }).id) as { lastInsertRowid: number | bigint };
  db.prepare(`INSERT INTO api_definitions(project_id, name, method, path, content_hash) VALUES (?, '重放存量', 'GET', '/r', '')`)
    .run(Number(project.lastInsertRowid));
  apiDefinitionSync.up(db);
  const replayed = db.prepare(`SELECT content_hash FROM api_definitions WHERE path = '/r'`).get() as { content_hash: string };
  assert.ok(replayed.content_hash && replayed.content_hash.length === 64, '存量行 content_hash 未回填');
  db.prepare(`DELETE FROM api_definitions WHERE project_id = ?`).run(Number(project.lastInsertRowid));
  db.prepare(`DELETE FROM projects WHERE id = ?`).run(Number(project.lastInsertRowid));
  // 指纹稳定性：headers 键序/大小写无关，同一契约不同写法同指纹
  const a = definitionContentHash({ method: 'get', path: '/x', headers: '[{"key":"A","value":"1"}]', body_type: 'json', body: '{}' });
  const b = definitionContentHash({ method: 'GET', path: '/x', headers: '[{"value":"1","key":"a"}]', body_type: 'json', body: '{}' });
  assert.equal(a, b, 'headers 键序/大小写敏感，指纹不稳定');
});

test('隔离库迁移链：默认组织创建 + 存量项目归组', () => {
  const org = db.prepare(`SELECT id FROM organizations WHERE code = 'XCSB-ORG'`).get() as { id: number } | undefined;
  assert.ok(org, '默认组织 XCSB-ORG 未创建');
  const unassigned = db.prepare(`SELECT COUNT(*) AS n FROM projects WHERE org_id IS NULL`).get() as { n: number };
  assert.equal(unassigned.n, 0, '存在未归组项目');
  const inOrg = db.prepare(`SELECT COUNT(*) AS n FROM projects WHERE org_id = ?`).get(org!.id) as { n: number };
  assert.ok(inOrg.n >= 1, '项目未归入默认组织');
});

test('隔离库迁移链：空半成品表 products 已清理（非空则保留）', () => {
  const tables = new Set(
    (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((r) => r.name)
  );
  // 测试库中 products 必然为空（无写入路径），两表应已被 DROP
  assert.ok(!tables.has('products'), '空半成品表 products 未清理');
});

test('performanceRunner：options 解析与脚本冲突校验', () => {
  const options = parsePerformanceOptions(JSON.stringify({ vus: 10, duration: '30s', stages: [{ duration: '10s', target: 5 }] }));
  assert.equal(options.vus, 10);
  assert.equal(options.stages?.length, 1);
  assert.throws(() => parsePerformanceOptions('not-json'), /JSON|Unexpected/);
  assert.ok(validateScriptOptionsConflict("export const options = { vus: 1 };\nexport default function () {}"), '未拦截脚本内 options 声明');
  assert.equal(validateScriptOptionsConflict('export default function () {}'), null);
  const composed = composeScript('export default function () {}', { vus: 3 });
  assert.match(composed, /export const options = /);
});

test('performanceRunner：summary 阈值判定与 NDJSON 采样', () => {
  const summary = {
    metrics: {
      http_req_duration: { thresholds: { 'p(95)<500': { ok: true } } },
      http_req_failed: { thresholds: { 'rate<0.01': { ok: false } } },
    },
  };
  assert.equal(parseThresholdsOk(summary as any), false, '存在未达标阈值应判 false');
  assert.equal(parseThresholdsOk({ metrics: {} } as any), null, '无阈值应判 null');
  const ndjson = [
    JSON.stringify({ type: 'Metric', metric: 'http_reqs', data: {} }),
    JSON.stringify({ type: 'Point', metric: 'http_reqs', data: { value: 1, time: '2026-01-01T00:00:00Z' } }),
    JSON.stringify({ type: 'Point', metric: 'http_reqs', data: { value: 3, time: '2026-01-01T00:00:01Z' } }),
    'not-a-json-line',
    JSON.stringify({ type: 'Point', metric: 'http_req_duration', data: { value: 120.5, time: '2026-01-01T00:00:01Z' } }),
  ].join('\n');
  const series = sampleNdjsonSeries(ndjson);
  const reqs = series.find((s) => s.metric === 'http_reqs');
  assert.ok(reqs, 'http_reqs 系列缺失');
  assert.equal(reqs!.points.length, 2);
  assert.equal(reqs!.points[1].v, 3);
  const duration = series.find((s) => s.metric === 'http_req_duration');
  assert.equal(duration?.points[0].v, 120.5);
});

test('apitestDefinitions：OpenAPI 文档解析（summary 命名 + operationId/METHOD 兜底）', () => {
  const doc = JSON.stringify({
    openapi: '3.0.0',
    paths: {
      '/orders': {
        get: { summary: '查询订单列表' },
        post: { operationId: 'createOrder', description: '创建订单' },
      },
      '/orders/{id}': {
        get: { summary: '订单详情' },
        delete: {},
      },
    },
  });
  const parsed = parseOpenApiDocument(doc);
  assert.equal(parsed.definitions.length, 4, '四个操作全部解析');
  const getOrders = parsed.definitions.find((d) => d.path === '/orders' && d.method === 'GET');
  assert.equal(getOrders?.name, '查询订单列表');
  const createOrder = parsed.definitions.find((d) => d.method === 'POST');
  assert.equal(createOrder?.name, 'createOrder');
  const deleteOrder = parsed.definitions.find((d) => d.method === 'DELETE');
  assert.equal(deleteOrder?.name, 'DELETE /orders/{id}', '无名操作按 METHOD path 兜底命名');
  assert.throws(() => parseOpenApiDocument('not-json'), /JSON/);
});

test('mockEngine：规则匹配优先级与响应模板插值', () => {
  const baseRule = {
    id: 1, priority: 100, conditions: [], response_status: 200, response_headers: {},
    response_body: '', response_body_type: 'json' as const, delay_ms: 0,
  };
  const request = { method: 'GET', path: '/api/orders', query: { id: '42' }, headers: { 'x-trace': 'abc' }, body: { code: 0, data: { list: [] } } };
  // 无条件兜底规则命中
  assert.equal(matchRule([{ ...baseRule }], request)?.id, 1);
  // priority 升序取首个全命中
  const ordered = [
    { ...baseRule, id: 2, priority: 200, response_body: 'fallback', conditions: [] },
    { ...baseRule, id: 3, priority: 50, response_body: 'query-hit', conditions: [{ source: 'query', path: 'id', operator: 'equals', value: '42' }] },
  ];
  assert.equal(matchRule(ordered, request)?.id, 3);
  // header 大小写不敏感 + body 点路径
  const mixed = [
    { ...baseRule, id: 4, conditions: [{ source: 'header', path: 'X-TRACE', operator: 'equals', value: 'abc' }] },
    { ...baseRule, id: 5, conditions: [{ source: 'body', path: 'code', operator: 'equals', value: 0 }] },
  ];
  assert.equal(matchRule(mixed, request)?.id, 4);
  // 响应模板插值
  const rendered = renderResponseBody(
    { ...baseRule, response_body: '{"queryId":"{{query.id}}","trace":"{{header.x-trace}}"}', response_body_type: 'json' },
    request,
  );
  assert.deepEqual(JSON.parse(rendered), { queryId: '42', trace: 'abc' });
});

test('接口定义 spawn-case 链路：定义→用例回填 definition_id', () => {
  const projectId = setupProject();
  const def = db.prepare(
    `INSERT INTO api_definitions(project_id, name, method, path, headers, body, body_type, folder) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(projectId, '查询订单', 'GET', '/api/orders', '[]', '', 'none', '订单中心') as any;
  const defId = Number(def.lastInsertRowid);
  db.prepare(`INSERT INTO api_case_folders(project_id, folder) VALUES (?, ?)`).run(projectId, '订单中心');
  const spawned = db.prepare(
    `INSERT INTO api_cases(project_id, name, method, url, headers, body, body_type, description, definition_id, folder) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(projectId, '查询订单', 'GET', '/api/orders', '[]', '', 'none', '由接口定义派生', defId, '订单中心') as any;
  const caseRow = db.prepare(`SELECT definition_id, folder FROM api_cases WHERE id = ?`).get(Number(spawned.lastInsertRowid)) as any;
  assert.equal(caseRow.definition_id, defId);
  assert.equal(caseRow.folder, '订单中心');
  // 删除定义：用例保留、引用回置 NULL（ON DELETE SET NULL 语义的手工对齐路径）
  db.prepare(`UPDATE api_cases SET definition_id = NULL WHERE definition_id = ?`).run(defId);
  db.prepare(`UPDATE api_definitions SET status = 'retired' WHERE id = ?`).run(defId);
  const retained = db.prepare(`SELECT id FROM api_cases WHERE id = ?`).get(Number(spawned.lastInsertRowid));
  assert.ok(retained, '删除定义后用例被误删');
  const cleared = db.prepare(`SELECT definition_id FROM api_cases WHERE id = ?`).get(Number(spawned.lastInsertRowid)) as any;
  assert.equal(cleared.definition_id, null);
});
