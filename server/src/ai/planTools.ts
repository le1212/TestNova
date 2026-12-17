/**
 * 版本与测试规划管理工具：版本创建/更新（测试计划）、版本用例集圈定（用例筛选落地）、
 * 执行轮次创建（测试规划）、版本协作成员管理；项目成员角色管理仅对管理员开放。
 * 写操作语义与对应 REST 路由保持一致（versions.ts / execution.ts / settings.ts）。
 */
import { asyncDb, now } from '../db.js';
import {
  insertVersion,
  insertVersionMember,
  insertVersionCaseIgnore,
  listVersionCaseIds,
  listVersionMemberIds,
  updateVersionFieldsById,
  upsertVersionCaseAssignment,
} from '../modules/versions/index.js';
import {
  assertAiProjectMember,
  canManageAiVersion,
  loadAiVersion,
  normalizeAiDate,
  resolveAiUsers,
  listAiOpenVersionRisks,
  setAiVersionMembers,
  updateAiVersionCases,
} from '../services/aiPlan.js';
import {
  findProjectById,
  findRoundById,
} from '../modules/projects/index.js';
import {
  defectExistsInProject,
  endpointExistsInProject,
  findDevTaskById,
  findIterationById,
  insertDevTaskRow,
  updateDevTaskRow,
} from '../modules/collaboration/public.js';
import { findPointOwnerAsync } from '../modules/requirements/index.js';
import { findProjectRequirementRaw } from '../modules/requirements/public.js';
import { logAudit } from '../modules/platform/public.js';
import { hasPermissionAsync } from '../rbac.js';
import { createRoundFromVersion, evaluateRoundExitCriteria, listRunningRoundIdsByVersion, parseRoundPlanFields, syncRunningRoundsWithVersionCases } from '../modules/execution/public.js';
import type { AgentTool, ToolContext, ToolResult } from './types.js';
import { fail, projectId } from './toolHelpers.js';
import { adminPlanTools } from './planMemberTools.js';

function writeRole(ctx: ToolContext): boolean {
  return ctx.userRole === 'admin' || ctx.userRole === 'member';
}

const createVersionTool: AgentTool = {
  name: 'create_version',
  description:
    '创建测试版本（测试计划的载体）：名称、版本标识、负责人、计划起止日期与说明。' +
    '用户明确要求新建版本/制定版本计划时使用；创建后可继续用 update_version_cases 圈定用例集、create_test_round 启动执行轮次。',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: '版本名称，如「V1.5 智能排班」' },
      code: { type: 'string', description: '版本标识，如 v1.5.0，可省略' },
      owner: { type: 'string', description: '版本负责人，省略时为当前用户' },
      description: { type: 'string', description: '版本范围或目标说明' },
      plan_start: { type: 'string', description: '计划开始日期，YYYY-MM-DD' },
      plan_end: { type: 'string', description: '计划结束日期，YYYY-MM-DD' },
    },
    required: ['name'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    const name = String(input.name || '').trim();
    if (!writeRole(ctx)) return fail('只读账号无法创建版本');
    if (!pid) return fail('缺少当前项目');
    if (!ctx.userKey) return fail('缺少用户上下文，无法创建版本');
    if (!name) return fail('版本名称不能为空');
    if (!(await findProjectById(pid))) return fail('项目不存在');
    const planStart = await normalizeAiDate(input.plan_start, '计划开始');
    if (typeof planStart === 'string') return fail(planStart);
    const planEnd = await normalizeAiDate(input.plan_end, '计划结束');
    if (typeof planEnd === 'string') return fail(planEnd);
    if (planStart && planEnd && planStart > planEnd) return fail('计划开始日期不能晚于计划结束日期');
    const id = await insertVersion({
      projectId: pid,
      createdByUserId: Number(ctx.userKey),
      name,
      code: String(input.code || ''),
      owner: String(input.owner || '').trim() || ctx.userId || '',
      description: String(input.description || ''),
      planStart,
      planEnd,
    });
    await insertVersionMember(id, Number(ctx.userKey), Number(ctx.userKey));
    logAudit(ctx.userId || 'ai-agent', 'ai_version_create', `version:${id}`, name);
    return { success: true, data: { id, name, location: '版本管理' } };
  },
};

