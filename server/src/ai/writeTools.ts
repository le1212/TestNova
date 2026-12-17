/** Agent 写工具：编辑/移动/删除用例、模块管理（含合并）、缺陷创建/更新、执行记录写入。 */
import { asyncDb, now } from '../db.js';
import {
  bulkUpdateCases as bulkUpdateCasesService,
  canEditCaseUser,
  findActiveCaseById,
  findCaseProjectsByIds,
  insertCaseComment,
  listAdminUserIds,
  listSystemAdminUserIds,
  listUserIdsByDisplayName,
  logCaseAction,
  toCaseFieldChanges,
  updateCasesStatusByIds,
} from '../modules/cases/index.js';
import { findModuleInProject, listProjectModuleBriefRows } from '../modules/modtree/public.js';
import { findRoundById } from '../modules/projects/index.js';
import { findVersionByIdSync } from '../modules/versions/index.js';
import { ExecutionCaseMaintenanceError, maintainExecutionCase } from '../modules/execution/index.js';
import { updateAgentCaseSync } from '../modules/ai/index.js';
import { aiActingUser, mayWriteAiCase, storedSteps } from './writeToolSupport.js';
import { scheduleProjectIndex } from './rag.js';
import { logAudit } from '../modules/platform/public.js';
import { assignGeneratedCaseIdentifier, buildCaseIdentifier, caseEndpointIds, endpointNamesByIds, resolveEndpointTerms, setCaseEndpoints, splitSteps } from '../modules/cases/public.js';
import { ensureModulePath } from '../services/modules.js';
import { hasPermissionAsync } from '../rbac.js';
import { createNotifications, notifyFailureHandler } from '../modules/notifications/public.js';
import type { AgentTool, ToolContext, ToolResult } from './types.js';
import { fail, PRIORITIES, projectId } from './toolHelpers.js';
import defectWriteTools from './writeDefectTools.js';
import executionRecordTools from './writeExecutionTools.js';
import { createCaseModuleTools } from './writeCaseModuleTools.js';

async function loadCase(caseId: number) {
  return await findActiveCaseById(caseId) as any;
}

const CASE_STATUSES = ['draft', 'reviewed', 'active', 'retired'];

/** 解析目标模块：module_id 优先，其次按 module_path 解析（缺失节点会自动创建）。 */
async function resolveModule(ctx: ToolContext, input: any): Promise<{ ok: true; id: number | null; label: string | null } | { ok: false; error: string }> {
  const pid = projectId(ctx)!;
  if (input.module_id) {
    const id = Number(input.module_id);
    if (!(await findModuleInProject(id, pid))) return { ok: false, error: '目标模块不存在或不属于当前项目' };
    const name = (await listProjectModuleBriefRows(pid)).find((row) => Number(row.id) === id)?.name || null;
    return { ok: true, id, label: name };
  }
  const path = String(input.module_path || '').trim();
  if (path) {
    const resolved = await ensureModulePath(pid, path.split(/\s*[/>＞／]\s*/));
    return { ok: true, id: resolved.module_id, label: resolved.modules.map((node) => node.name).join(' / ') || null };
  }
  return { ok: true, id: null, label: null };
}

/** 模块变更后按用例库接口的规则重算自动编号（手工编号保持不变）。 */
async function refreshIdentifier(pid: number, caseId: number, oldModuleId: any, newModuleId: number | null, externalId: string | null): Promise<void> {
  if (!newModuleId || newModuleId === Number(oldModuleId)) return;
  if (!externalId || externalId === await buildCaseIdentifier(pid, oldModuleId, caseId)) {
    await assignGeneratedCaseIdentifier(pid, newModuleId, caseId);
  }
}

