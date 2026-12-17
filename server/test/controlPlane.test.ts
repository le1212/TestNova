import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authorizeTool,
  capabilitySummary,
  isToolAllowedInPlanMode,
  permissionDeniedMessage,
} from '../src/ai/controlPlane.js';
import type { AgentTool } from '../src/ai/types.js';

const readTool: AgentTool = {
  name: 'query_cases',
  description: 'Query cases',
  inputSchema: { type: 'object' },
  isReadOnly: () => true,
  call: () => ({ success: true }),
};

const writeTool: AgentTool = {
  name: 'create_test_cases',
  description: 'Create cases',
  inputSchema: { type: 'object' },
  isReadOnly: () => false,
  call: () => ({ success: true }),
};

const deleteTool: AgentTool = {
  name: 'delete_cases',
  description: 'Delete cases',
  inputSchema: { type: 'object' },
  isReadOnly: () => false,
  call: () => ({ success: true }),
};

const commandTool: AgentTool = {
  name: 'run_command',
  description: 'Run a local command',
  inputSchema: { type: 'object' },
  call: () => ({ success: true }),
};

const todoTool: AgentTool = {
  name: 'update_todo_list',
  description: 'Update todos',
  inputSchema: { type: 'object' },
  isReadOnly: () => false,
  call: () => ({ success: true }),
};

test('control plane describes tool risks and approval requirements', () => {
  const summary = capabilitySummary([commandTool, readTool, deleteTool]);
  assert.equal(summary.architecture, 'plan-act-observe');
  assert.equal(summary.counts.read, 1);
  assert.equal(summary.capabilities.find((item) => item.name === 'run_command')?.requiresAdmin, true);
  assert.equal(summary.capabilities.find((item) => item.name === 'run_command')?.requiresApproval, true);
  assert.equal(summary.capabilities.find((item) => item.name === 'delete_cases')?.requiresApproval, true);
  assert.equal(summary.capabilities.find((item) => item.name === 'query_cases')?.requiresApproval, false);
});

test('non-administrators cannot use administrator-only tools', () => {
  assert.deepEqual(authorizeTool(commandTool, {}, { userRole: 'member' }), {
    decision: 'deny',
    reason: 'admin_role_required',
    risk: 'write',
  });
  assert.equal(authorizeTool(commandTool, {}, { userRole: 'admin' }, { approvalClient: 'sse' }).decision, 'ask');
});

test('destructive tools ask when an approval channel exists and deny otherwise', () => {
  assert.deepEqual(authorizeTool(deleteTool, {}, { userRole: 'admin' }, { mode: 'build', approvalClient: 'sse' }), {
    decision: 'ask',
    reason: 'approval_required',
    risk: 'destructive',
  });
  assert.deepEqual(authorizeTool(deleteTool, {}, { userRole: 'admin' }, { mode: 'build', approvalClient: 'none' }), {
    decision: 'deny',
    reason: 'approval_client_unavailable',
    risk: 'destructive',
  });
});

test('plan mode only exposes read-only and internal state tools', () => {
  assert.equal(authorizeTool(readTool, {}, { userRole: 'member' }, { mode: 'plan' }).decision, 'allow');
  assert.deepEqual(authorizeTool(writeTool, {}, { userRole: 'member' }, { mode: 'plan' }), {
    decision: 'deny',
    reason: 'plan_mode_read_only',
    risk: 'write',
  });
  assert.equal(authorizeTool(todoTool, {}, { userRole: 'member' }, { mode: 'plan' }).decision, 'allow');
  assert.equal(isToolAllowedInPlanMode(readTool), true);
  assert.equal(isToolAllowedInPlanMode(writeTool), false);
  assert.equal(isToolAllowedInPlanMode(todoTool), true);
});

test('yolo mode skips approval but still enforces role boundaries', () => {
  assert.equal(authorizeTool(deleteTool, {}, { userRole: 'admin' }, { mode: 'yolo', approvalClient: 'none' }).decision, 'allow');
  assert.equal(authorizeTool(commandTool, {}, { userRole: 'member' }, { mode: 'yolo', approvalClient: 'none' }).decision, 'deny');
});

test('ordinary writes stay frictionless in build mode', () => {
  assert.equal(authorizeTool(writeTool, {}, { userRole: 'member' }, { mode: 'build', approvalClient: 'sse' }).decision, 'allow');
});

test('background tasks carrying shell commands require approval', () => {
  const taskTool: AgentTool = {
    name: 'task_create',
    description: 'Create background task',
    inputSchema: { type: 'object' },
    isReadOnly: () => false,
    call: () => ({ success: true }),
  };
  assert.equal(authorizeTool(taskTool, { 任务名称: '分析', 任务指令: '统计用例' }, { userRole: 'member' }, { mode: 'build', approvalClient: 'sse' }).decision, 'allow');
  assert.equal(authorizeTool(taskTool, { 任务名称: '命令', 命令: 'npm test' }, { userRole: 'admin' }, { mode: 'build', approvalClient: 'sse' }).decision, 'ask');
});

test('aborted requests are denied before any policy branch', () => {
  const ctrl = new AbortController();
  ctrl.abort();
  assert.deepEqual(authorizeTool(readTool, {}, { userRole: 'admin', signal: ctrl.signal }, { mode: 'yolo' }), {
    decision: 'deny',
    reason: 'request_aborted',
    risk: 'read',
  });
});

test('permission denial messages are user readable', () => {
  assert.match(permissionDeniedMessage('plan_mode_read_only'), /只读规划模式/);
  assert.match(permissionDeniedMessage('approval_client_unavailable'), /不支持交互审批/);
  assert.match(permissionDeniedMessage('unknown_reason'), /权限策略拒绝/);
});