const updateVersionTool: AgentTool = {
  name: 'update_version',
  description:
    '更新版本的测试计划：计划起止日期、负责人、名称、说明与状态。只更新提供的字段，其余保持不变。' +
    '用户要求调整版本计划、延期、变更负责人时使用。',
  inputSchema: {
    type: 'object',
    properties: {
      version_id: { type: 'integer', description: '版本 ID（来自 list_versions_rounds）' },
      name: { type: 'string', description: '版本名称' },
      code: { type: 'string', description: '版本标识' },
      owner: { type: 'string', description: '版本负责人' },
      description: { type: 'string', description: '版本说明' },
      plan_start: { type: 'string', description: '计划开始日期，YYYY-MM-DD' },
      plan_end: { type: 'string', description: '计划结束日期，YYYY-MM-DD' },
      status: { type: 'string', description: '版本状态，默认 active' },
    },
    required: ['version_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const version = await loadAiVersion(input.version_id);
    if (!writeRole(ctx)) return fail('只读账号无法修改版本');
    if (!version) return fail(`未找到版本 #${input.version_id}`);
    if (!await canManageAiVersion(version, ctx)) return fail('只有版本创建者或管理员可以修改版本');
    const planStart = await normalizeAiDate(input.plan_start, '计划开始');
    if (typeof planStart === 'string') return fail(planStart);
    const planEnd = await normalizeAiDate(input.plan_end, '计划结束');
    if (typeof planEnd === 'string') return fail(planEnd);
    const start = input.plan_start === undefined ? version.plan_start : planStart;
    const end = input.plan_end === undefined ? version.plan_end : planEnd;
    if (start && end && start > end) return fail('计划开始日期不能晚于计划结束日期');
    const name = input.name === undefined ? version.name : String(input.name).trim();
    if (!name) return fail('版本名称不能为空');
    await updateVersionFieldsById({
      versionId: Number(version.id),
      name,
      code: input.code === undefined ? version.code : String(input.code),
      owner: input.owner === undefined ? version.owner : String(input.owner).trim(),
      description: input.description === undefined ? version.description : String(input.description),
      planStart: start,
      planEnd: end,
      status: input.status === undefined ? (version.status || 'active') : String(input.status),
    });
    logAudit(ctx.userId || 'ai-agent', 'ai_version_update', `version:${version.id}`, name);
    return { success: true, data: { id: version.id, name, status: input.status === undefined ? version.status : String(input.status), plan_start: start, plan_end: end } };
  },
};

const updateVersionCasesTool: AgentTool = {
  name: 'update_version_cases',
  description:
    '把用例加入或移出版本的用例集（用例筛选结果的落地动作）。先用 query_cases 筛选用例，再用本工具写入；' +
    '仅用户明确要求调整版本用例范围时使用。',
  inputSchema: {
    type: 'object',
    properties: {
      version_id: { type: 'integer', description: '版本 ID' },
      action: { type: 'string', enum: ['add', 'remove'], description: 'add 加入版本，remove 移出版本' },
      case_ids: { type: 'array', items: { type: 'integer' }, description: '用例 ID 列表' },
    },
    required: ['version_id', 'action', 'case_ids'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const version = await loadAiVersion(input.version_id);
    if (!writeRole(ctx)) return fail('只读账号无法调整版本用例集');
    if (!version) return fail(`未找到版本 #${input.version_id}`);
    if (!await canManageAiVersion(version, ctx)) return fail('只有版本创建者或管理员可以调整版本用例集');
    const ids = Array.isArray(input.case_ids) ? input.case_ids.map(Number).filter(Number.isFinite) : [];
    if (!ids.length) return fail('请提供要操作的用例 ID 列表');
    const { changed, invalid, total } = await updateAiVersionCases(version.id, version.project_id, String(input.action), ids);
    const sync = await syncRunningRoundsWithVersionCases(version.id);
    logAudit(ctx.userId || 'ai-agent', 'ai_version_cases_update', `version:${version.id}`, `${input.action === 'remove' ? '移除' : '加入'} ${changed} 条用例`);
    return { success: true, data: { action: input.action, changed, total, invalid_case_ids: invalid, sync } };
  },
};

const createTestRoundTool: AgentTool = {
  name: 'create_test_round',
  description:
    '为版本创建执行轮次（测试规划落地）：把版本用例集快照成一轮可执行任务。' +
    '一个版本同时只能有一个进行中的轮次；版本用例集为空时需先用 update_version_cases 圈定用例。' +
    '用户给出测试阶段/目标/计划起止日期时一并传入，形成带时间盒的计划化轮次。',
  inputSchema: {
    type: 'object',
    properties: {
      version_id: { type: 'integer', description: '版本 ID' },
      name: { type: 'string', description: '轮次名称，如「回归测试」，省略时自动命名为第 N 轮' },
      phase_type: { type: 'string', enum: ['smoke', 'functional', 'regression', 'acceptance'], description: '测试阶段：冒烟/功能/回归/验收' },
      goal: { type: 'string', description: '本轮测试目标，一句话' },
      start_at: { type: 'string', description: '计划开始日期，YYYY-MM-DD' },
      end_at: { type: 'string', description: '计划结束日期，YYYY-MM-DD' },
    },
    required: ['version_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const version = await loadAiVersion(input.version_id);
    if (!writeRole(ctx)) return fail('只读账号无法创建执行轮次');
    if (!version) return fail(`未找到版本 #${input.version_id}`);
    if (!ctx.userKey || !await hasPermissionAsync(Number(ctx.userKey), 'execution.write', version.project_id)) {
      return fail('没有该版本的执行写入权限（execution.write）');
    }
    const running = await listRunningRoundIdsByVersion(version.id);
    if (running.length) return fail(`该版本已有进行中的执行轮次（轮次ID ${running[0]}），可先在新标签页打开 /execute/${running[0]} 查看`);
    try {
      const plan = parseRoundPlanFields(input);
      const result = await createRoundFromVersion(version.id, String(input.name || ''), ctx.userId || 'ai-agent', [], undefined, plan);
      logAudit(ctx.userId || 'ai-agent', 'ai_round_create', `round:${result.id}`, `版本「${version.name}」${result.case_count} 条用例`);
      return { success: true, data: { round_id: result.id, case_count: result.case_count, version: version.name, location: '执行页 /execute/' + result.id } };
    } catch (e: any) {
      return fail(e instanceof Error ? e.message : '创建执行轮次失败');
    }
  },
};

const setVersionMembersTool: AgentTool = {
  name: 'set_version_members',
  description:
    '添加或移除版本的协作成员。成员按用户名或显示名识别；当前用户始终保留在成员列表中。' +
    '用户要求「把 xx 加进版本 / 把 xx 移出版本协作」时使用；执行页的执行人候选来自版本成员。',
  inputSchema: {
    type: 'object',
    properties: {
      version_id: { type: 'integer', description: '版本 ID' },
      add_members: { type: 'array', items: { type: 'string' }, description: '要添加的成员（用户名或显示名）' },
      remove_members: { type: 'array', items: { type: 'string' }, description: '要移除的成员（用户名或显示名）' },
    },
    required: ['version_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const version = await loadAiVersion(input.version_id);
    if (!writeRole(ctx)) return fail('只读账号无法管理版本成员');
    if (!version) return fail(`未找到版本 #${input.version_id}`);
    if (!await canManageAiVersion(version, ctx)) return fail('只有版本创建者或管理员可以管理版本成员');
    if (!ctx.userKey) return fail('缺少用户上下文');
    const add = await resolveAiUsers(input.add_members);
    const remove = await resolveAiUsers(input.remove_members);
    const unknown = [...add.unknown, ...remove.unknown];
    if (unknown.length) return fail(`未找到用户：${unknown.join('、')}（请确认用户名或显示名）`);
    const operator = Number(ctx.userKey);
    const { added, removed, members } = await setAiVersionMembers(version.id, operator, add.ids, remove.ids);
    logAudit(ctx.userId || 'ai-agent', 'ai_version_members_update', `version:${version.id}`, `+${added}/-${removed}，现有 ${members.length} 人`);
    return {
      success: true,
      data: {
        成员: members.map((m) => m.display_name || m.username),
        添加: added,
        移除: removed,
      },
    };
  },
};

/* ---------- 项目成员角色管理（仅管理员） ---------- */

const assignVersionCasesTool: AgentTool = {
  name: 'assign_version_cases',
  description: '为版本内的用例指派执行人（upsert，可重新指派）。需要版本管理权限（版本创建者或管理员）；用例必须在版本用例集内，执行人必须是版本成员。',
  inputSchema: {
    type: 'object',
    properties: {
      version_id: { type: 'integer', description: '版本 ID' },
      assignments: {
        type: 'array',
        description: '指派清单',
        items: {
          type: 'object',
          properties: {
            case_id: { type: 'integer', description: '用例 ID（须在版本用例集内）' },
            user_id: { type: 'integer', description: '执行人用户 ID（须为版本成员）' },
          },
          required: ['case_id', 'user_id'],
        },
      },
    },
    required: ['version_id', 'assignments'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const version = await loadAiVersion(input.version_id);
    if (!version) return fail('版本不存在');
    if (!writeRole(ctx)) return fail('只读账号无法指派用例');
    if (!await canManageAiVersion(version, ctx)) return fail('只有版本创建者或管理员可以指派用例');
    const assignments: any[] = Array.isArray(input.assignments) ? input.assignments : [];
    if (!assignments.length) return fail('缺少指派清单');
    const ok: { case_id: number; user_id: number }[] = [];
    const skipped: { case_id: number; error: string }[] = [];
    const assign = async (caseId: number, userId: number) => {
      await upsertVersionCaseAssignment({
        versionId: Number(version.id),
        caseId,
        assigneeUserId: userId,
        assignedByUserId: ctx.userKey ?? 0,
      });
    };
    const versionCaseIds = new Set(await listVersionCaseIds(version.id));
    const versionMemberIds = new Set(await listVersionMemberIds(version.id));
    for (const item of assignments.slice(0, 200)) {
      const caseId = Number(item?.case_id);
      const userId = Number(item?.user_id);
      if (!caseId || !userId) {
        skipped.push({ case_id: caseId || 0, error: '缺少用例或用户 ID' });
        continue;
      }
      if (!versionCaseIds.has(caseId)) {
        skipped.push({ case_id: caseId, error: '用例不在版本用例集内' });
        continue;
      }
      if (!versionMemberIds.has(userId)) {
        skipped.push({ case_id: caseId, error: '执行人不是版本成员（先用 set_version_members 添加）' });
        continue;
      }
      await assign(caseId, userId);
      ok.push({ case_id: caseId, user_id: userId });
    }
    logAudit(ctx.userId || 'ai-agent', 'ai_version_assignments', `version:${version.id}`, `指派 ${ok.length} 条用例执行人`);
    if (!ok.length) return fail(`全部指派未生效，示例：${skipped[0]?.error || '未知原因'}`);
    return { success: true, data: { version_id: version.id, 已指派: ok, 跳过: skipped } };
  },
};

const copyVersionCasesTool: AgentTool = {
  name: 'copy_version_cases',
  description: '把来源版本的用例集复制进目标版本（只增不删，重复用例自动忽略），进行中的轮次会自动补入新增用例。',
  inputSchema: {
    type: 'object',
    properties: {
      version_id: { type: 'integer', description: '目标版本 ID' },
      from_version_id: { type: 'integer', description: '来源版本 ID' },
    },
    required: ['version_id', 'from_version_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const target = await loadAiVersion(input.version_id);
    const source = await loadAiVersion(input.from_version_id);
    if (!target || !source) return fail('版本不存在');
    if (!writeRole(ctx)) return fail('只读账号无法调整版本用例集');
    if (target.id === source.id) return fail('目标版本与来源版本相同');
    if (target.project_id !== source.project_id) return fail('两个版本必须属于同一项目');
    if (!await canManageAiVersion(target, ctx)) return fail('只有版本创建者或管理员可以调整版本用例集');
    const sourceIds = await listVersionCaseIds(source.id);
    const targetIds = new Set(await listVersionCaseIds(target.id));
    const fresh = sourceIds.filter((id) => !targetIds.has(id));
    for (const id of fresh) await insertVersionCaseIgnore(target.id, id);
    const result = { changes: fresh.length };
    const sync = await syncRunningRoundsWithVersionCases(target.id);
    logAudit(ctx.userId || 'ai-agent', 'ai_version_cases_copy', `version:${target.id}`, `从 version:${source.id} 复制 ${result.changes} 条`);
    return { success: true, data: { version_id: target.id, copied: result.changes, sync } };
  },
};

const createDevTaskTool: AgentTool = {
  name: 'create_dev_task',
  description: '在研发协作中创建任务（可关联迭代/需求/缺陷并指派负责人）。需要研发任务维护权限（task.write）。',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '任务标题' },
      iteration_id: { type: 'integer', description: '所属迭代 ID（来自 list_iterations），可省略' },
      assignee_user_id: { type: 'integer', description: '负责人用户 ID，可省略' },
      priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '默认 P2' },
      task_type: { type: 'string', description: '任务类型，如 development / test / design，默认 development' },
      estimate_hours: { type: 'number', description: '预估工时（小时），可省略' },
      requirement_point_id: { type: 'integer', description: '关联需求点 ID（推荐，精确到需求点），可省略' },
      requirement_id: { type: 'integer', description: '关联需求文档 ID（文档级，可选；给了需求点则自动派生）' },
      defect_id: { type: 'integer', description: '关联缺陷 ID，可省略' },
      endpoint_id: { type: 'integer', description: '适用端 ID（项目端配置），可省略' },
    },
    required: ['title'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    const title = String(input.title || '').trim();
    if (!writeRole(ctx)) return fail('只读账号无法创建任务');
    if (!pid) return fail('缺少当前项目');
    if (!ctx.userKey || !await hasPermissionAsync(Number(ctx.userKey), 'task.write', pid)) return fail('缺少研发任务维护权限（task.write）');
    if (!title) return fail('任务标题不能为空');
    const assigneeId = input.assignee_user_id ? Number(input.assignee_user_id) : null;
    if (assigneeId && !await assertAiProjectMember(pid, assigneeId)) return fail('负责人必须是项目在册成员');
    if (input.iteration_id) {
      const iteration = await findIterationById(Number(input.iteration_id));
      if (!iteration || Number(iteration.project_id) !== pid) return fail('迭代不存在或不属于当前项目');
    }
    if (input.defect_id && !await defectExistsInProject(Number(input.defect_id), pid)) {
      return fail('关联缺陷不存在或不属于当前项目');
    }
    let requirementId = input.requirement_id ? Number(input.requirement_id) : null;
    let requirementPointId: number | null = null;
    if (input.requirement_point_id) {
      const point = await findPointOwnerAsync(Number(input.requirement_point_id));
      if (!point || Number(point.project_id) !== pid) return fail('关联需求点不存在或不属于当前项目');
      requirementPointId = Number(point.id);
      requirementId = Number(point.requirement_id);
    } else if (requirementId && !(await findProjectRequirementRaw(requirementId, pid))) {
      return fail('关联需求文档不存在或不属于当前项目');
    }
    const priority = ['P0', 'P1', 'P2', 'P3'].includes(input.priority) ? input.priority : 'P2';
    const taskType = String(input.task_type || 'development');
    const estimate = input.estimate_hours !== undefined && input.estimate_hours !== null ? Number(input.estimate_hours) : null;
    const endpointId = input.endpoint_id ? Number(input.endpoint_id) : null;
    if (endpointId && !await endpointExistsInProject(endpointId, pid)) {
      return fail('适用端不存在或不属于当前项目');
    }
    const taskId = await insertDevTaskRow({
      projectId: pid,
      iterationId: input.iteration_id ? Number(input.iteration_id) : null,
      requirementId,
      requirementPointId,
      defectId: input.defect_id ? Number(input.defect_id) : null,
      endpointId,
      title,
      taskType,
      priority,
      status: 'todo',
      assigneeUserId: assigneeId,
      estimateHours: estimate,
      result: '',
      createdByUserId: Number(ctx.userKey),
    });
    logAudit(ctx.userId || 'ai-agent', 'ai_task_created', `task:${taskId}`, title);
    return { success: true, data: { task_id: taskId, title, status: 'todo', location: '研发协作' } };
  },
};

const updateDevTaskTool: AgentTool = {
  name: 'update_dev_task',
  description: '更新研发任务（标题/状态/优先级/负责人/预估工时/结果）。任务维护权限（task.write）可改全部字段；任务负责人本人（task.transition）只能更新状态与结果。',
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'integer', description: '任务 ID' },
      title: { type: 'string', description: '新标题，可省略' },
      status: { type: 'string', description: '新状态，如 todo / doing / done' },
      priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '新优先级，可省略' },
      assignee_user_id: { type: 'integer', description: '新负责人用户 ID，可省略' },
      estimate_hours: { type: 'number', description: '预估工时，可省略' },
      result: { type: 'string', description: '处理结果说明，可省略' },
    },
    required: ['task_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!writeRole(ctx)) return fail('只读账号无法更新任务');
    if (!pid) return fail('缺少当前项目');
    const taskId = Number(input.task_id);
    const task = await findDevTaskById(taskId);
    if (!task || Number(task.project_id) !== pid) return fail('任务不存在');
    const canWrite = Boolean(ctx.userKey && await hasPermissionAsync(Number(ctx.userKey), 'task.write', task.project_id));
    const isAssignee = Boolean(task.assignee_user_id && Number(task.assignee_user_id) === Number(ctx.userKey));
    const canTransition = isAssignee && Boolean(ctx.userKey && await hasPermissionAsync(Number(ctx.userKey), 'task.transition', task.project_id));
    if (!canWrite && !canTransition) return fail('没有更新该任务的权限');
    const touchesManagedField = input.title !== undefined || input.priority !== undefined || input.assignee_user_id !== undefined || input.estimate_hours !== undefined;
    if (!canWrite && touchesManagedField) return fail('任务负责人仅可更新状态与结果；标题/优先级/负责人/工时需要任务维护权限（task.write）');
    const assigneeId = input.assignee_user_id ? Number(input.assignee_user_id) : null;
    if (input.assignee_user_id !== undefined && assigneeId && !await assertAiProjectMember(task.project_id, assigneeId)) {
      return fail('新负责人必须是项目在册成员');
    }
    await updateDevTaskRow({
      id: taskId,
      title: input.title !== undefined ? String(input.title).trim() || task.title : task.title,
      status: input.status !== undefined ? String(input.status) : task.status,
      priority: input.priority !== undefined ? input.priority : task.priority,
      assigneeUserId: input.assignee_user_id !== undefined ? assigneeId : task.assignee_user_id,
      estimateHours: input.estimate_hours !== undefined ? Number(input.estimate_hours) : task.estimate_hours,
      result: input.result !== undefined ? String(input.result) : task.result,
      requirementId: task.requirement_id ?? null,
      requirementPointId: task.requirement_point_id ?? null,
      defectId: task.defect_id ?? null,
      endpointId: task.endpoint_id ?? null,
      updatedAt: now(),
    });
    logAudit(ctx.userId || 'ai-agent', 'ai_task_updated', `task:${taskId}`, `status=${input.status ?? task.status}`);
    return { success: true, data: { task_id: taskId, status: input.status !== undefined ? String(input.status) : task.status } };
  },
};

