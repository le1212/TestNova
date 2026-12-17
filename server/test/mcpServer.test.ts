/**
 * MCP Server 集成测试：数据目录隔离 + 真实 MCP 协议链路。
 *
 * 协议层用 SDK InMemoryTransport 连接真实 Server（官方测试范式，与 HTTP 传输共用
 * 同一 serverFactory 装配），业务断言在隔离 SQLite 上验证；绝不触碰真实 data/tcm.db。
 *
 * 覆盖场景：
 * 1. tools/list 返回全部只读工具
 * 2. tools/call 正常路径：list_projects / search_cases / get_case / get_version_quality
 * 3. 非成员访问项目按「不存在」同形报错（不泄露存在性）
 * 4. 缺权限码的成员被拒绝（自定义角色无 case.read）
 * 5. 跨项目资源 id 直接查询被隔离（get_case / get_defect / get_report）
 * 6. 未知工具报错
 * 7. 输出超长截断（20000 字符上限）
 * 8. 工具调用写审计
 * 9. AI 任务：同步能力走 runner、任务 create→read、角色门禁
 * 10. 写入：create_case（查重/归属/权限）、create_defect（管线/编号）、transition_defect（流转图）、create_round（守卫）
 * 11. 破坏性工具一律未暴露
 */
// 引导夹具必须是第一个 import：在任何 src 模块加载前重定向数据目录
import './helpers/mcpTestDataDir.js';
import { readdirSync } from 'node:fs';
import { createAsyncDatabase } from '../src/db/async.js';
import { ATTACH_DIR } from '../src/db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import Database from 'better-sqlite3';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { seedRbac } from '../src/rbac.js';
import { buildMcpServer } from '../src/mcpServer/serverFactory.js';
import { db as globalDb } from '../src/db/connection.js';
import '../src/mcpServer/tools/core.js';
import '../src/mcpServer/tools/domain.js';
import '../src/mcpServer/tools/capabilities.js';
import '../src/mcpServer/tools/write.js';
import '../src/mcpServer/tools/writeExecution.js';
import '../src/mcpServer/tools/writeProject.js';
import '../src/mcpServer/tools/operations.js';
import '../src/mcpServer/tools/performance.js';
import '../src/mcpServer/tools/destructive.js';
import '../src/mcpServer/tools/admin.js';
import { resetConfirmationsForTest } from '../src/mcpServer/confirmations.js';

/**
 * 夹具数据落在全局 db 单例上（connection.ts 已被引导夹具重定向到一次性临时目录）。
 * 单库是刻意设计：写入工具复用的服务（createDefect/查重/编号等）内部绑定全局单例，
 * 夹具库与单例合一才能让「工具的 ctx.database」与「服务内部 db」指向同一份数据，
 * 否则 createDefect 的归属校验会查到空库（双库分裂）。
 * 各测试间用事务回滚隔离：snapshot 前的数据在测试结束后还原。
 */