const updateCaseTool: AgentTool = {
  name: 'update_case',
  description:
    '编辑已有测试用例的字段（标题/模块/优先级/类型/标签/前置/步骤/预期/状态/涉及端）。仅用例负责人或管理员可操作；传入 module_id 或 module_path 即可实现移动模块。涉及端为替换语义：省略 endpoints 不改动，传空数组清空涉及端。执行轮次进行中修改正文请优先用 maintain_execution_case（可同步本轮快照）。',
  inputSchema: {
    type: 'object',
    properties: {
      case_id: { type: 'integer', description: '用例 ID' },
      title: { type: 'string', description: '新标题，可省略' },
      module_id: { type: 'integer', description: '目标模块 ID（移动模块时提供）' },
      module_path: { type: 'string', description: '目标模块路径，如「门店端 / 员工管理」；未知模块 ID 时优先给路径' },
      priority: { type: 'string', enum: PRIORITIES },
      type: { type: 'string', description: '用例类型，如 功能/接口/性能/兼容/安全' },
      status: { type: 'string', enum: CASE_STATUSES, description: '用例状态：draft/reviewed/active/retired' },
      tags: { type: 'array', items: { type: 'string' } },
      precondition: { type: 'string' },
      steps: { type: 'array', items: { type: 'string' }, description: '每个元素一个步骤，不要自带序号' },
      expected: { type: 'string' },
      endpoints: {
        type: 'array',
        description: '涉及端列表（整体替换，需一次给全）：元素为端名称、标识或端 ID（来自 get_project_context），传 [] 表示清空涉及端',
      },
    },
    required: ['case_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少当前项目');
    const caseId = Number(input.case_id);
    const existing = await loadCase(caseId);
    if (!existing || Number(existing.project_id) !== pid) return fail('用例不存在或不属于当前项目');
    if (!mayWriteAiCase(ctx, existing.author)) return fail('仅用例负责人或管理员可编辑该用例');
    if (input.title !== undefined && !String(input.title).trim()) return fail('标题不能为空');

    // 未传模块字段时保持原模块：resolveModule 对缺省输入返回 null（未分类），直接采用会静默清空模块。
    let moduleId: number | null = existing.module_id ?? null;
    let moduleLabel: string | null = null;
    if (input.module_id !== undefined || input.module_path !== undefined) {
      const module = await resolveModule(ctx, input);
      if (!module.ok) return fail(module.error);
      moduleId = module.id;
      moduleLabel = module.label;
    }
    if (input.priority !== undefined && !PRIORITIES.includes(input.priority)) return fail('优先级非法');
    if (input.status !== undefined && !CASE_STATUSES.includes(input.status)) return fail('状态非法');

    // 涉及端与用例库接口同为替换语义：传数组即整体替换（[] 清空），省略保持不变；集合未变化时跳过写入。
    let changedEndpointIds: number[] | null = null;
    if (Array.isArray(input.endpoints)) {
      const resolved = await resolveEndpointTerms(pid, input.endpoints);
      if (!resolved.ok) return fail(resolved.error);
      const before = await caseEndpointIds(caseId);
      const same = before.length === resolved.ids.length && before.every((id) => resolved.ids.includes(id));
      if (!same) changedEndpointIds = resolved.ids;
    }

    const title = input.title !== undefined ? String(input.title).trim() : existing.title;
    const priority = input.priority ?? existing.priority;
    const type = input.type !== undefined ? String(input.type) : existing.type;
    const status = input.status ?? existing.status;
    const tags = input.tags !== undefined ? JSON.stringify(input.tags.map(String)) : existing.tags;
    const precondition = input.precondition !== undefined ? String(input.precondition) : existing.precondition;
    const steps = input.steps !== undefined ? JSON.stringify(splitSteps(input.steps)) : existing.steps;
    const expected = input.expected !== undefined ? String(input.expected) : existing.expected;
    await updateAgentCaseSync(caseId, existing, { title, priority, type, status, tags, precondition, steps, expected }, moduleId, now());
    if (changedEndpointIds) await setCaseEndpoints(caseId, changedEndpointIds);
    await refreshIdentifier(pid, caseId, existing.module_id, moduleId, existing.external_id);
    scheduleProjectIndex(pid);
    const finalEndpointIds = await caseEndpointIds(caseId);
    const endpointNames = await endpointNamesByIds(finalEndpointIds);
    const endpoints = finalEndpointIds.map((id) => endpointNames.get(id) ?? null);
    logAudit(
      ctx.userId || 'ai-agent',
      'ai_case_update',
      `case:${caseId}`,
      changedEndpointIds ? `更新用例「${title}」，涉及端调整为 ${endpoints.join('、') || '无'}` : `更新用例「${title}」`
    );
    return { success: true, data: { case_id: caseId, title, module_id: moduleId, module: moduleLabel, endpoints } };
  },
};