/** 只读：轮次准出评估。与关闭门禁共用 evaluateRoundExitCriteria 口径，附超期天数与版本风险。 */
const assessRoundExitTool: AgentTool = {
  name: 'assess_round_exit',
  description:
    '评估执行轮次的准出状态与风险（只读）：执行率、开放 P0/P1 缺陷、需求点覆盖、时间盒是否超期、版本风险登记。' +
    '输出与关闭门禁完全一致的差距清单，用于回答「这轮能不能关闭」「当前测试风险如何」。',
  inputSchema: {
    type: 'object',
    properties: {
      round_id: { type: 'integer', description: '轮次 ID（来自 list_versions_rounds）' },
    },
    required: ['round_id'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const round = await findRoundById(Number(input.round_id));
    if (!round) return fail(`未找到轮次 #${input.round_id}`);
    const version = await loadAiVersion(round.version_id);
    if (!version) return fail('轮次所属版本不存在');
    if (!ctx.userKey || !await hasPermissionAsync(Number(ctx.userKey), 'execution.read', version.project_id)) {
      return fail('没有该版本的执行读取权限（execution.read）');
    }
    const evaluation = await evaluateRoundExitCriteria(asyncDb, round);
    let overdueDays: number | null = null;
    if (round.status === 'running' && round.end_at) {
      const diff = Math.round((Date.parse(`${String(round.end_at).slice(0, 10)}T00:00:00`) - Date.parse(`${now().slice(0, 10)}T00:00:00`)) / 86400000);
      if (diff < 0) overdueDays = -diff;
    }
    const openRisks = await listAiOpenVersionRisks(round.version_id);
    return {
      success: true,
      data: {
        round: { id: round.id, name: round.name, status: round.status, phase_type: round.phase_type, start_at: round.start_at, end_at: round.end_at },
        version: version.name,
        summary: evaluation.summary,
        metrics: evaluation.metrics,
        criteria: evaluation.criteria,
        gaps: evaluation.gaps,
        overdue_days: overdueDays,
        exit_verdict: round.status === 'closed' ? '已关闭' : (evaluation.gaps.length ? '未达准出（可豁免关闭）' : '达到准出'),
        open_risks: openRisks,
        suggestion: evaluation.gaps.length
          ? `存在 ${evaluation.gaps.length} 项差距；强制关闭需填写豁免原因并留审计`
          : '全部达标，可正常关闭轮次',
      },
    };
  },
};

const planTools: AgentTool[] = [
  createVersionTool, updateVersionTool, updateVersionCasesTool, createTestRoundTool, setVersionMembersTool,
  assignVersionCasesTool, copyVersionCasesTool, createDevTaskTool, updateDevTaskTool, assessRoundExitTool,
];

export function getPlanTools(ctx?: ToolContext): AgentTool[] {
  return ctx?.userRole === 'admin' ? [...planTools, ...adminPlanTools] : [...planTools];
}
