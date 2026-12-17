import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAgentTools } from '../src/ai/agent.js';
import { getPlanTools } from '../src/ai/planTools.js';

const ADMIN_ONLY_TOOLS = ['list_project_members', 'set_project_member_roles', 'remove_project_member'];
const PLAN_WRITE_TOOLS = ['create_version', 'update_version', 'update_version_cases', 'create_test_round', 'set_version_members'];

test('project role management tools are only registered for administrators', async () => {
  const memberTools = await buildAgentTools(0, { userRole: 'member' });
  const adminTools = await buildAgentTools(0, { userRole: 'admin' });

  ADMIN_ONLY_TOOLS.forEach((name) => {
    assert.equal(memberTools.some((tool) => tool.name === name), false);
    assert.equal(adminTools.some((tool) => tool.name === name), true);
  });
});

test('readonly accounts get no admin plan tools and write tools reject them at call time', async () => {
  const tools = getPlanTools({ userRole: 'readonly', userKey: 1, projectId: 1 });

  ADMIN_ONLY_TOOLS.forEach((name) => {
    assert.equal(tools.some((tool) => tool.name === name), false);
  });
  PLAN_WRITE_TOOLS.forEach((name) => {
    assert.equal(tools.some((tool) => tool.name === name), true);
  });

  const createVersion = tools.find((tool) => tool.name === 'create_version')!;
  const result = await createVersion.call({ name: '权限测试版本' }, { userRole: 'readonly', userKey: 1, projectId: 1 });
  assert.equal(result.success, false);
  assert.match(result.error || '', /只读/);
});

test('plan write tools require a writable role even when reaching the tool directly', async () => {
  const updateVersion = getPlanTools({ userRole: 'readonly', userKey: 1, projectId: 1 }).find((tool) => tool.name === 'update_version')!;
  const result = await updateVersion.call({ version_id: 1, plan_end: '2026-12-31' }, { userRole: 'readonly', userKey: 1, projectId: 1 });
  assert.equal(result.success, false);
  assert.match(result.error || '', /只读/);
});