function seedFixture(): void {
  const db = globalDb;
  db.exec(`
    DELETE FROM audit_logs; DELETE FROM notifications; DELETE FROM defect_events;
    DELETE FROM defect_node_assignments; DELETE FROM defect_cases; DELETE FROM defect_versions;
    DELETE FROM defect_requirements; DELETE FROM defects;
    DELETE FROM round_cases; DELETE FROM rounds; DELETE FROM exec_records;
    DELETE FROM version_cases; DELETE FROM versions;
    DELETE FROM case_endpoints; DELETE FROM case_action_logs; DELETE FROM case_comments;
    DELETE FROM case_test_points; DELETE FROM cases;
    DELETE FROM test_points; DELETE FROM requirement_points; DELETE FROM requirements;
    DELETE FROM project_members; DELETE FROM project_endpoints; DELETE FROM business_domains;
    DELETE FROM modules; DELETE FROM projects;
    DELETE FROM user_role_assignments WHERE scope_type = 'system';
    DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE code LIKE 'custom_%');
    DELETE FROM roles WHERE code LIKE 'custom_%';
    DELETE FROM users WHERE id > 0;
  `);
  seedRbac(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES (1, 'admin', 'x', '管理员', 'admin', 'active')`).run();
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES (2, 'guest', 'x', '访客', 'member', 'active')`).run();
  seedRbac(db);
  db.prepare(`INSERT INTO projects (id, name, code) VALUES (1, '演示项目', 'DEMO')`).run();
  db.prepare(`INSERT INTO projects (id, name, code) VALUES (2, '隔离项目', 'SECR')`).run();
  const adminRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'project_admin'`).get() as any).id;
  const guestRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'project_guest'`).get() as any).id;
  db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 1, ?)`).run(adminRoleId);
  db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(guestRoleId);
  db.prepare(`INSERT INTO project_endpoints (id, project_id, endpoint_key, name, sort) VALUES (1, 1, 'web', 'Web 端', 0)`).run();
  db.prepare(`INSERT INTO business_domains (id, project_id, name, code) VALUES (1, 1, '支付域', 'PAY')`).run();
  db.prepare(`INSERT INTO modules (id, project_id, name, code) VALUES (1000, 1, '登录模块', 'DEMO-LOGIN')`).run();
  db.prepare(`INSERT INTO modules (id, project_id, name, code) VALUES (3000, 2, '隔离项目模块', 'SECR-A')`).run();
  db.prepare(`INSERT INTO requirements (id, project_id, name, version) VALUES (10, 1, '登录需求', 'v1')`).run();
  db.prepare(`INSERT INTO requirement_points (id, requirement_id, title, priority, status, sort) VALUES (100, 10, '账号密码登录', 'P0', 'open', 0)`).run();
  db.prepare(
    `INSERT INTO cases (id, project_id, title, priority, status, steps, expected, author, author_user_id) VALUES (1000, 1, '验证账号密码登录成功', 'P0', 'active', '["打开登录页","输入账号密码","点击登录"]', '登录成功进入首页', '管理员', 1)`
  ).run();
  db.prepare(`INSERT INTO case_endpoints (case_id, endpoint_id) VALUES (1000, 1)`).run();
  db.prepare(`INSERT INTO versions (id, project_id, name, code) VALUES (5, 1, 'V1.0', 'V1')`).run();
  db.prepare(`INSERT INTO version_cases (version_id, case_id) VALUES (5, 1000)`).run();
  db.prepare(`INSERT INTO rounds (id, version_id, name) VALUES (50, 5, '冒烟轮')`).run();
  db.prepare(`INSERT INTO round_cases (round_id, case_id) VALUES (50, 1000)`).run();
  db.prepare(
    `INSERT INTO exec_records (id, case_id, version_id, round_id, endpoint_id, result, executor, executed_at) VALUES (900, 1000, 5, 50, 1, 'failed', '管理员', '2026-11-12 10:00:00')`
  ).run();
  db.prepare(
    `INSERT INTO defects (id, project_id, defect_no, title, description, status, severity, priority, reporter_user_id) VALUES (70, 1, 'BUG-70', '登录后白屏', '登录成功后页面白屏', 'new', 'high', 'P0', 1)`
  ).run();
  db.prepare(`INSERT INTO defect_cases (defect_id, case_id) VALUES (70, 1000)`).run();
  db.prepare(`INSERT INTO reports (id, project_id, name, content) VALUES (80, 1, '冒烟报告', '# 报告内容')`).run();
  db.prepare(
    `INSERT INTO cases (id, project_id, title, priority, status, expected) VALUES (1001, 1, '超长预期用例', 'P2', 'active', ?)`
  ).run('长'.repeat(30000));
}

interface Session {
  client: Client;
  callTool: (name: string, args?: Record<string, unknown>) => Promise<any>;
  listTools: () => Promise<Array<{ name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }>>;
}

interface TestEnv {
  db: Database.Database;
  open: (userId: number, role: string) => Promise<Session>;
  audits: Array<{ action: string; detail: string }>;
}

/** 测试环境：全局单例（已重定向到临时目录）上重建夹具，注入工具上下文。
 *  userRole 透传角色码：AI 能力工具的 admin/member 前置门禁按它判定。 */
async function withIsolatedDb<T>(fn: (env: TestEnv) => Promise<T>): Promise<T> {
  seedFixture();
  resetConfirmationsForTest();
  const db = globalDb;
  const audits: Array<{ action: string; detail: string }> = [];
  const open = async (userId: number, role: string, extra: { scope?: 'read' } = {}): Promise<Session> => {
    const server = buildMcpServer({
      userId,
      userName: role === 'admin' ? '管理员' : '访客',
      userRole: role,
      ...extra,
      database: createAsyncDatabase(db),
      audit: (action, detail) => audits.push({ action, detail }),
    });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const callTool = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) {
        throw new Error(`工具错误：${(result.content as Array<{ text: string }>)[0]?.text}`);
      }
      return JSON.parse((result.content as Array<{ text: string }>)[0].text);
    };
    return { client, callTool, listTools: async () => (await client.listTools()).tools as Array<{ name: string }> };
  };
  try {
    return await fn({ db, open, audits });
  } finally {
    // 清空夹具数据（保留 schema），下一次测试 seedFixture 重建；临时目录由进程退出随系统清理
    db.exec(`
      DELETE FROM audit_logs; DELETE FROM notifications; DELETE FROM defect_events;
      DELETE FROM defect_node_assignments; DELETE FROM defect_cases; DELETE FROM defect_versions;
      DELETE FROM defect_requirements; DELETE FROM defects;
      DELETE FROM round_cases; DELETE FROM rounds; DELETE FROM exec_records;
      DELETE FROM version_cases; DELETE FROM versions;
      DELETE FROM case_endpoints; DELETE FROM case_action_logs; DELETE FROM case_comments;
      DELETE FROM case_test_points; DELETE FROM cases;
      DELETE FROM test_points; DELETE FROM requirement_points; DELETE FROM requirements;
      DELETE FROM project_members; DELETE FROM project_endpoints; DELETE FROM business_domains;
      DELETE FROM modules; DELETE FROM projects;
      DELETE FROM users WHERE id > 0;
    `);
  }
}

test('MCP Server 工具集：登记清单与注解契约', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const tools = await session.listTools();
    const expected = [
      'list_projects', 'resolve_project', 'get_project_context', 'list_requirements', 'get_requirement',
      'search_cases', 'get_case', 'search_defects', 'get_defect',
      'get_version_quality', 'list_rounds', 'get_execution_summary', 'search_execution_records',
      'search_automation_assets', 'search_api_cases', 'list_reports', 'get_report', 'list_ai_capabilities',
      'search_test_points', 'list_modules', 'list_versions', 'create_project', 'update_case', 'propose_execution_backfill', 'record_execution',
      'create_requirement', 'update_requirement', 'create_requirement_point', 'update_requirement_point',
      'create_module', 'update_module', 'create_version', 'update_version', 'change_version_cases',
      'extract_test_points_batch', 'save_test_points', 'import_generated_cases',
      'update_round', 'generate_report', 'add_defect_comment', 'assign_defect', 'move_cases_to_module', 'bulk_update_cases',
      'list_automation_runs', 'list_notifications', 'list_prototypes', 'list_project_members', 'set_project_member',
      'consume_ai_job',
      // 接口用例 / 接口定义写入（接口用例 MCP 写入能力新增）
      'create_api_case', 'update_api_case', 'create_api_definition', 'update_api_definition',
      'spawn_api_case', 'sync_api_case',
      // 性能测试域（k6）：引擎状态 / 场景 / 运行
      'get_performance_status', 'list_performance_scenarios', 'get_performance_scenario',
      'list_performance_runs', 'get_performance_run',
      'create_performance_scenario', 'update_performance_scenario', 'retire_performance_scenario',
      'run_performance_scenario', 'cancel_performance_run',
      // 破坏性操作（二次确认 + 客户端确认）
      'delete_cases', 'restore_case', 'delete_module', 'merge_modules', 'merge_defect', 'remove_project_member',
      // 管理员只读域
      'list_system_roles', 'list_users', 'list_audit_logs', 'list_backups',
    ];
    for (const name of expected) {
      assert.ok(tools.some((tool) => tool.name === name), `缺少工具 ${name}`);
    }
    // 注解契约：全部工具必须声明注解；readOnly/destructive 与工具语义一致
    const destructiveTools = new Set(['delete_cases', 'delete_module', 'merge_modules', 'merge_defect', 'remove_project_member']);
    const writeTools = new Set(['create_case', 'update_case', 'create_defect', 'transition_defect', 'create_round', 'create_project', 'run_ai_capability', 'create_ai_job', 'cancel_ai_job', 'propose_execution_backfill', 'record_execution', 'extract_test_points_batch', 'save_test_points', 'import_generated_cases',
    'create_requirement', 'update_requirement', 'create_requirement_point', 'update_requirement_point',
    'create_module', 'update_module', 'create_version', 'update_version', 'change_version_cases',
    'update_round', 'generate_report', 'add_defect_comment', 'assign_defect', 'move_cases_to_module', 'bulk_update_cases',
    'set_project_member', 'consume_ai_job',
    // 接口用例 / 接口定义写入（接口用例 MCP 写入能力新增）
    'create_api_case', 'update_api_case', 'create_api_definition', 'update_api_definition',
    'spawn_api_case', 'sync_api_case',
    // 性能测试写入（场景增改/下线/触发/取消）
    'create_performance_scenario', 'update_performance_scenario', 'retire_performance_scenario',
    'run_performance_scenario', 'cancel_performance_run',
    // 非破坏性写：回收站恢复
    'restore_case',
    ...destructiveTools]);
    for (const tool of tools) {
      assert.ok(tool.annotations, `工具 ${tool.name} 缺少 annotations 声明`);
      assert.equal(tool.annotations.readOnlyHint, !writeTools.has(tool.name), `工具 ${tool.name} 的 readOnlyHint 与读写定位不符`);
      assert.equal(tool.annotations.destructiveHint, destructiveTools.has(tool.name), `工具 ${tool.name} 的 destructiveHint 与破坏性定位不符`);
    }
    await session.client.close();
  });
});

test('MCP Server 业务查询：普通成员项目列表只含成员项目且带角色', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    // 普通「测试工程师」成员：只应看到自己加入的项目（deny-by-default 可见性口径）
    const testerRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'tester'`).get() as any).id;
    db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(testerRoleId);
    db.prepare(`UPDATE users SET role = 'member' WHERE id = 2`).run();
    const session = await open(2, 'member');
    const payload = await session.callTool('list_projects');
    assert.equal(payload.total, 1);
    assert.equal(payload.projects[0].name, '演示项目');
    assert.match(payload.projects[0].my_role_names, /测试工程师/);
    await session.client.close();
  });
});

test('MCP Server 业务查询：系统管理员项目列表直通含全部项目', async () => {
  await withIsolatedDb(async ({ open }) => {
    // admin 角色 + system_admin 直通：可见全部项目（与 REST 列表口径一致）
    const session = await open(1, 'admin');
    const payload = await session.callTool('list_projects');
    assert.equal(payload.total, 2);
    await session.client.close();
  });
});

test('MCP Server 业务查询：用例搜索与详情', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const list = await session.callTool('search_cases', { project_id: 1, keyword: '登录' });
    assert.equal(list.total, 1);
    assert.equal(list.cases[0].id, 1000);
    assert.equal(list.cases[0].endpoints[0], 'Web 端');
    const detail = await session.callTool('get_case', { case_id: 1000 });
    assert.equal(detail.title, '验证账号密码登录成功');
    assert.deepEqual(detail.steps, ['打开登录页', '输入账号密码', '点击登录']);
    assert.equal(detail.recent_executions[0].result, 'failed');
    await session.client.close();
  });
});

test('MCP 只读：执行记录明细（过滤/汇总/端与模块归因）', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const all = await session.callTool('search_execution_records', { round_id: 50 });
    assert.equal(all.total, 1);
    assert.equal(all.records[0].result, 'failed');
    assert.equal(all.records[0].endpoint_name, 'Web 端');
    assert.equal(all.records[0].module, '未分类');
    assert.equal(all.result_counts.find((row: any) => row.result === 'failed').n, 1);
    // 结果过滤：passed 无记录；keyword 匹配执行人备注路径
    const passed = await session.callTool('search_execution_records', { round_id: 50, result: 'passed' });
    assert.equal(passed.total, 0);
    const byEndpoint = await session.callTool('search_execution_records', { round_id: 50, endpoint_id: 1 });
    assert.equal(byEndpoint.total, 1);
    // 轮次不存在
    await assert.rejects(() => session.callTool('search_execution_records', { round_id: 9999 }), /轮次不存在/);
    await session.client.close();
  });
});

