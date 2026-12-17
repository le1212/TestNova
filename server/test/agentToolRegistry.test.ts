import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAgentTools } from '../src/ai/agent.js';

/** P1-P3 补全的只读工具 */
const READ_TOOLS = [
  'query_defects', 'get_defect_detail', 'get_defect_watchers', 'find_duplicate_defects', 'list_defect_templates',
  'get_case_comments', 'find_duplicate_cases', 'get_project_context', 'get_project_stats',
  'query_reports', 'get_report', 'list_requirement_points', 'list_requirement_point_comments', 'list_test_points',
  'list_iterations', 'list_dev_tasks', 'list_notifications', 'diff_version_cases',
  'query_api_cases', 'query_automation_scenarios',
  'list_prototypes', 'get_prototype', 'analyze_prototype_boards', 'extract_prototype_test_points', 'walk_prototype_consistency',
];

/** P1-P3 补全的写工具 */
const WRITE_TOOLS = [
  'add_defect_comment', 'add_defect_watcher', 'merge_defect', 'batch_transition_defects',
  'add_case_comment', 'set_case_status', 'update_case', 'maintain_execution_case', 'bulk_update_cases',
  'update_requirement_document', 'update_requirement_point', 'add_requirement_point_comment',
  'assign_version_cases', 'copy_version_cases', 'create_dev_task', 'update_dev_task',
];

test('P1-P3 tools are registered with correct read-only flags', async () => {
  const tools = await buildAgentTools(0, { userRole: 'member' });

  READ_TOOLS.forEach((name) => {
    const tool = tools.find((item) => item.name === name);
    assert.ok(tool, `${name} 应已注册`);
    assert.equal(tool.isReadOnly?.({}), true, `${name} 应是只读工具`);
  });
  WRITE_TOOLS.forEach((name) => {
    const tool = tools.find((item) => item.name === name);
    assert.ok(tool, `${name} 应已注册`);
    assert.equal(tool.isReadOnly?.({}), false, `${name} 应是写工具`);
  });
});

test('write tools stay mounted alongside reads regardless of phrasing', async () => {
  // 回归：旧意图门禁会在「这个你没有改啊」这类没有动词的句子上裁掉全部写工具，
  // 模型随即声称“没有写入接口”并拒绝执行。工具集必须稳定，越权交给控制平面逐次判定。
  const tools = await buildAgentTools(0, { userRole: 'member' });
  const names = new Set(tools.map((tool) => tool.name));
  ['query_defects', 'update_case', 'create_test_cases', 'assign_version_cases', 'add_defect_comment'].forEach((name) => {
    assert.ok(names.has(name), `${name} 应在稳定工具集中`);
  });
});

test('update_defect schema accepts association params', async () => {
  const tools = await buildAgentTools(0, { userRole: 'member' });
  const updateDefect = tools.find((item) => item.name === 'update_defect')!;
  const properties = updateDefect.inputSchema.properties || {};
  ['case_ids', 'version_ids', 'exec_record_ids'].forEach((key) => {
    assert.ok(properties[key], `update_defect 应支持 ${key}`);
  });
});
