import assert from 'node:assert/strict';
import test from 'node:test';
import { casesRouter } from '../src/modules/cases/routes.js';
import { defectsRouter } from '../src/modules/defects/routes.js';
import { requirementsRouter } from '../src/modules/requirements/routes.js';
import { canEditCaseUser } from '../src/modules/cases/index.js';

type RouterLayer = {
  path: string;
  methods: string[];
  stack: Function[];
};

/** 直接以 Koa 上下文调用守卫：只读角色必须在进入处理器前被 403 拦下。 */
async function assertRoleGuardRejectsReadonly(roleGuard: Function): Promise<void> {
  assert.ok(roleGuard);
  let passed = false;
  const ctx: any = {
    state: { user: { id: 999999, role: 'readonly', display_name: '只读访客' } },
    status: 404,
    body: undefined,
    request: { body: {} },
    query: {},
    params: {},
    get: () => '',
  };
  await roleGuard(ctx, async () => { passed = true; });
  assert.equal(passed, false, 'readonly should not pass the elevated-role guard');
  assert.equal(ctx.status, 403);
}

test('defect quality check routes require elevated roles before any handler runs', async () => {
  const layers = (defectsRouter as unknown as { stack: RouterLayer[] }).stack;
  for (const method of ['GET', 'POST'] as const) {
    const route = layers.find((layer) => layer.path === '/api/defects/:id/quality-check' && layer.methods.includes(method));
    assert.ok(route, `missing quality-check ${method} route`);
    await assertRoleGuardRejectsReadonly(route.stack[0]);
  }
});

test('case executability check routes require elevated roles before any handler runs', async () => {
  const layers = (casesRouter as unknown as { stack: RouterLayer[] }).stack;
  for (const method of ['GET', 'POST'] as const) {
    const route = layers.find((layer) => layer.path === '/api/cases/:id/executability-check' && layer.methods.includes(method));
    assert.ok(route, `missing executability-check ${method} route`);
    await assertRoleGuardRejectsReadonly(route.stack[0]);
  }
});

test('requirement point quality check routes require elevated roles before any handler runs', async () => {
  const layers = (requirementsRouter as unknown as { stack: RouterLayer[] }).stack;
  for (const method of ['GET', 'POST'] as const) {
    const route = layers.find((layer) => layer.path === '/api/requirements/points/:id/quality-check' && layer.methods.includes(method));
    assert.ok(route, `missing requirement point quality-check ${method} route`);
    await assertRoleGuardRejectsReadonly(route.stack[0]);
  }
});

test('case improve draft/apply routes require elevated roles before any handler runs', async () => {
  const layers = (casesRouter as unknown as { stack: RouterLayer[] }).stack;
  for (const path of ['/api/cases/:id/improve-draft', '/api/cases/:id/improve-apply']) {
    const route = layers.find((layer) => layer.path === path && layer.methods.includes('POST'));
    assert.ok(route, `missing improve route ${path}`);
    await assertRoleGuardRejectsReadonly(route.stack[0]);
  }
});

test('case edit eligibility stays with the case owner and administrators only', async () => {
  const admin = { id: 1, username: 'admin', display_name: '管理员', role: 'admin' } as any;
  const author = { id: 2, username: 'zhang', display_name: '张三', role: 'member' } as any;
  const other = { id: 3, username: 'li', display_name: '李四', role: 'member' } as any;
  assert.equal(await canEditCaseUser(admin, '张三'), true);
  assert.equal(await canEditCaseUser(author, '张三'), true);
  assert.equal(await canEditCaseUser(other, '张三'), false, '非负责人的项目成员不能编辑他人用例');
  assert.equal(await canEditCaseUser(undefined, '张三'), false);
  assert.equal(await canEditCaseUser(other, ''), false, '无负责人的用例不允许非管理员编辑');
});