const bulkUpdateCasesTool: AgentTool = {
  name: 'bulk_update_cases',
  description: '对同一项目内多条已有用例应用相同字段补丁（最多 100 条），支持标题、编号、优先级、类型、状态、前置、步骤、预期、标签、负责人、模块、需求点、涉及端、测试数据与备注。省略字段不变，数组字段整体替换；任一用例无权限或参数不合法时整批不写入。',
  inputSchema: {
    type: 'object',
    properties: {
      case_ids: { type: 'array', items: { type: 'integer' }, description: '同一项目内要修改的用例 ID，最多 100 条' },
      patch: {
        type: 'object',
        description: '所有用例共用的字段补丁；省略不修改，tags/steps/ endpoints 传数组时整体替换，空数组表示清空',
        properties: {
          title: { type: 'string' }, external_id: { type: 'string' }, priority: { type: 'string', enum: PRIORITIES },
          type: { type: 'string', enum: ['功能', '接口', '性能', '兼容', '安全'] },
          status: { type: 'string', enum: CASE_STATUSES }, precondition: { type: 'string' },
          steps: { type: 'array', items: { type: 'string' } }, expected: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } }, author: { type: 'string' },
          module_id: { type: 'integer' }, requirement_point_id: { type: 'integer' },
          endpoint_ids: { type: 'array', items: { type: 'integer' } }, test_data: { type: 'string' }, remark: { type: 'string' },
        },
      },
    },
    required: ['case_ids', 'patch'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const ids = input.case_ids;
    if (!Array.isArray(ids)) return fail('case_ids 必须是数组');
    try {
      const result = await bulkUpdateCasesService(asyncDb, ids.map(Number), input.patch || {}, aiActingUser(ctx));
      return { success: true, data: result };
    } catch (error: any) {
      if (error?.name === 'CaseUpdateError') return fail(error.message);
      throw error;
    }
  },
};