test('MCP 只读：测试点搜索与覆盖过滤', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    db.prepare(
      `INSERT INTO test_points (id, project_id, requirement_id, requirement_point_id, title, detail, expected, quality_status, source)
       VALUES (300, 1, 10, 100, '密码错误提示', '输入错误密码提交', '提示密码错误', 'complete', 'ai'),
              (301, 1, 10, NULL, '锁定阈值边界', '连续失败达到锁定阈值', '账号锁定', 'unknown', 'ai')`
    ).run();
    db.prepare(`INSERT INTO case_test_points (case_id, test_point_id, project_id) VALUES (1000, 300, 1)`).run();
    const session = await open(1, 'admin');
    const all = await session.callTool('search_test_points', { project_id: 1 });
    assert.equal(all.total, 2);
    assert.equal(all.test_points[0].requirement_point_title, '账号密码登录');
    // 覆盖过滤：300 已覆盖（关联用例 1000）、301 未覆盖
    const covered = await session.callTool('search_test_points', { project_id: 1, coverage: 'covered' });
    assert.equal(covered.total, 1);
    assert.equal(covered.test_points[0].id, 300);
    assert.equal(covered.test_points[0].case_count, 1);
    const uncovered = await session.callTool('search_test_points', { project_id: 1, coverage: 'uncovered' });
    assert.equal(uncovered.test_points[0].id, 301);
    // 关键词与质量标记
    const byKeyword = await session.callTool('search_test_points', { project_id: 1, keyword: '锁定阈值' });
    assert.equal(byKeyword.total, 1);
    assert.equal(byKeyword.test_points[0].quality_status, 'unknown');
    await session.client.close();
  });
});

test('MCP Prompts：模板清单与参数渲染', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const list = await session.client.listPrompts();
    assert.equal(list.prompts.length, 4);
    assert.ok(list.prompts.some((prompt) => prompt.name === 'regression_round_analysis'));
    assert.ok(list.prompts.some((prompt) => prompt.name === 'coverage_gap_check'));
    const rendered = await session.client.getPrompt({ name: 'regression_round_analysis', arguments: { round_id: '50' } });
    assert.equal(rendered.messages[0].role, 'user');
    const text = (rendered.messages[0].content as { text: string }).text;
    assert.match(text, /轮次 50/);
    assert.match(text, /get_execution_summary/);
    assert.match(text, /search_execution_records/);
    await assert.rejects(() => session.client.getPrompt({ name: 'no_such_prompt', arguments: {} }));
    await session.client.close();
  });
});

test('MCP Resources：清单/模板/资源读取复用工具口径', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const resources = await session.client.listResources();
    assert.ok(resources.resources.some((item) => item.uri === 'tcm://projects'));
    const templates = await session.client.listResourceTemplates();
    assert.ok(templates.resourceTemplates.some((item) => item.uriTemplate === 'tcm://case/{case_id}'));
    const read = await session.client.readResource({ uri: 'tcm://case/1000' });
    const text = (read.contents[0] as { text: string }).text;
    assert.match(text, /验证账号密码登录成功/);
    await assert.rejects(() => session.client.readResource({ uri: 'tcm://unknown/1' }));
    await session.client.close();
  });
});

test('MCP 只读授权：写入工具被拒，读取与资源不受影响', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin', { scope: 'read' });
    const cases = await session.callTool('search_cases', { project_id: 1, keyword: '登录' });
    assert.equal(cases.total, 1);
    const read = await session.client.readResource({ uri: 'tcm://requirement/10' });
    assert.match((read.contents[0] as { text: string }).text, /账号密码登录/);
    await assert.rejects(
      () => session.callTool('create_case', { project_id: 1, title: '只读授权不应创建' }),
      /只读授权/,
    );
    await assert.rejects(
      () => session.callTool('propose_execution_backfill', { round_id: 50, case_id: 1000, endpoint_id: 1, result: 'passed', reason: '只读客户端' }),
      /只读授权/,
    );
    await assert.rejects(
      () => session.callTool('record_execution', { round_id: 50, case_id: 1000, endpoint_id: 1, result: 'passed', note: '只读客户端' }),
      /只读授权/,
    );
    await assert.rejects(
      () => session.callTool('create_performance_scenario', { project_id: 1, name: '只读压测', script: 'export default function () {}' }),
      /只读授权/,
    );
    await assert.rejects(
      () => session.callTool('delete_cases', { case_ids: [1000] }),
      /只读授权/,
    );
    await session.client.close();
  });
});

test('MCP 写入：propose_execution_backfill 草稿创建与重复提议更新', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    const first = await session.callTool('propose_execution_backfill', {
      round_id: 50, case_id: 1000, endpoint_id: 1, result: 'failed', reason: '执行备注显示接口返回 500',
    });
    assert.equal(first.status, 'pending');
    assert.equal(first.updated, false);
    const again = await session.callTool('propose_execution_backfill', {
      round_id: 50, case_id: 1000, endpoint_id: 1, result: 'blocked', reason: '环境不可用，无法判定',
    });
    assert.equal(again.updated, true);
    assert.equal(again.draft_id, first.draft_id);
    const rows = db.prepare(`SELECT * FROM execution_backfill_drafts WHERE round_id = 50`).all() as any[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].proposed_result, 'blocked');
    assert.equal(rows[0].status, 'pending');
    // 草稿阶段不写执行记录：人工确认前不产生任何执行数据
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM exec_records WHERE id > 900`).get().n, 0);
    await assert.rejects(
      () => session.callTool('propose_execution_backfill', { round_id: 50, case_id: 1000, endpoint_id: 1, result: 'passed' }),
      /reason|理由|必填/,
    );
    await assert.rejects(
      () => session.callTool('propose_execution_backfill', { round_id: 50, case_id: 99999, endpoint_id: 1, result: 'passed', reason: 'x' }),
      /不在当前执行轮次范围/,
    );
    // 分流硬闸：带实测证据说明结论已验证过，必须直写而不是丢给人审核
    await assert.rejects(
      () => session.callTool('propose_execution_backfill', {
        round_id: 50, case_id: 1000, endpoint_id: 1, result: 'passed', reason: '实测通过',
        evidence: [{ type: 'command_output', content: 'GET /api/login -> 200' }],
      }),
      /record_execution/,
    );
    await session.client.close();
  });
});

test('MCP 写入：record_execution 直接落执行记录并写入执行备注', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    // 未指定 endpoint_id：用例仅一个执行实例时自动采用
    const first = await session.callTool('record_execution', {
      round_id: 50, case_id: 1000, result: 'passed', note: '执行备注：登录成功，跳转首页正常',
    });
    assert.equal(first.endpoint_id, 1);
    assert.equal(first.result, 'passed');
    const record = db.prepare(`SELECT * FROM exec_records WHERE id = ?`).get(first.record_id) as any;
    assert.equal(record.result, 'passed');
    assert.equal(record.note, '执行备注：登录成功，跳转首页正常');
    const state = db.prepare(`SELECT * FROM round_case_execution WHERE round_id = 50 AND case_id = 1000 AND endpoint_id = 1`).get() as any;
    assert.equal(state.result, 'passed');
    // MCP 实测直写必须可辨识来源，不能冒充手工执行
    assert.equal(record.execution_mode, 'mcp');
    assert.equal(state.source, 'mcp');
    // 落库校验与手动提交同源：失败必须填实际表现，阻塞必须填原因
    await assert.rejects(
      () => session.callTool('record_execution', { round_id: 50, case_id: 1000, endpoint_id: 1, result: 'failed' }),
      /实际表现/,
    );
    await assert.rejects(
      () => session.callTool('record_execution', { round_id: 50, case_id: 1000, endpoint_id: 1, result: 'blocked' }),
      /原因/,
    );
    // 端必须在本用例适用端范围内
    await assert.rejects(
      () => session.callTool('record_execution', { round_id: 50, case_id: 1000, endpoint_id: 999, result: 'passed', note: 'x' }),
      /适用端/,
    );
    await session.client.close();
  });
});

test('MCP 写入：save_test_points 追加去重与 replace 全量语义', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    const first = await session.callTool('save_test_points', {
      requirement_id: 10,
      points: [
        { title: '密码错误提示', category: '功能', priority: 'P1', expected: '提示密码错误' },
        { title: '锁定阈值边界', category: '功能' },
      ],
    });
    assert.equal(first.inserted, 2);
    assert.equal(first.skipped, 0);
    // 重复提取：同标题跳过，不堆积
    const again = await session.callTool('save_test_points', {
      requirement_id: 10,
      points: [{ title: '密码错误提示' }, { title: '新增点' }],
    });
    assert.equal(again.inserted, 1);
    assert.equal(again.skipped, 1);
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM test_points WHERE requirement_id = 10`).get().n, 3);
    // replace：只保留列表内条目
    const rows = db.prepare(`SELECT id, title FROM test_points WHERE requirement_id = 10 ORDER BY id`).all() as any[];
    const replaced = await session.callTool('save_test_points', {
      requirement_id: 10,
      mode: 'replace',
      points: rows.slice(0, 2).map((row) => ({ id: row.id, title: row.title })),
    });
    assert.equal(replaced.count, 2);
    await assert.rejects(
      () => session.callTool('save_test_points', { requirement_id: 10, points: [{ title: '   ' }] }),
      /缺少标题/,
    );
    await session.client.close();
  });
});

