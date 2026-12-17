import assert from 'node:assert/strict';
import test from 'node:test';
import { executionRouter } from '../src/modules/execution/routes.js';

type RouterLayer = {
  path: string;
  methods: string[];
  stack: Function[];
};

test('manual execution records reject unexecuted pseudo-results', async () => {
  const layer = (executionRouter as unknown as { stack: RouterLayer[] }).stack
    .find((item) => item.path === '/api/execution/records' && item.methods.includes('POST'));
  assert.ok(layer);

  const handler = layer.stack.at(-1);
  assert.ok(handler);
  const ctx: any = {
    request: { body: { round_id: 1, case_id: 1, result: 'unexecuted' } },
    state: { user: { id: 1, username: 'tester', display_name: '测试员', role: 'admin' } },
    status: 404,
    body: undefined,
  };
  await handler(ctx, async () => undefined);

  assert.equal(ctx.status, 400);
  assert.match(ctx.body.error, /结果非法/);
});
