import assert from 'node:assert/strict';
import test from 'node:test';
import { relative, resolve } from 'node:path';
import { buildAgentTools } from '../src/ai/agent.js';
import { agentUserContext, getAgentCapabilityTools } from '../src/ai/agentTools.js';
import { safePath } from '../src/ai/localTools.js';
import { WORKSPACE_DIR } from '../src/db.js';
import { mcpRouter } from '../src/modules/mcp/routes.js';
import { settingsRouter } from '../src/modules/settings/routes.js';

test('AI file tools reject paths outside the workspace', () => {
  const inside = safePath('reports/result.txt');
  const outside = safePath(resolve(WORKSPACE_DIR, '..', 'tcm.db'));

  assert.equal(inside.ok, true);
  assert.equal(relative(resolve(WORKSPACE_DIR), inside.path).startsWith('..'), false);
  assert.equal(outside.ok, false);
});

test('only administrators receive local AI tools', async () => {
  const memberTools = await buildAgentTools(0, { userRole: 'member' });
  const adminTools = await buildAgentTools(0, { userRole: 'admin' });

  assert.equal(memberTools.some((tool) => tool.name === 'read_file'), false);
  assert.equal(adminTools.some((tool) => tool.name === 'read_file'), true);
});

test('background commands reject non-administrators', async () => {
  const taskCreate = getAgentCapabilityTools().find((tool) => tool.name === 'task_create');
  assert.ok(taskCreate);

  const result = await taskCreate.call({ '任务名称': 'command', '命令': 'whoami' }, { userRole: 'member' });
  assert.equal(result.success, false);
  assert.match(result.error || '', /管理员/);
});

test('child AI calls retain the caller role', async () => {
  const context = agentUserContext({ userId: 'admin', userKey: 1, userRole: 'admin' });
  const tools = await buildAgentTools(0, context);

  assert.deepEqual(context, { userId: 'admin', userKey: 1, userRole: 'admin' });
  assert.equal(tools.some((tool) => tool.name === 'read_file'), true);
});

type RouterLayer = {
  path: string;
  methods: string[];
  stack: Function[];
};

/** 直接以 Koa 上下文调用守卫：成员必须被 403 拦下且不进入处理器。 */
async function assertRoleGuardRejectsMember(roleGuard: Function): Promise<void> {
  assert.ok(roleGuard);
  let passed = false;
  const ctx: any = {
    state: { user: { id: 999999, role: 'member', display_name: '成员' } },
    status: 404,
    body: undefined,
    request: { body: {} },
    query: {},
    params: {},
    get: () => '',
  };
  await roleGuard(ctx, async () => { passed = true; });
  assert.equal(passed, false, 'member should not pass the administrator guard');
  assert.equal(ctx.status, 403);
}

test('settings backups and MCP configuration are administrator-only', async () => {
  const settingsLayers = (settingsRouter as unknown as { stack: RouterLayer[] }).stack;
  for (const path of ['/api/settings/ai', '/api/settings/backup', '/api/settings/backups', '/api/settings/backups/:name']) {
    const route = settingsLayers.find((layer) => layer.path === path);
    assert.ok(route, `missing route ${path}`);
    await assertRoleGuardRejectsMember(route.stack[0]);
  }

  // router.use(requireRole([...])) 在 Koa 中表现为无 methods 的前缀层
  const mcpGuards = (mcpRouter as unknown as { stack: RouterLayer[] }).stack
    .filter((layer) => layer.methods.length === 0 && layer.stack.length === 1);
  await assertRoleGuardRejectsMember(mcpGuards[1].stack[0]);
});