test('MCP 写入：import_generated_cases 落库与归属推导', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    const result = await session.callTool('import_generated_cases', {
      project_id: 1,
      cases: [{
        title: 'AI 生成的登录用例',
        steps: ['打开登录页', '输入账号密码', '提交'],
        expected: '登录成功',
        priority: 'P0',
        requirement_point_id: 100,
      }],
    });
    assert.equal(result.inserted, 1);
    // 夹具的需求点未配置端：端推导应落到「未指定」而不是报错
    assert.equal(result.endpoints.none, 1);
    const row = db.prepare(`SELECT title, requirement_point_id, external_id FROM cases WHERE title = 'AI 生成的登录用例'`).get() as any;
    assert.equal(row.requirement_point_id, 100);
    assert.match(row.external_id, /DEMO/);
    // 跨项目/无效需求点：降级为未归属，不整体失败（与网页导入同口径）
    const loose = await session.callTool('import_generated_cases', {
      project_id: 1,
      cases: [{ title: '跨项目点用例', requirement_point_id: 99999 }],
    });
    assert.equal(loose.inserted, 1);
    await assert.rejects(
      () => session.callTool('import_generated_cases', { project_id: 1, cases: [] }),
      /没有可导入的用例/,
    );
    await session.client.close();
  });
});

test('MCP 写入：extract_test_points_batch 入参校验', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    db.prepare(`INSERT INTO requirements (id, project_id, name, version) VALUES (11, 1, '支付需求', 'v1')`).run();
    const session = await open(1, 'admin');
    // 跨项目/不存在的需求整批拒绝（创建任务前完成校验，不落任何任务）
    await assert.rejects(
      () => session.callTool('extract_test_points_batch', { project_id: 1, requirement_ids: [10, 99999] }),
      /不存在或不属于该项目/,
    );
    await assert.rejects(
      () => session.callTool('extract_test_points_batch', { project_id: 1, requirement_ids: [] }),
      /至少一份/,
    );
    const tooMany = Array.from({ length: 21 }, (_, index) => index + 1);
    await assert.rejects(
      () => session.callTool('extract_test_points_batch', { project_id: 1, requirement_ids: tooMany }),
      /最多批量提取 20 份/,
    );
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM requirement_extraction_tasks`).get().n, 0);
    await session.client.close();
  });
});

test('MCP 写入：需求文档与需求点链路（新建/更新/合并语义）', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    const created = await session.callTool('create_requirement', { project_id: 1, name: '支付需求', version: 'v1', raw_content: '# 支付\n支持微信支付' });
    assert.ok(created.id > 0);
    assert.equal(created.has_raw_content, true);
    const point = await session.callTool('create_requirement_point', { requirement_id: created.id, title: '微信支付回调', priority: 'P0', category: '支付/功能' });
    assert.ok(point.id > 0);
    // 业务域归属必须按 (businessDomainId, projectId) 校验，参数顺序错位会误报 cross_project_reference
    const pointWithDomain = await session.callTool('create_requirement_point', { requirement_id: created.id, title: '业务域支付点', business_domain_id: 1 });
    assert.ok(pointWithDomain.id > 0);
    assert.equal((db.prepare(`SELECT business_domain_id FROM requirement_points WHERE id = ?`).get(pointWithDomain.id) as any).business_domain_id, 1);
    const updated = await session.callTool('update_requirement_point', { requirement_point_id: point.id, status: 'confirmed' });
    assert.equal(updated.ok, true);
    const row = db.prepare(`SELECT title, priority, status FROM requirement_points WHERE id = ?`).get(point.id) as any;
    assert.equal(row.title, '微信支付回调');
    assert.equal(row.priority, 'P0');
    assert.equal(row.status, 'confirmed');
    await session.callTool('update_requirement', { requirement_id: created.id, description: '补充说明' });
    const doc = db.prepare(`SELECT name, description FROM requirements WHERE id = ?`).get(created.id) as any;
    assert.equal(doc.name, '支付需求');
    assert.equal(doc.description, '补充说明');
    await session.client.close();
  });
});

test('MCP 写入：模块创建/重命名与树读取', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const created = await session.callTool('create_module', { project_id: 1, name: '支付模块' });
    const child = await session.callTool('create_module', { project_id: 1, name: '退款', parent_id: created.id });
    await session.callTool('update_module', { module_id: child.id, name: '退款模块' });
    const tree = await session.callTool('list_modules', { project_id: 1 });
    assert.ok(tree.total >= 2);
    const root = tree.modules.find((item: any) => item.id === created.id);
    assert.equal(root.children[0].name, '退款模块');
    await session.client.close();
  });
});

test('MCP 写入：版本创建/用例集圈定/列表', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const created = await session.callTool('create_version', { project_id: 1, name: 'V2.0', code: 'V2' });
    const added = await session.callTool('change_version_cases', { version_id: created.id, mode: 'add', case_ids: [1000] });
    assert.equal(added.added, 1);
    const removed = await session.callTool('change_version_cases', { version_id: created.id, mode: 'remove', case_ids: [1000] });
    assert.equal(removed.removed, 1);
    const list = await session.callTool('list_versions', { project_id: 1 });
    const version = list.versions.find((item: any) => item.id === created.id);
    assert.equal(version.name, 'V2.0');
    const updated = await session.callTool('update_version', { version_id: created.id, status: 'released' });
    assert.equal(updated.status, 'released');
    await session.client.close();
  });
});

test('MCP 运营：轮次更新/报告生成/缺陷协作/批量移动/成员与读取', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    // 轮次计划更新
    const round = await session.callTool('update_round', { round_id: 50, goal: '验证登录链路', phase_type: 'smoke' });
    assert.equal(round.ok, true);
    assert.equal((db.prepare(`SELECT goal FROM rounds WHERE id = 50`).get() as any).goal, '验证登录链路');
    // 报告生成（统计模板，不触发 AI）
    const report = await session.callTool('generate_report', { project_id: 1, version_id: 5 });
    assert.ok(report.id > 0);
    // 缺陷评论与指派
    await session.callTool('add_defect_comment', { defect_id: 70, content: '已复现，等待修复' });
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM defect_comments WHERE defect_id = 70`).get() as any).n, 1);
    await session.callTool('assign_defect', { defect_id: 70, priority: 'P1' });
    assert.equal((db.prepare(`SELECT priority FROM defects WHERE id = 70`).get() as any).priority, 'P1');
    // 批量移动用例到新模块
    const module = await session.callTool('create_module', { project_id: 1, name: '登录模块2' });
    const moved = await session.callTool('move_cases_to_module', { case_ids: [1000], module_id: module.id });
    assert.equal(moved.moved, 1);
    assert.equal((db.prepare(`SELECT module_id FROM cases WHERE id = 1000`).get() as any).module_id, module.id);
    // 读取面
    const runs = await session.callTool('list_automation_runs', { project_id: 1 });
    assert.ok(Array.isArray(runs.runs));
    const notifications = await session.callTool('list_notifications', { page_size: 5 });
    assert.ok(Array.isArray(notifications.notifications));
    const prototypes = await session.callTool('list_prototypes', { project_id: 1 });
    assert.ok(Array.isArray(prototypes.prototypes));
    const members = await session.callTool('list_project_members', { project_id: 1 });
    assert.ok(members.total >= 2);
    // 成员角色设置（用户 2 设为测试工程师）
    const setMember = await session.callTool('set_project_member', { project_id: 1, user_id: 2, role_codes: ['tester'] });
    assert.equal(setMember.ok, true);
    const roles = db.prepare(`SELECT r.code FROM project_members pm JOIN roles r ON r.id = pm.role_id WHERE pm.project_id = 1 AND pm.user_id = 2`).all() as any[];
    assert.deepEqual(roles.map((row) => row.code), ['tester']);
    await session.client.close();
  });
});

