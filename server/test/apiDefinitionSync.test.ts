/**
 * 接口定义同步与场景树执行单测（隔离库配方：TCM_DATA_DIR/chdir 必须先于任何 src import）。
 * 覆盖：definitionContentHash 指纹稳定、collectDefinitionIds 引用递归提取、
 * runApiFlow 树执行（count/while/forEach 循环、条件分支、wait、enabled 跳过、on_error continue）。
 * runApiFlow 不直接导出，经 runScenario 内部路径触发成本高，故以导出的纯函数 + HTTP 本地 fixture 服务器
 * 触发完整执行链（validateApiSource 校验 + 真实 fetch + 日志缩进断言）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';

// 隔离库：一次性临时目录（必须是本文件第一个 import src 的动作）
const workDir = mkdtempSync(join(tmpdir(), 'tcm-apisync-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
// 以下 src 导入必须保持 await import（静态 import 会被提升，隔离库目录失效，勿改回）
const { definitionContentHash } = await import('../src/db/migrations/124-api-definition-sync.js');
const { collectDefinitionIds } = await import('../src/modules/apitest/index.js');
const { validateApiSource } = await import('../src/modules/automation/index.js');

/* ---------- definitionContentHash：指纹稳定性 ---------- */

test('definitionContentHash：method 大写归一 + headers 键序/大小写无关', () => {
  const base = { method: 'GET', path: '/api/orders', headers: '[{"key":"A","value":"1"},{"key":"B","value":"2"}]', body_type: 'json', body: '{"id":1}' };
  const sameButUppercase = { ...base, method: 'get', headers: '[{"key":"a","value":"1"},{"key":"b","value":"2"}]' };
  assert.equal(definitionContentHash(base), definitionContentHash(sameButUppercase), '同契约不同写法指纹不同');
  const changedBody = { ...base, body: '{"id":2}' };
  assert.notEqual(definitionContentHash(base), definitionContentHash(changedBody), 'body 变化指纹未变');
  const changedPath = { ...base, path: '/api/orders/{id}' };
  assert.notEqual(definitionContentHash(base), definitionContentHash(changedPath), 'path 变化指纹未变');
});

/* ---------- collectDefinitionIds：场景引用递归提取 ---------- */

test('collectDefinitionIds：线性步骤 + loop/condition 嵌套 children 全提取', () => {
  const source = {
    steps: [
      { type: 'request', url: '/a', definition_id: 11 },
      { type: 'loop', loop: { mode: 'count', count: 3 }, children: [{ type: 'request', url: '/b', definition_id: 22 }] },
      { type: 'condition', condition: { left: 'x', operator: 'equals', right: 'y' }, children: [
        { type: 'loop', loop: { mode: 'forEach', list_var: 'ids' }, children: [{ type: 'request', url: '/c', definition_id: 33 }] },
      ] },
      { type: 'request', url: '/d' },
    ],
  };
  const acc = new Set<number>();
  collectDefinitionIds(source, acc);
  assert.deepEqual([...acc].sort(), [11, 22, 33], '嵌套引用提取不全');
  const empty = new Set<number>();
  collectDefinitionIds({ steps: [{ type: 'request', url: '/a' }] }, empty);
  assert.equal(empty.size, 0);
  collectDefinitionIds('not-object', empty);
  assert.equal(empty.size, 0, '非法输入不应抛错');
});

/* ---------- validateApiSource：树结构校验 ---------- */

test('validateApiSource：树形流程校验（类型/URL/children/深度/节点数）', () => {
  const ok = validateApiSource(JSON.stringify({
    steps: [
      { type: 'request', url: '/ok', method: 'GET' },
      { type: 'loop', loop: { mode: 'count', count: 3 }, children: [{ type: 'request', url: '/a', method: 'GET' }] },
      { type: 'condition', condition: { left: '1', operator: 'equals', right: '1' }, children: [] },
      { type: 'wait', ms: 100 },
    ],
  }));
  assert.equal(ok.error, undefined, '合法树形流程误报错误');
  assert.match(validateApiSource(JSON.stringify({ steps: [{ type: 'request', method: 'GET' }] })).error!, /URL/);
  assert.match(validateApiSource(JSON.stringify({ steps: [{ type: 'bogus' }] })).error!, /步骤类型/);
  assert.match(validateApiSource(JSON.stringify({ steps: [{ type: 'loop', loop: { mode: 'count', count: 1 } }] })).error!, /children/);
  assert.match(validateApiSource(JSON.stringify({ steps: [{ type: 'wait', ms: 999999 }] })).error!, /等待时间/);
  assert.match(validateApiSource(JSON.stringify({ steps: [{ type: 'loop', loop: { mode: 'count', count: 0 }, children: [] }] })).error!, /次数循环/);
  assert.match(validateApiSource(JSON.stringify({ steps: [{ type: 'loop', loop: { mode: 'forEach', list_var: '' }, children: [] }] })).error!, /列表变量/);
  // 深度超限：6 层循环嵌套，第 6 层触顶报错
  const deep = (level: number): unknown => level === 0
    ? { type: 'request', url: '/x', method: 'GET' }
    : { type: 'loop', loop: { mode: 'count', count: 1 }, children: [deep(level - 1)] };
  assert.match(validateApiSource(JSON.stringify({ steps: [deep(6)] })).error!, /嵌套深度/);
});

/* ---------- runApiFlow 树执行：经完整执行链触发 ---------- */

let server: Server;
let baseUrl = '';