const maintainExecutionCaseTool: AgentTool = {
  name: 'maintain_execution_case',
  description:
    '执行轮次进行中维护用例正文（标题/前置条件/步骤/预期结果）：同时更新用例库，并默认把改动同步到当前轮次的未执行快照，改完执行页立即生效。'
    + '本轮若已有该用例的执行记录，快照会冻结以保留当时的测试基线，此时需传 sync_round_snapshot=false 仅更新用例库（修改从下一轮生效）。'
    + '只传需要修改的字段，其余保持原值；仅用例负责人或管理员可操作。',
  inputSchema: {
    type: 'object',
    properties: {
      round_id: { type: 'integer', description: '执行轮次 ID（执行页上下文里的轮次 ID，或先用 list_versions_rounds 定位）' },
      case_id: { type: 'integer', description: '用例 ID' },
      title: { type: 'string', description: '新标题，省略则保持原值' },
      precondition: { type: 'string', description: '新前置条件，省略则保持原值；传空字符串表示清空' },
      steps: { type: 'array', items: { type: 'string' }, description: '新测试步骤，每个元素一步、不要自带序号；省略则保持原值，传 [] 表示清空' },
      expected: { type: 'string', description: '新预期结果，省略则保持原值；传空字符串表示清空' },
      sync_round_snapshot: {
        type: 'boolean',
        description: '是否同步当前轮次快照，默认 true；本轮已执行过该用例时必须传 false，否则工具会返回 sync_not_allowed',
      },
      expected_updated_at: { type: 'string', description: '可选的并发保护：用例当前的 updated_at，与库中不一致时拒绝写入（防止覆盖他人修改）' },
    },
    required: ['round_id', 'case_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少当前项目');
    const roundId = Number(input.round_id);
    const caseId = Number(input.case_id);
    if (!Number.isInteger(roundId) || roundId <= 0 || !Number.isInteger(caseId) || caseId <= 0) {
      return fail('轮次或用例 ID 非法');
    }
    if (input.sync_round_snapshot !== undefined && typeof input.sync_round_snapshot !== 'boolean') {
      return fail('sync_round_snapshot 必须是布尔值');
    }
    const round = await findRoundById(roundId);
    if (!round) return fail('轮次不存在');
    const version = await findVersionByIdSync(round.version_id);
    if (!version) return fail('轮次所属版本不存在');
    if (Number(version.project_id) !== pid) return fail('轮次不属于当前项目');
    if (!await hasPermissionAsync(ctx.userKey ?? 0, 'execution.write', pid)) return fail('没有执行维护权限');
    if (!await hasPermissionAsync(ctx.userKey ?? 0, 'case.write', pid)) return fail('没有用例维护权限');
    const existing = await loadCase(caseId);
    if (!existing || Number(existing.project_id) !== pid) return fail('用例不存在或不属于当前项目');
    if (!(await canEditCaseUser(aiActingUser(ctx), existing.author))) return fail('仅用例负责人或管理员可编辑该用例');

    // 服务按整行写入，未传字段必须用库中现值补齐，否则会被误清空
    const title = input.title !== undefined ? String(input.title) : String(existing.title || '');
    const precondition = input.precondition !== undefined ? String(input.precondition) : String(existing.precondition || '');
    const steps = input.steps !== undefined ? input.steps : storedSteps(existing);
    const expected = input.expected !== undefined ? String(input.expected) : String(existing.expected || '');
    const syncRoundSnapshot = input.sync_round_snapshot !== false;

    let result: Awaited<ReturnType<typeof maintainExecutionCase>>;
    try {
      result = await maintainExecutionCase(asyncDb, {
        roundId,
        caseId,
        title,
        precondition,
        steps,
        expected,
        syncRoundSnapshot,
        expectedUpdatedAt: input.expected_updated_at ? String(input.expected_updated_at) : null,
      });
    } catch (error: unknown) {
      if (!(error instanceof ExecutionCaseMaintenanceError)) throw error;
      const hint = error.code === 'sync_not_allowed'
        ? ' 如需只更新用例库（修改从下一轮生效），请传 sync_round_snapshot=false 重试。'
        : '';
      return {
        success: false,
        error: `${error.message}${hint}`,
        data: { code: error.code, ...error.details },
      };
    }

    const changes = toCaseFieldChanges(result.changes);
    const labels = changes.map((change) => change.label).join('、');
    if (changes.length) {
      await logCaseAction(
        caseId,
        aiActingUser(ctx),
        'execution_maintain',
        `AI 在执行中维护了 ${labels}${result.snapshot_synced ? '（同步本轮未执行快照）' : ''}`,
        changes
      );
    }
    logAudit(
      ctx.userId || 'ai-agent',
      'ai_execution_case_maintain',
      `case:${caseId}`,
      `在第 #${roundId} 轮执行中维护用例${labels ? `：${labels}` : '：同步轮次快照'}`
        + `${result.snapshot_synced ? '；已同步本轮未执行快照' : '；仅更新用例库'}`
    );
    scheduleProjectIndex(pid);
    return {
      success: true,
      data: {
        round_id: roundId,
        case_id: caseId,
        changes,
        snapshot_synced: result.snapshot_synced,
        snapshot_written: result.snapshot_written,
        executed_instances: result.executed_instances,
        records: result.records,
        updated_at: result.updated_at,
      },
    };
  },
};