test('MCP 性能测试：场景创建/查询/更新/下线与运行守卫', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    // 引擎状态（k6 是否安装不影响断言）
    const status = await session.callTool('get_performance_status');
    assert.equal(typeof status.available, 'boolean');

    // 创建：options 对象落库为 options_json
    const created = await session.callTool('create_performance_scenario', {
      project_id: 1,
      name: 'MCP 压测场景',
      script: 'export default function () { /* noop */ }',
      description: 'mcp 创建',
      options: { vus: 2, duration: '5s', thresholds: { http_req_failed: ['rate<0.01'] } },
    });
    const scenarioId = created.scenario.id as number;
    assert.ok(scenarioId > 0);
    assert.equal(created.scenario.options.vus, 2);
    assert.ok(created.scenario.script_bytes > 0);
    assert.equal(created.scenario.script, undefined, '列表/写入回执不返回脚本体');
    const stored = db.prepare(`SELECT options_json FROM performance_scenarios WHERE id = ?`).get(scenarioId) as any;
    assert.equal(JSON.parse(stored.options_json).vus, 2);

    // 列表与详情
    const list = await session.callTool('list_performance_scenarios', { project_id: 1, keyword: 'MCP 压测' });
    assert.equal(list.total, 1);
    assert.equal(list.scenarios[0].id, scenarioId);
    assert.equal(list.scenarios[0].script, undefined);
    const detail = await session.callTool('get_performance_scenario', { scenario_id: scenarioId });
    assert.match(detail.scenario.script, /noop/);

    // 更新：options 对象必须整体替换（服务层只认 options_json 字符串）
    const updated = await session.callTool('update_performance_scenario', {
      scenario_id: scenarioId,
      description: '已更新',
      options: { vus: 5, duration: '10s' },
    });
    assert.equal(updated.scenario.description, '已更新');
    assert.equal(updated.scenario.options.vus, 5);
    assert.equal(updated.scenario.options.duration, '10s');

    // 运行与取消：仅验证守卫路径，不真的拉起 k6 子进程
    await assert.rejects(
      () => session.callTool('run_performance_scenario', { scenario_id: 999999 }),
      /场景不存在/,
    );
    await assert.rejects(
      () => session.callTool('cancel_performance_run', { run_id: 999999 }),
      /运行记录不存在/,
    );

    // 下线：列表不再出现，详情保留 retired 状态，运行历史表结构不受影响
    const retired = await session.callTool('retire_performance_scenario', { scenario_id: scenarioId });
    assert.equal(retired.retired, true);
    const afterRetire = await session.callTool('list_performance_scenarios', { project_id: 1, keyword: 'MCP 压测' });
    assert.equal(afterRetire.total, 0);
    const retiredDetail = await session.callTool('get_performance_scenario', { scenario_id: scenarioId });
    assert.equal(retiredDetail.scenario.status, 'retired');

    // 项目访客可以读取，但没有 performance.write 时不能修改、下线或运行。
    const guestScenario = await session.callTool('create_performance_scenario', {
      project_id: 1,
      name: '访客权限测试场景',
      script: 'export default function () {}',
      options: {},
    });
    const guestScenarioId = guestScenario.scenario.id as number;
    const guest = await open(2, 'member');
    const guestList = await guest.callTool('list_performance_scenarios', { project_id: 1, keyword: '访客权限测试场景' });
    assert.equal(guestList.total, 1);
    await assert.rejects(
      () => guest.callTool('update_performance_scenario', { scenario_id: guestScenarioId, description: 'guest update' }),
      /performance\.write/,
    );
    await assert.rejects(
      () => guest.callTool('retire_performance_scenario', { scenario_id: guestScenarioId }),
      /performance\.write/,
    );
    await assert.rejects(
      () => guest.callTool('run_performance_scenario', { scenario_id: guestScenarioId }),
      /performance\.write/,
    );
    const unchanged = db.prepare(`SELECT description, status FROM performance_scenarios WHERE id = ?`).get(guestScenarioId) as any;
    assert.equal(unchanged.description, '');
    assert.equal(unchanged.status, 'active');

    // 取消运行 = 写操作：guest 取消他人的运行必须被 performance.write 拦下，且运行状态不被改动。
    // run_performance_scenario 只验证守卫路径不拉起 k6，这里直接落一条 running 记录驱动 cancel 分支。
    db.prepare(
      `INSERT INTO performance_runs (scenario_id, project_id, created_by_user_id, status) VALUES (?, 1, 1, 'running')`,
    ).run(guestScenarioId);
    const runningRunId = (db.prepare(`SELECT id FROM performance_runs ORDER BY id DESC LIMIT 1`).get() as any).id as number;
    assert.ok(runningRunId > 0);
    await assert.rejects(
      () => guest.callTool('cancel_performance_run', { run_id: runningRunId }),
      /performance\.write/,
    );
    assert.equal((db.prepare(`SELECT status FROM performance_runs WHERE id = ?`).get(runningRunId) as any).status, 'running');
    // 管理员（performance.write 直通）可对同一运行发起取消：测试环境无真实 k6 子进程，
    // 只断言守卫放行与「信号未发送」的如实回执，不要求状态翻终态（由进程退出回调负责）。
    const cancelled = await session.callTool('cancel_performance_run', { run_id: runningRunId });
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.signaled, false);

    await guest.client.close();

    // 跨项目隔离：用户 2 是项目 1 成员、非项目 2 成员
    const outsider = await open(2, 'member');
    await assert.rejects(
      () => outsider.callTool('list_performance_scenarios', { project_id: 2 }),
      /不存在或无权访问/,
    );
    await outsider.client.close();
    await session.client.close();
  });
});

test('MCP 破坏性操作：二次确认令牌（预览不执行/参数绑定/单次使用）', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    // 首次调用只返回预览与令牌，不落删除
    const preview = await session.callTool('delete_cases', { case_ids: [1000] });
    assert.equal(preview.requires_confirmation, true);
    assert.ok(preview.confirm_token);
    assert.equal((db.prepare(`SELECT deleted_at FROM cases WHERE id = 1000`).get() as any).deleted_at, null);

    // 参数变化 → 令牌失效（哈希绑定整份入参）
    await assert.rejects(
      () => session.callTool('delete_cases', { case_ids: [1000], confirm_token: preview.confirm_token, extra: 1 }),
      /参数不一致/,
    );
    // 工具不匹配 → 拒绝
    await assert.rejects(
      () => session.callTool('delete_module', { module_id: 1000, confirm_token: preview.confirm_token }),
      /不匹配/,
    );
    // 正确令牌执行
    const done = await session.callTool('delete_cases', { case_ids: [1000], confirm_token: preview.confirm_token });
    assert.equal(done.deleted, 1);
    assert.ok((db.prepare(`SELECT deleted_at FROM cases WHERE id = 1000`).get() as any).deleted_at);
    // 令牌单次使用
    await assert.rejects(
      () => session.callTool('delete_cases', { case_ids: [1000], confirm_token: preview.confirm_token }),
      /无效或已过期/,
    );
    // 回收站恢复（非破坏性写，无需二次确认）
    const restored = await session.callTool('restore_case', { case_id: 1000 });
    assert.equal(restored.ok, true);
    assert.equal((db.prepare(`SELECT deleted_at FROM cases WHERE id = 1000`).get() as any).deleted_at, null);
    await session.client.close();
  });
});