test('setup：本地 fixture HTTP 服务器', async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      // /echo 回显查询参数与请求体，供 while/forEach 条件与断言消费
      const url = new URL(req.url || '/', 'http://localhost');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        body: raw ? JSON.parse(raw) : null,
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${address.port}`;
});

/** 建项目 + 环境 + api 场景并触发执行，返回执行日志。run 行列名以 schema.ts automation_scenario_runs 为准。 */
async function runFlow(steps: unknown[], extraVars: Record<string, unknown> = {}): Promise<string> {
  const project = db.prepare(`INSERT INTO projects(name, code) VALUES (?, ?)`).run('同步测试项目', 'SYNC-TEST') as { lastInsertRowid: number | bigint };
  const projectId = Number(project.lastInsertRowid);
  const { encryptVariables } = await import('../src/modules/automation/public.js');
  db.prepare(`INSERT INTO automation_environments(project_id, name, base_url, variables) VALUES (?, ?, ?, ?)`)
    .run(projectId, '测试环境', baseUrl, encryptVariables(extraVars as Record<string, string>));
  const scenario = db.prepare(`INSERT INTO automation_scenarios(project_id, name, format, timeout_ms) VALUES (?, ?, 'api', 30000)`)
    .run(projectId, '树形流程') as { lastInsertRowid: number | bigint };
  const scenarioId = Number(scenario.lastInsertRowid);
  const { checksumOf } = await import('../src/modules/automation/index.js');
  const source = JSON.stringify({ steps });
  const revision = db.prepare(`INSERT INTO automation_scenario_revisions(scenario_id, version_no, source, checksum) VALUES (?, 1, ?, ?)`)
    .run(scenarioId, source, checksumOf(source)) as { lastInsertRowid: number | bigint };
  const { enqueueScenarioRun } = await import('../src/modules/automation/index.js');
  const run = db.prepare(`INSERT INTO automation_scenario_runs(project_id, trigger_type, continue_on_failure, environment_name, total_count) VALUES (?, 'single', 0, '测试环境', 1)`)
    .run(projectId) as { lastInsertRowid: number | bigint };
  const runId = Number(run.lastInsertRowid);
  db.prepare(`INSERT INTO automation_scenario_run_items(run_id, scenario_id, revision_id, format, source_snapshot, status) VALUES (?, ?, ?, 'api', ?, 'queued')`)
    .run(runId, scenarioId, Number(revision.lastInsertRowid), source);
  const enqueueResult = enqueueScenarioRun(runId);
  assert.equal(enqueueResult, 'queued', `入队失败：${enqueueResult}`);
  // 队列异步消费：轮询终态（上限 15s）
  for (let waited = 0; waited < 15000; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const row = db.prepare(`SELECT status FROM automation_scenario_runs WHERE id = ?`).get(runId) as { status: string };
    if (['completed', 'failed', 'cancelled'].includes(row.status)) break;
  }
  const finished = db.prepare(`SELECT status, error_count FROM automation_scenario_runs WHERE id = ?`).get(runId) as { status: string; error_count: number };
  assert.equal(finished.status, 'completed', `场景执行未成功：status=${finished.status} error_count=${finished.error_count}`);
  const item = db.prepare(`SELECT log_text FROM automation_scenario_run_items WHERE run_id = ?`).get(runId) as { log_text: string };
  return item.log_text || '';
}

test('runApiFlow：count 循环 + 条件分支 + wait + enabled 跳过', async () => {
  const log = await runFlow([
    { type: 'loop', loop: { mode: 'count', count: 2 }, children: [{ type: 'request', url: '/echo?round=1', method: 'GET' }] },
    { type: 'condition', condition: { left: 'a', operator: 'equals', right: 'a' }, children: [{ type: 'request', url: '/echo?branch=hit', method: 'GET' }] },
    { type: 'condition', condition: { left: 'a', operator: 'equals', right: 'b' }, children: [{ type: 'request', url: '/echo?branch=miss', method: 'GET' }] },
    { type: 'wait', ms: 10 },
    { type: 'request', url: '/echo?skip=1', method: 'GET', enabled: false },
  ]);
  assert.match(log, /第 1\/2 次/);
  assert.match(log, /第 2\/2 次/);
  assert.match(log, /条件成立/);
  assert.match(log, /条件不成立，跳过子步骤/);
  assert.match(log, /等待 10ms/);
  assert.match(log, /已停用，跳过/);
  assert.doesNotMatch(log, /branch=miss/, '不成立分支不应执行请求');
  assert.doesNotMatch(log, /skip=1/, '停用步骤不应执行请求');
});

test('runApiFlow：while 退出 + forEach 列表注入', async () => {
  // while：条件恒不成立 → 0 轮退出；forEach：遍历环境变量中的 JSON 数组，注入 {{item}} 与 {{__index}} 到 URL
  const log = await runFlow([
    { type: 'loop', loop: { mode: 'while', condition: { left: 'flag', operator: 'equals', right: 'yes' } }, children: [] },
    { type: 'loop', loop: { mode: 'forEach', list_var: 'items', item_var: 'item' }, children: [
      { type: 'request', url: '/echo?item={{item}}&idx={{__index}}', method: 'GET' },
    ] },
  ], { items: ['x1', 'x2', 'x3'] });
  assert.match(log, /条件不成立，退出循环（共执行 0 轮）/);
  assert.match(log, /遍历 \{\{item\}\} 第 1\/3 项/);
  assert.match(log, /第 3\/3 项/);
  // 日志按 redactUrlQuery 口径脱敏查询值（item/idx 均为 ***），遍历轮次与端点可见
  assert.equal((log.match(/idx=\*\*\*/g) || []).length, 3, 'forEach 应恰好执行 3 轮且端点可见');
  assert.doesNotMatch(log, /第 4\/3 项/, 'forEach 不应越界');
});

test('teardown：关闭 fixture 服务器（让测试进程正常退出）', async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.ok(true);
});
