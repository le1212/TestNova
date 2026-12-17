import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAgentTools } from '../src/ai/agent.js';

test('query_defects is registered as a read-only builtin', async () => {
  const tools = await buildAgentTools(0, { userRole: 'member' });
  const tool = tools.find((item) => item.name === 'query_defects');
  assert.ok(tool, 'query_defects 应在成员可见的内置工具中');
  assert.equal(tool.isReadOnly?.({}), true);
});

test('pure Q&A keeps defect write tools mounted (stable toolset)', async () => {
  // 回归：意图门禁曾按问句裁剪写工具，导致模型误以为没有写入能力而拒绝执行。
  const tools = await buildAgentTools(0, { userRole: 'member' });
  const names = new Set(tools.map((tool) => tool.name));
  assert.ok(names.has('query_defects'));
  assert.ok(names.has('create_defect'));
  assert.ok(names.has('update_case'));
});