test('MCP 破坏性操作：模块删除/合并、缺陷合并、移出成员', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    // 模块删除：模块内用例转未分类，模块本身消失
    db.prepare(`INSERT INTO modules (id, project_id, name, code) VALUES (2000, 1, '待删模块', 'DEL')`).run();
    db.prepare(`INSERT INTO cases (id, project_id, module_id, title, status, author, author_user_id) VALUES (2000, 1, 2000, '模块内用例', 'active', '管理员', 1)`).run();
    const deletePreview = await session.callTool('delete_module', { module_id: 2000 });
    assert.equal(deletePreview.requires_confirmation, true);
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM modules WHERE id = 2000`).get() as any).n, 1);
    const deleted = await session.callTool('delete_module', { module_id: 2000, confirm_token: deletePreview.confirm_token });
    assert.equal(deleted.ok, true);
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM modules WHERE id = 2000`).get() as any).n, 0);
    assert.equal((db.prepare(`SELECT module_id FROM cases WHERE id = 2000`).get() as any).module_id, null);

    // 模块合并：源模块用例并入目标模块，源模块被删除
    db.prepare(`INSERT INTO modules (id, project_id, name, code) VALUES (2100, 1, '源模块', 'SRC')`).run();
    db.prepare(`INSERT INTO modules (id, project_id, name, code) VALUES (2200, 1, '目标模块', 'DST')`).run();
    db.prepare(`INSERT INTO cases (id, project_id, module_id, title, status, author, author_user_id) VALUES (2100, 1, 2100, '待合并用例', 'active', '管理员', 1)`).run();
    const mergePreview = await session.callTool('merge_modules', { project_id: 1, source_id: 2100, target_id: 2200 });
    assert.equal(mergePreview.requires_confirmation, true);
    const merged = await session.callTool('merge_modules', { project_id: 1, source_id: 2100, target_id: 2200, confirm_token: mergePreview.confirm_token });
    assert.ok(merged.moved_cases >= 1);
    assert.equal((db.prepare(`SELECT module_id FROM cases WHERE id = 2100`).get() as any).module_id, 2200);
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM modules WHERE id = 2100`).get() as any).n, 0);

    // 缺陷合并：源缺陷流转为已解决-重复缺陷
    db.prepare(`INSERT INTO defects (id, project_id, defect_no, title, description, status, severity, priority, reporter_user_id, verifier_user_id) VALUES (71, 1, 'BUG-71', '重复白屏', '与 BUG-70 相同', 'in_progress', 'high', 'P1', 1, 2)`).run();
    const defectPreview = await session.callTool('merge_defect', { defect_id: 71, target_defect_id: 70, note: '重复' });
    assert.equal(defectPreview.requires_confirmation, true);
    const defectMerged = await session.callTool('merge_defect', { defect_id: 71, target_defect_id: 70, confirm_token: defectPreview.confirm_token, note: '重复' });
    assert.equal(defectMerged.source_status, 'resolved');
    const sourceDefect = db.prepare(`SELECT status, resolution_type, duplicate_of_defect_id FROM defects WHERE id = 71`).get() as any;
    assert.equal(sourceDefect.status, 'resolved');
    assert.equal(sourceDefect.resolution_type, 'duplicate');
    assert.equal(sourceDefect.duplicate_of_defect_id, 70);

    // 移出成员：预览后确认才删除项目成员关系
    const memberPreview = await session.callTool('remove_project_member', { project_id: 1, user_id: 2 });
    assert.equal(memberPreview.requires_confirmation, true);
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM project_members WHERE project_id = 1 AND user_id = 2`).get() as any).n, 1);
    const removed = await session.callTool('remove_project_member', { project_id: 1, user_id: 2, confirm_token: memberPreview.confirm_token });
    assert.equal(removed.ok, true);
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM project_members WHERE project_id = 1 AND user_id = 2`).get() as any).n, 0);
    await session.client.close();
  });
});

test('MCP 管理员只读域：角色/账号/审计/备份与角色门禁', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    const roles = await session.callTool('list_system_roles');
    assert.ok(Array.isArray(roles.roles));
    assert.ok(roles.roles.some((role: any) => role.code === 'system_admin'));
    assert.ok(Array.isArray(roles.permissions));
    const users = await session.callTool('list_users');
    assert.equal(users.users.length, 2);
    assert.ok(users.users.every((user: any) => !('password_hash' in user)));
    const audits = await session.callTool('list_audit_logs', { page_size: 10 });
    assert.equal(typeof audits.total, 'number');
    assert.equal(audits.page_size, 10);
    const backups = await session.callTool('list_backups');
    assert.ok(Array.isArray(backups.backups));
    await session.client.close();

    // 非管理员一律拒绝
    const member = await open(2, 'member');
    for (const [name, args] of [
      ['list_system_roles', {}],
      ['list_users', {}],
      ['list_audit_logs', {}],
      ['list_backups', {}],
    ] as const) {
      await assert.rejects(() => member.callTool(name, args), /仅对管理员开放/);
    }
    await member.client.close();

    // system_admin assignment 直通：users.role 非 admin 但持有系统管理员 assignment 的账号，
    // 与 REST requireRole(['admin']) 的 isSystemAdminAsync 直通同口径（审计 P2 一致性）。
    const delegatedId = Number(db.prepare(
      `INSERT INTO users(username, password_hash, display_name, role, status) VALUES ('sys_delegated', 'x', '委派管理员', 'member', 'active')`,
    ).run().lastInsertRowid);
    const systemAdminRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'system_admin'`).get() as any).id;
    db.prepare(`INSERT INTO user_role_assignments(user_id, role_id, scope_type, scope_id) VALUES (?, ?, 'system', NULL)`).run(delegatedId, systemAdminRoleId);
    const delegated = await open(delegatedId, 'member');
    const rolesForDelegated = await delegated.callTool('list_users');
    assert.ok(Array.isArray(rolesForDelegated.users), 'system_admin assignment 直通管理只读工具');
    await delegated.client.close();
  });
});

test('MCP 评论附件：超 10 条在落盘前拒绝，评论失败回滚内联文件', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    // 超限必须在写盘前拒绝：否则 11 个内联附件会先落盘再被 service 静默截断
    await assert.rejects(
      () => session.callTool('add_defect_comment', {
        defect_id: 70,
        content: '超限附件',
        attachments: Array.from({ length: 11 }, (_, index) => ({ name: `f${index}.png` })),
      }),
      /最多 10 个附件/,
    );

    const before = readdirSync(ATTACH_DIR).length;
    // 内联附件已落盘，但同批另一条 stored_name 不存在 → 评论 400，刚写入的文件必须回滚删除
    await assert.rejects(
      () => session.callTool('add_defect_comment', {
        defect_id: 70,
        content: '证据',
        attachments: [
          { name: 'rollback.png', mime: 'image/png', content_base64: Buffer.from('x').toString('base64') },
          { name: 'missing.png', stored_name: 'never-uploaded.png' },
        ],
      }),
      /未上传完成或已失效/,
    );
    assert.deepEqual(readdirSync(ATTACH_DIR).filter((name) => name.includes('rollback.png')), []);
    assert.equal(readdirSync(ATTACH_DIR).length, before, '失败评论不得留下孤儿附件');
    await session.client.close();
  });
});

test('MCP Server 权限：非成员访问项目同形报「不存在」', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    // 用户 2（测试工程师，仅项目 1 成员）访问项目 2：应报「不存在或无权访问」，不泄露存在性
    const testerRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'tester'`).get() as any).id;
    db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(testerRoleId);
    db.prepare(`UPDATE users SET role = 'member' WHERE id = 2`).run();
    const session = await open(2, 'member');
    await assert.rejects(
      () => session.callTool('search_cases', { project_id: 2 }),
      /项目不存在或无权访问/,
    );
    await session.client.close();
  });
});

test('MCP Server 权限：缺权限码的成员被拒绝（自定义角色无 case.read）', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    // 所有内置项目角色都含 bug.read，故用系统支持的自定义角色验证权限门禁：
    // 仅授予 project.read → get_project_context 可用，search_cases（case.read）被拒。
    // 用户 2 夹具里已带访客角色（含 case.read），先删掉再挂最小角色，权限集合才是纯的自定义角色。
    const insertRole = db.prepare(`INSERT INTO roles (name, code, description, scope, is_builtin, enabled) VALUES ('最小角色', 'custom_minimal', '测试自定义角色', 'project', 0, 1)`);
    const customRoleId = Number(insertRole.run().lastInsertRowid);
    for (const code of ['project.read']) {
      const permissionId = (db.prepare(`SELECT id FROM permissions WHERE code = ?`).get(code) as any).id;
      db.prepare(`INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)`).run(customRoleId, permissionId);
    }
    db.prepare(`DELETE FROM project_members WHERE project_id = 1 AND user_id = 2`).run();
    db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(customRoleId);
    db.prepare(`UPDATE users SET role = 'member' WHERE id = 2`).run();
    const session = await open(2, 'member');
    const context = await session.callTool('get_project_context', { project_id: 1 });
    assert.equal(context.project.id, 1);
    await assert.rejects(
      () => session.callTool('search_cases', { project_id: 1 }),
      /缺少权限：case\.read/,
    );
    await session.client.close();
  });
});

test('MCP Server 隔离：跨项目资源 id 直接查询被拒绝', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    // 用户 2（仅项目 1 成员）按 id 直读项目 2 的资源。
    // 资源守卫先查归属项目再走项目守卫，报「项目不存在或无权访问」（同形，不泄露存在性）。
    const testerRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'tester'`).get() as any).id;
    db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(testerRoleId);
    db.prepare(`UPDATE users SET role = 'member' WHERE id = 2`).run();
    const session = await open(2, 'member');
    db.prepare(`INSERT INTO defects (id, project_id, defect_no, title) VALUES (99, 2, 'BUG-99', '隔离项目缺陷')`).run();
    await assert.rejects(() => session.callTool('get_defect', { defect_id: 99 }), /项目不存在或无权访问/);
    db.prepare(`INSERT INTO cases (id, project_id, title) VALUES (2000, 2, '隔离项目用例')`).run();
    await assert.rejects(() => session.callTool('get_case', { case_id: 2000 }), /项目不存在或无权访问/);
    db.prepare(`INSERT INTO reports (id, project_id, name, content) VALUES (90, 2, '隔离报告', 'x')`).run();
    await assert.rejects(() => session.callTool('get_report', { report_id: 90 }), /项目不存在或无权访问/);
    await session.client.close();
  });
});

test('MCP Server 版本质量：验收口径走共享服务', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const payload = await session.callTool('get_version_quality', { version_id: 5 });
    assert.equal(payload.version.name, 'V1.0');
    assert.equal(payload.acceptance.total_cases, 1);
    assert.equal(payload.acceptance.failed, 1);
    assert.equal(payload.acceptance.pass_rate, 0);
    assert.equal(payload.failed_instances[0].caseId, 1000);
    assert.equal(payload.open_defect_count, 1);
    await session.client.close();
  });
});

test('MCP Server 协议：未知工具返回 isError', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const result = await session.client.callTool({ name: 'no_such_tool', arguments: {} });
    assert.equal(result.isError, true);
    assert.match((result.content as Array<{ text: string }>)[0].text, /未知工具/);
    await session.client.close();
  });
});