/** 与 defects.ts 的 transitionPermission 一致：按目标状态判定所需权限键。 */
const addCaseCommentTool: AgentTool = {
  name: 'add_case_comment',
  description: '给用例添加留言/评论。会通知系统管理员与用例负责人（排除本人）。',
  inputSchema: {
    type: 'object',
    properties: {
      case_id: { type: 'integer', description: '用例 ID' },
      content: { type: 'string', description: '留言内容（最多 2000 字）' },
    },
    required: ['case_id', 'content'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const caseId = Number(input.case_id);
    const caseRow = await findActiveCaseById(caseId);
    if (!caseRow) return fail('用例不存在');
    const caseProjectId = Number(caseRow.project_id);
    if (!await hasPermissionAsync(ctx.userKey ?? 0, 'case.read', caseProjectId)) return fail('没有查看该用例的权限');
    const content = String(input.content || '').trim().slice(0, 2000);
    if (!content) return fail('留言内容不能为空');
    await insertCaseComment({ caseId, userId: ctx.userKey ?? null, userName: ctx.userId || 'AI Agent', content });
    // 与 cases.ts notifyCaseComment 同语义：管理员 + 系统管理员角色 + 用例负责人，排除本人
    const targetIds = new Set<number>();
    for (const row of await listAdminUserIds()) targetIds.add(Number(row.id));
    for (const row of await listSystemAdminUserIds()) targetIds.add(Number(row.id));
    const owner = String(caseRow.author || '').trim();
    if (owner) {
      for (const row of await listUserIdsByDisplayName(owner)) targetIds.add(Number(row.id));
    }
    if (ctx.userKey) targetIds.delete(Number(ctx.userKey));
    const preview = content.length > 160 ? `${content.slice(0, 160)}…` : content;
    // 留言通知走异步旁路：失败不影响留言落库与工具结果返回
    void createNotifications([...targetIds], {
      projectId: caseProjectId,
      caseId,
      type: 'case_comment',
      title: '用例有新留言',
      content: `${ctx.userId || 'AI Agent'}：${preview}`,
    }).catch(notifyFailureHandler('用例留言通知'));
    logAudit(ctx.userId || 'ai-agent', 'ai_case_comment', `case:${caseId}`, preview);
    return { success: true, data: { case_id: caseId, notified: targetIds.size, location: '用例库' } };
  },
};

const setCaseStatusTool: AgentTool = {
  name: 'set_case_status',
  description: '批量调整用例状态（启用 active / 草稿 draft / 已评审 reviewed / 停用 retired），最多 100 条。需要用例维护权限。',
  inputSchema: {
    type: 'object',
    properties: {
      case_ids: { type: 'array', items: { type: 'integer' }, description: '用例 ID 列表，最多 100 个' },
      status: { type: 'string', enum: ['draft', 'reviewed', 'active', 'retired'], description: '目标状态' },
    },
    required: ['case_ids', 'status'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const status = String(input.status || '');
    if (!['draft', 'reviewed', 'active', 'retired'].includes(status)) return fail('状态必须是 draft / reviewed / active / retired');
    const ids = [...new Set<number>((Array.isArray(input.case_ids) ? input.case_ids : []).map(Number).filter(Boolean))].slice(0, 100);
    if (!ids.length) return fail('缺少用例 ID 列表');
    const updated: number[] = [];
    const skipped: { case_id: number; error: string }[] = [];
    const affectedProjects = new Set<number>();
    const rows = new Map((await findCaseProjectsByIds(ids)).map((row) => [Number(row.id), row]));
    const allowedIds: number[] = [];
    for (const id of ids) {
      const row = rows.get(id);
      if (!row) {
        skipped.push({ case_id: id, error: '用例不存在' });
        continue;
      }
      if (!await hasPermissionAsync(ctx.userKey ?? 0, 'case.write', row.project_id)) {
        skipped.push({ case_id: id, error: '没有用例维护权限' });
        continue;
      }
      allowedIds.push(id);
      affectedProjects.add(Number(row.project_id));
      updated.push(id);
    }
    if (allowedIds.length) await updateCasesStatusByIds(allowedIds, status, now());
    for (const pid of affectedProjects) scheduleProjectIndex(pid);
    logAudit(ctx.userId || 'ai-agent', 'ai_case_bulk_status', `cases:${updated.length}`, `status=${status}`);
    if (!updated.length) return { success: false, error: `全部用例未更新，示例：${skipped[0]?.error || '未知原因'}` };
    return { success: true, data: { 更新: updated, 跳过: skipped } };
  },
};

const writeTools: AgentTool[] = [
  updateCaseTool,
  bulkUpdateCasesTool,
  maintainExecutionCaseTool,
  ...createCaseModuleTools({
    loadCase,
    resolveModule,
    mayWriteAiCase,
    refreshIdentifier,
    scheduleProjectIndex,
    logAudit: (user, action, target, detail) => logAudit(user, action, target, detail),
  }),
  ...defectWriteTools,
  addCaseCommentTool,
  setCaseStatusTool,
  ...executionRecordTools,
];

export function getWriteTools(): AgentTool[] {
  return writeTools;
}