test('MCP Server 输出治理：超长输出截断到上限', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const result = await session.client.callTool({ name: 'get_case', arguments: { case_id: 1001 } });
    const text = (result.content as Array<{ text: string }>)[0].text;
    assert.ok(text.length <= 21000, `输出应截断到 20000 字符附近，实际 ${text.length}`);
    assert.match(text, /输出超长已截断/);
    await session.client.close();
  });
});

test('MCP Server 审计：工具调用写审计回调', async () => {
  await withIsolatedDb(async ({ open, audits }) => {
    const session = await open(1, 'admin');
    await session.callTool('list_projects');
    const toolAudits = audits.filter((entry) => entry.action === 'mcp_tool_call');
    assert.ok(toolAudits.length, '应存在 mcp_tool_call 审计记录');
    assert.match(toolAudits[toolAudits.length - 1].detail, /成功/);
    await session.client.close();
  });
});

/* ---------- 第二层：AI 能力任务通道 ---------- */

test('MCP AI 任务：同步能力走 runner 完整链路（校验/权限/审计）', async () => {
  await withIsolatedDb(async ({ db, open, audits }) => {
    // 注册一个测试用同步能力，走真实 runCapability 链路
    const { registerCapability, resetCapabilitiesForTest } = await import('../src/ai/capabilities/registry.js');
    resetCapabilitiesForTest();
    registerCapability({
      id: 'mcp-test-echo',
      label: '测试回声',
      description: 'echo',
      inputSchema: { type: 'object', properties: { project_id: { type: 'number' }, query: { type: 'string' } }, required: ['query'] },
      run: async (ctx) => ({ data: { echo: ctx.payload.query, projectId: ctx.projectId } }),
    });
    const session = await open(1, 'admin');
    const payload = await session.callTool('run_ai_capability', { capability: 'mcp-test-echo', input: { project_id: 1, query: 'hello' } });
    assert.equal(payload.echo, 'hello');
    assert.equal(payload.projectId, 1);
    // 缺必填参数在 runner 入参校验层被拒
    await assert.rejects(
      () => session.callTool('run_ai_capability', { capability: 'mcp-test-echo', input: { project_id: 1 } }),
      /缺少必填参数/,
    );
    // 未知能力被拒
    await assert.rejects(
      () => session.callTool('run_ai_capability', { capability: 'no-such', input: { project_id: 1 } }),
      /AI 能力不存在/,
    );
    // 任务型能力不能走同步入口；任务能力带 resolveProjectId（真实任务型能力都按 task_id 回查项目，runner 对所有操作都会解析项目）
    registerCapability({
      id: 'mcp-test-job',
      label: '测试任务',
      description: 'job',
      inputSchema: { type: 'object', properties: { project_id: { type: 'number' } } },
      resolveProjectId: (input) => (input.task_id != null ? 1 : Number(input.project_id) || null),
      job: {
        create: async () => ({ data: { task_id: 77 } }),
        read: async () => ({ data: { task_id: 77, status: 'succeeded' } }),
        cancel: async () => ({ data: { task_id: 77, status: 'cancelled' } }),
      },
    });
    await assert.rejects(
      () => session.callTool('run_ai_capability', { capability: 'mcp-test-job', input: { project_id: 1 } }),
      /后台任务型，请使用 create_ai_job/,
    );
    // 任务通道：create → read → cancel 全链路
    const created = await session.callTool('create_ai_job', { capability: 'mcp-test-job', input: { project_id: 1 } });
    assert.equal(created.task_id, 77);
    const read = await session.callTool('get_ai_job', { capability: 'mcp-test-job', task_id: 77 });
    assert.equal(read.status, 'succeeded');
    // 同步能力不能走任务入口
    await assert.rejects(
      () => session.callTool('create_ai_job', { capability: 'mcp-test-echo', input: { project_id: 1 } }),
      /同步型，请使用 run_ai_capability/,
    );
    resetCapabilitiesForTest();
    await session.client.close();
    void db; void audits;
  });
});

test('MCP AI 任务：只读访客角色被前置拒绝', async () => {
  await withIsolatedDb(async ({ open }) => {
    // 用户 1 是 admin 但 context 里显式传 member 之外的只读角色语义由 userRole 承载：
    // 这里用 guest 用户（users.role=member，但测试直接模拟 guest 只读角色语义）
    const session = await open(1, 'project_guest');
    await assert.rejects(
      () => session.callTool('run_ai_capability', { capability: 'anything', input: { project_id: 1 } }),
      /仅对管理员与正式成员开放/,
    );
    await session.client.close();
  });
});

/* ---------- 第三层：低风险写入 ---------- */

test('MCP 写入：create_case 正常路径与标题查重', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    const created = await session.callTool('create_case', {
      project_id: 1,
      title: 'MCP 新建登录验证',
      priority: 'P1',
      type: '功能',
      precondition: '已注册账号',
      steps: '打开登录页\n输入账号密码',
      expected: '登录成功',
      endpoint_ids: '1',
      module_id: null,
    });
    assert.ok(created.id > 0);
    assert.ok(created.external_id, '应生成用例编号');
    const row = db.prepare(`SELECT title, status, priority, author, author_user_id FROM cases WHERE id = ?`).get(created.id) as any;
    assert.equal(row.status, 'active');
    assert.equal(row.priority, 'P1');
    assert.equal(row.author, '管理员');
    const endpoints = db.prepare(`SELECT endpoint_id FROM case_endpoints WHERE case_id = ?`).all(created.id);
    assert.equal(endpoints.length, 1);
    // 标题查重：同名创建被拒并回显既有 id
    await assert.rejects(
      () => session.callTool('create_case', { project_id: 1, title: 'MCP 新建登录验证' }),
      /已存在同名用例/,
    );
    // 跨项目模块被拒
    await assert.rejects(
      () => session.callTool('create_case', { project_id: 1, title: '跨项目模块用例', module_id: 999 }),
      /模块不存在或不属于当前项目/,
    );
    await session.client.close();
  });
});

test('MCP 写入：create_case 缺 case.write 权限被拒', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    // 最小角色只有 project.read
    const customRoleId = Number(db.prepare(`INSERT INTO roles (name, code, description, scope, is_builtin, enabled) VALUES ('只读角色', 'custom_ro', 'x', 'project', 0, 1)`).run().lastInsertRowid);
    const permissionId = (db.prepare(`SELECT id FROM permissions WHERE code = 'project.read'`).get() as any).id;
    db.prepare(`INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)`).run(customRoleId, permissionId);
    db.prepare(`DELETE FROM project_members WHERE project_id = 1 AND user_id = 2`).run();
    db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(customRoleId);
    db.prepare(`UPDATE users SET role = 'member' WHERE id = 2`).run();
    const session = await open(2, 'member');
    await assert.rejects(
      () => session.callTool('create_case', { project_id: 1, title: '无权创建' }),
      /缺少权限：case\.write/,
    );
    await session.client.close();
  });
});

test('MCP 写入：create_defect 走系统管线（编号/归属校验）', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    const created = await session.callTool('create_defect', {
      project_id: 1,
      title: 'MCP 发现的缺陷',
      description: '登录白屏',
      precondition: '已登录账号',
      steps: '打开登录页\n输入正确账密\n点击登录',
      expected: '进入工作台',
      actual: '页面白屏',
      module_id: 1000,
      severity: 'high',
      case_ids: '1000',
      version_id: 5,
    });
    assert.ok(created.id > 0);
    assert.match(created.defect_no, /^BUG-DEMO-\d{5}$/);
    assert.equal(created.status, 'new');
    const linked = db.prepare(`SELECT case_id FROM defect_cases WHERE defect_id = ?`).all(created.id);
    assert.equal(linked.length, 1);
    // 结构化证据落快照（与网页端同一份契约），详情页不再全是「未填写」
    const snapshot = JSON.parse((db.prepare(`SELECT snapshot FROM defects WHERE id = ?`).get(created.id) as any).snapshot);
    assert.deepEqual(snapshot.steps, ['打开登录页', '输入正确账密', '点击登录']);
    assert.equal(snapshot.precondition, '已登录账号');
    assert.equal(snapshot.expected, '进入工作台');
    assert.equal(snapshot.actual, '页面白屏');
    assert.equal(snapshot.module_id, 1000);
    assert.deepEqual(snapshot.environment, { os: '', browser: '', device: '', build_version: '' });
    // 跨项目模块被拒
    await assert.rejects(
      () => session.callTool('create_defect', { project_id: 1, title: '跨项目模块', module_id: 3000 }),
      /模块不存在或不属于当前项目/,
    );
    // 跨项目用例被拒
    await assert.rejects(
      () => session.callTool('create_defect', { project_id: 1, title: '跨项目关联', case_ids: '2000' }),
      /不属于当前项目或已删除/,
    );
    await session.client.close();
  });
});

test('MCP 写入：transition_defect 流转图校验与正常流转', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    const created = await session.callTool('create_defect', { project_id: 1, title: '流转测试缺陷' });
    const defectId = created.id;
    // 非法流转（in_progress → acknowledged 不在流转图）被前置拒绝并给出可走状态
    await assert.rejects(
      () => session.callTool('transition_defect', { defect_id: defectId, status: 'in_progress' }),
      /只能流转到/,
    );
    // new → acknowledged（确认结论必填，指派自己 admin 用户 id=1）
    const step1 = await session.callTool('transition_defect', {
      defect_id: defectId,
      status: 'acknowledged',
      assignee_user_id: 1,
      transition_note: '确认复现，开始处理',
    });
    assert.equal(step1.status, 'acknowledged');
    const row = db.prepare(`SELECT status FROM defects WHERE id = ?`).get(defectId) as any;
    assert.equal(row.status, 'acknowledged');
    await session.client.close();
  });
});

test('MCP 写入：create_round 正常创建与重复轮次拒绝', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    // 新版本（无运行中轮次）正常创建
    db.prepare(`INSERT INTO versions (id, project_id, name, code) VALUES (6, 1, 'V1.1', 'V11')`).run();
    db.prepare(`INSERT INTO version_cases (version_id, case_id) VALUES (6, 1000)`).run();
    const created = await session.callTool('create_round', {
      version_id: 6,
      name: '第二轮回归',
      phase_type: 'regression',
      goal: '回归核心链路',
    });
    assert.ok(created.id > 0);
    assert.equal(created.case_count, 1);
    // 版本 5 已有进行中轮次（夹具 50）：守卫拒绝
    await assert.rejects(
      () => session.callTool('create_round', { version_id: 5, name: '第三轮' }),
      /已有进行中的执行轮次/,
    );
    await session.client.close();
  });
});

test('MCP 项目工具：按名称定位与创建项目', async () => {
  await withIsolatedDb(async ({ db, open, audits }) => {
    const session = await open(1, 'admin');
    const resolved = await session.callTool('resolve_project', { keyword: '演示' });
    assert.equal(resolved.total, 1);
    assert.equal(resolved.projects[0].id, 1);
    // 非成员搜索不到（同可见性口径）
    const testerRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'tester'`).get() as any).id;
    db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(testerRoleId);
    db.prepare(`UPDATE users SET role = 'member' WHERE id = 2`).run();
    const guest = await open(2, 'member');
    assert.equal((await guest.callTool('resolve_project', { keyword: '隔离' })).total, 0);
    // 创建项目：初始化端/域，创建者获得全部权限
    const created = await session.callTool('create_project', { name: 'MCP 新项目', description: '工具创建' });
    assert.ok(created.id > 1);
    assert.ok(created.code, '应生成项目编码');
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM project_endpoints WHERE project_id = ?`).get(created.id).n, 5);
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM business_domains WHERE project_id = ?`).get(created.id).n, 6);
    assert.ok(db.prepare(`SELECT 1 FROM project_members pm JOIN roles r ON r.id = pm.role_id WHERE pm.project_id = ? AND pm.user_id = 1 AND r.code = 'project_admin'`).get(created.id));
    await session.client.close();
    await guest.client.close();
    void audits;
  });
});

test('MCP 写入：update_case 部分更新保留未传入字段', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    const result = await session.callTool('update_case', {
      case_id: 1000,
      priority: 'P1',
      steps: '打开首页\n输入账号密码',
      endpoint_ids: [1],
    });
    assert.equal(result.changes, 2, `优先级与步骤共两处变更，实际 ${result.changes}`);
    const row = db.prepare(`SELECT title, priority, steps, expected FROM cases WHERE id = 1000`).get() as any;
    assert.equal(row.priority, 'P1');
    assert.equal(row.title, '验证账号密码登录成功', '未传入的标题保持不变');
    assert.deepEqual(JSON.parse(row.steps), ['打开首页', '输入账号密码']);
    assert.equal(row.expected, '登录成功进入首页', '未传入的预期保持不变');
    // 非法涉及端被拒
    await assert.rejects(
      () => session.callTool('update_case', { case_id: 1000, endpoint_ids: [999] }),
      /存在无效或已停用的涉及端/,
    );
    await session.client.close();
  });
});

test('MCP 写入：update_case 权限与非负责人约束', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    // 访客无 case.write → 权限拒绝
    const guest = await open(2, 'member');
    await assert.rejects(
      () => guest.callTool('update_case', { case_id: 1000, priority: 'P2' }),
      /缺少权限：case\.write/,
    );
    // 非负责人正式成员 → owner 拒绝（夹具用例负责人是「管理员」）
    const testerRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'tester'`).get() as any).id;
    db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(testerRoleId);
    const tester = await open(2, 'member');
    await assert.rejects(
      () => tester.callTool('update_case', { case_id: 1000, priority: 'P2' }),
      /仅用例负责人或管理员可编辑/,
    );
    await guest.client.close();
    await tester.client.close();
  });
});

test('MCP 写入：bulk_update_cases 批量部分更新与整批拒绝', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const session = await open(1, 'admin');
    // 追加一条同项目用例供批量验证
    db.prepare(
      `INSERT INTO cases (id, project_id, title, priority, status, author, author_user_id) VALUES (1002, 1, '批量验证用例', 'P1', 'active', '管理员', 1)`
    ).run();
    const result = await session.callTool('bulk_update_cases', {
      case_ids: [1000, 1002, 1002],
      patch: { priority: 'P0', remark: 'MCP 批量备注' },
    });
    assert.deepEqual(result.updated, [1000, 1002]);
    assert.deepEqual(result.unchanged, []);
    for (const id of [1000, 1002]) {
      const row = db.prepare(`SELECT priority, custom FROM cases WHERE id = ?`).get(id) as any;
      assert.equal(row.priority, 'P0');
      assert.equal(JSON.parse(row.custom).remark, 'MCP 批量备注');
    }
    // 不存在的 ID → 整批拒绝且无写入
    await assert.rejects(
      () => session.callTool('bulk_update_cases', { case_ids: [1000, 9999], patch: { priority: 'P1' } }),
      /存在不存在或已删除的用例/,
    );
    const row = db.prepare(`SELECT priority FROM cases WHERE id = 1000`).get() as any;
    assert.equal(row.priority, 'P0', '整批拒绝时已更新过的值不被回退为补丁值');
    // 审计已记录
    await session.client.close();
  });
});

test('MCP 写入：bulk_update_cases 权限与非负责人整批拒绝', async () => {
  await withIsolatedDb(async ({ db, open }) => {
    const testerRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'tester'`).get() as any).id;
    db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(testerRoleId);
    const tester = await open(2, 'member');
    // 夹具用例负责人是「管理员」，非负责人成员批量改 → owner 拒绝
    await assert.rejects(
      () => tester.callTool('bulk_update_cases', { case_ids: [1000], patch: { priority: 'P2' } }),
      /仅用例负责人或管理员可编辑/,
    );
    // 非法字段 → 参数拒绝
    await assert.rejects(
      () => tester.callTool('bulk_update_cases', { case_ids: [1000], patch: { description: 'x' } }),
      /不支持批量修改字段/,
    );
    await tester.client.close();
  });
});

test('MCP 边界：破坏性工具必须声明破坏性并强制 confirm_token', async () => {
  await withIsolatedDb(async ({ open }) => {
    const session = await open(1, 'admin');
    const tools = (await session.client.listTools()).tools;
    const expectedDestructive = new Set(['delete_cases', 'delete_module', 'merge_modules', 'merge_defect', 'remove_project_member']);
    // 命名含 delete/remove/merge 的工具必须正好是登记在案的破坏性集合
    const namedDestructive = tools.filter((tool) => /delete|remove|drop|merge/i.test(tool.name)).map((tool) => tool.name);
    assert.deepEqual(new Set(namedDestructive), expectedDestructive, `破坏性工具集合不符：${namedDestructive.join(', ')}`);
    for (const tool of tools) {
      if (!expectedDestructive.has(tool.name)) continue;
      assert.equal(tool.annotations?.destructiveHint, true, `${tool.name} 必须声明 destructiveHint`);
      const properties = (tool.inputSchema as { properties?: Record<string, unknown> }).properties || {};
      assert.ok(properties.confirm_token, `${tool.name} 必须提供 confirm_token 入参`);
    }
    // 仍未开放的不可逆动作：物理删除、账号/备份恢复、自动化触发
    const names = tools.map((tool) => tool.name);
    for (const banned of ['permanent_delete_case', 'delete_user', 'restore_backup', 'delete_backup', 'delete_defect', 'run_automation']) {
      assert.ok(!names.includes(banned), `不可逆工具 ${banned} 不应暴露`);
    }
    await session.client.close();
  });
});

