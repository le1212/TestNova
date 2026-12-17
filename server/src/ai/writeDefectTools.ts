/** Agent 缺陷写工具：创建/更新、评论、关注、合并与批量流转。 */
import { asyncDb } from '../db.js';
import type { AgentTool, ToolContext, ToolResult } from './types.js';
import { fail, PRIORITIES, projectId } from './toolHelpers.js';
import {
  addDefectComment,
  buildDefectSnapshot,
  caseExistsInProject,
  createDefect,
  DefectCommentError,
  execRecordExistsInProject,
  findDefectById,
  insertDefectCase,
  insertDefectExecRecord,
  insertDefectVersion,
  listDefectBatchStates,
  listDefectWatcherIds,
  insertWatcher,
  mergeDefectLinks,
  notifyUser,
  recordEvent,
  transitionDefect,
  versionExistsInProject,
} from '../modules/defects/index.js';
import { findActiveUserById } from '../modules/organizations/public.js';
import { aiActor } from './writeToolSupport.js';
import { logAudit } from '../modules/platform/public.js';
import { notifyFailureHandler } from '../modules/notifications/public.js';
import { hasPermissionAsync } from '../rbac.js';
import { RESOLUTION_TYPES } from '../defectStatuses.js';

const createDefectTool: AgentTool = {
  name: 'create_defect',
  description: '创建缺陷工单（可关联用例、执行记录、版本、需求）。仅在用户明确要求提交缺陷时使用。',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '缺陷标题' },
      description: { type: 'string', description: '缺陷描述（现象/步骤/期望）' },
      precondition: { type: 'string', description: '前置条件，可省略' },
      test_data: { type: 'string', description: '测试数据，可省略' },
      steps: { type: 'string', description: '复现步骤，多行文本（每行一步），可省略' },
      expected: { type: 'string', description: '预期结果，可省略' },
      actual: { type: 'string', description: '实际结果，可省略' },
      remark: { type: 'string', description: '备注，可省略' },
      module_id: { type: 'integer', description: '所属模块 ID，可省略' },
      severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
      priority: { type: 'string', enum: PRIORITIES },
      defect_type: { type: 'string', description: '缺陷类型，如 functional' },
      environment: { type: 'string', description: '发现环境，可省略' },
      assignee_user_id: { type: 'integer', description: '负责人用户 ID，可省略' },
      case_ids: { type: 'array', items: { type: 'integer' }, description: '关联用例 ID 列表' },
      exec_record_ids: { type: 'array', items: { type: 'integer' }, description: '关联执行记录 ID 列表' },
      version_ids: { type: 'array', items: { type: 'integer' }, description: '关联版本 ID 列表' },
      requirement_point_id: { type: 'integer', description: '关联需求点 ID，可省略' },
    },
    required: ['title'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少当前项目');
    if (!await hasPermissionAsync(ctx.userKey ?? 0, 'bug.create', pid)) return fail('没有创建缺陷的权限');
    try {
      const detail = await createDefect({ ...input, project_id: pid, snapshot: buildDefectSnapshot(input) }, aiActor(ctx) as any);
      return { success: true, data: { defect_id: detail.id, defect_no: detail.defect_no, location: '缺陷管理' } };
    } catch (error: any) {
      return fail(error?.message || '创建缺陷失败');
    }
  },
};

const updateDefectTool: AgentTool = {
  name: 'update_defect',
  description: '更新缺陷的字段（标题/描述/严重程度/优先级/环境/修复期限等）与关联（用例/版本/执行记录）；状态流转仍建议在缺陷管理界面操作，直接改状态会被工作流校验拦截。',
  inputSchema: {
    type: 'object',
    properties: {
      defect_id: { type: 'integer', description: '缺陷 ID' },
      title: { type: 'string' },
      description: { type: 'string' },
      severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
      priority: { type: 'string', enum: PRIORITIES },
      environment: { type: 'string' },
      target_fix_date: { type: 'string', description: '目标修复日期，格式 YYYY-MM-DD' },
      labels: { type: 'array', items: { type: 'string' } },
      status: { type: 'string', description: '目标状态；传入后会走缺陷工作流校验（节点负责人才能流转）' },
      transition_note: { type: 'string', description: '流转备注' },
      case_ids: { type: 'array', items: { type: 'integer' }, description: '追加关联用例 ID 列表（只增不改）' },
      version_ids: { type: 'array', items: { type: 'integer' }, description: '追加关联版本 ID 列表（只增不改）' },
      exec_record_ids: { type: 'array', items: { type: 'integer' }, description: '追加关联执行记录 ID 列表（只增不改）' },
    },
    required: ['defect_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const defectId = Number(input.defect_id);
    const current = await findDefectById(defectId);
    if (!current) return fail('缺陷不存在');
    if (!await hasPermissionAsync(ctx.userKey ?? 0, 'bug.edit', current.project_id)) return fail('没有更新缺陷的权限');
    try {
      const body = { ...input };
      if (!body.status) body.status = current.status;
      const detail = await transitionDefect(defectId, body, aiActor(ctx) as any);
      // 关联只增不改（与 createDefect 同一套链接表写入，重复 ID 自动忽略）
      const linked = { cases: 0, versions: 0, exec_records: 0 };
      const caseIds: number[] = Array.isArray(input.case_ids) ? input.case_ids.map(Number).filter(Boolean) : [];
      const versionIds: number[] = Array.isArray(input.version_ids) ? input.version_ids.map(Number).filter(Boolean) : [];
      const execIds: number[] = Array.isArray(input.exec_record_ids) ? input.exec_record_ids.map(Number).filter(Boolean) : [];
      if (caseIds.length) {
        for (const caseId of caseIds) {
          if (!await caseExistsInProject(caseId, current.project_id)) return fail(`关联用例 #${caseId} 不存在或不属于当前项目，本次关联未写入（其余字段已更新）`);
          linked.cases += await insertDefectCase(defectId, caseId, 'found_by');
        }
      }
      if (versionIds.length) {
        for (const versionId of versionIds) {
          if (!await versionExistsInProject(versionId, current.project_id)) return fail(`关联版本 #${versionId} 不存在或不属于当前项目，本次关联未写入（其余字段已更新）`);
          linked.versions += await insertDefectVersion(defectId, versionId);
        }
      }
      if (execIds.length) {
        for (const recordId of execIds) {
          if (!await execRecordExistsInProject(recordId, current.project_id)) return fail(`关联执行记录 #${recordId} 不存在或不属于当前项目，本次关联未写入（其余字段已更新）`);
          linked.exec_records += await insertDefectExecRecord(defectId, recordId);
        }
      }
      return { success: true, data: { defect_id: defectId, defect_no: detail?.defect_no || null, status: detail?.status || body.status, ...linked } };
    } catch (error: any) {
      return fail(error?.message || '缺陷更新失败');
    }
  },
};

function transitionPermission(status: string): string {
  if (status === 'resolved') return 'bug.resolve';
  if (status === 'closed') return 'bug.close';
  if (status === 'reopened') return 'bug.reopen';
  return 'bug.assign';
}

const addDefectCommentTool: AgentTool = {
  name: 'add_defect_comment',
  description: '给缺陷添加评论（支持 Markdown 与 @账号 提及）。会记录动态、通知被提及人与关注者。',
  inputSchema: {
    type: 'object',
    properties: {
      defect_id: { type: 'integer', description: '缺陷 ID' },
      content: { type: 'string', description: '评论内容，支持 Markdown，可用 @账号 提及他人' },
    },
    required: ['defect_id', 'content'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const defectId = Number(input.defect_id);
    const defect = await findDefectById(defectId);
    if (!defect) return fail('缺陷不存在');
    if (!await hasPermissionAsync(ctx.userKey ?? 0, 'bug.read', defect.project_id)) return fail('没有查看该缺陷的权限');
    // 与 REST POST /defects/:id/comments 共用同一服务：清洗、留痕、@提及与关注者通知口径单点维护
    try {
      await addDefectComment(defectId, { content: input.content }, { id: ctx.userKey, display_name: ctx.userId });
    } catch (error) {
      if (error instanceof DefectCommentError) return fail(error.message);
      throw error;
    }
    logAudit(ctx.userId || 'ai-agent', 'ai_defect_comment', `defect:${defectId}`, String(input.content || '').trim().slice(0, 80));
    return { success: true, data: { defect_id: defectId, defect_no: defect.defect_no, location: '缺陷管理' } };
  },
};

const addDefectWatcherTool: AgentTool = {
  name: 'add_defect_watcher',
  description: '让用户关注某个缺陷（省略 user_id 时添加自己）。添加他人需要缺陷分派权限，被添加人会收到通知。',
  inputSchema: {
    type: 'object',
    properties: {
      defect_id: { type: 'integer', description: '缺陷 ID' },
      user_id: { type: 'integer', description: '目标用户 ID，省略时关注人=当前用户' },
    },
    required: ['defect_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const defectId = Number(input.defect_id);
    const defect = await findDefectById(defectId);
    if (!defect) return fail('缺陷不存在');
    const targetId = input.user_id ? Number(input.user_id) : (ctx.userKey ?? null);
    if (!targetId) return fail('缺少目标用户');
    if (Number(targetId) !== Number(ctx.userKey) && !await hasPermissionAsync(ctx.userKey ?? 0, 'bug.assign', defect.project_id)) {
      return fail('添加他人关注需要缺陷分派权限（bug.assign）');
    }
    const user = await findActiveUserById(Number(targetId));
    if (!user) return fail('目标用户不存在或未启用');
    const watcherIds = new Set(await listDefectWatcherIds(defectId, -1));
    if (watcherIds.has(Number(targetId))) return { success: true, data: { defect_id: defectId, user_id: targetId, already_watching: true } };
    await insertWatcher(defectId, Number(targetId));
    if (Number(targetId) !== Number(ctx.userKey)) {
      // 关注通知是用户可见反馈，走异步旁路，失败不影响关注关系落库
      void notifyUser(Number(targetId), defect.project_id, defectId, 'watcher', '你开始关注一个缺陷', defect.defect_no || '').catch(notifyFailureHandler('关注通知'));
    }
    logAudit(ctx.userId || 'ai-agent', 'ai_defect_watcher_add', `defect:${defectId}`, `user:${targetId}`);
    return { success: true, data: { defect_id: defectId, user_id: targetId, user: user.display_name } };
  },
};

const mergeDefectTool: AgentTool = {
  name: 'merge_defect',
  description: '把重复缺陷合并进主缺陷：源缺陷的关联（用例/执行记录/版本/需求）并入主缺陷，源缺陷自动流转为「已解决-重复缺陷」。需要解决缺陷权限。',
  inputSchema: {
    type: 'object',
    properties: {
      defect_id: { type: 'integer', description: '要被合并的重复缺陷 ID' },
      target_defect_id: { type: 'integer', description: '主缺陷 ID（保留的那个）' },
      note: { type: 'string', description: '合并说明，可省略' },
    },
    required: ['defect_id', 'target_defect_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const sourceId = Number(input.defect_id);
    const targetId = Number(input.target_defect_id);
    if (!targetId || sourceId === targetId) return fail('请选择有效的主缺陷（不能合并自己）');
    const source = await findDefectById(sourceId);
    const target = await findDefectById(targetId);
    if (!source) return fail('缺陷不存在');
    if (!target) return fail('主缺陷不存在');
    if (source.project_id !== target.project_id) return fail('主缺陷必须与重复缺陷属于同一项目');
    if (!await hasPermissionAsync(ctx.userKey ?? 0, 'bug.resolve', source.project_id)) return fail('没有解决缺陷的权限（bug.resolve）');
    try {
      await asyncDb.tx(async () => {
        await mergeDefectLinks(sourceId, targetId);
      });
      // 流转走异步服务（自带工作流校验与通知），必须放在关联写入事务提交之后：
      // better-sqlite3 的嵌套事务与异步事务的 BEGIN 不能共存。
      await transitionDefect(sourceId, {
        status: 'resolved',
        resolution_type: 'duplicate',
        duplicate_of_defect_id: targetId,
        transition_note: String(input.note || `合并至 ${target.defect_no}`),
        verifier_user_id: source.verifier_user_id || ctx.userKey,
      }, aiActor(ctx) as any);
      await recordEvent(targetId, ctx.userKey, 'merge_received', null, { source_id: sourceId, source_no: source.defect_no });
      logAudit(ctx.userId || 'ai-agent', 'ai_defect_merge', `defect:${sourceId}`, `合并至 defect:${targetId}`);
      return { success: true, data: { merged_defect_id: sourceId, target_defect_id: targetId, source_status: 'resolved', location: '缺陷管理' } };
    } catch (error: any) {
      return fail(error?.message || '合并缺陷失败');
    }
  },
};

const batchTransitionDefectsTool: AgentTool = {
  name: 'batch_transition_defects',
  description: '批量流转缺陷状态（最多 50 个），逐个走工作流校验：某几个失败不影响其余。返回成功与失败清单。',
  inputSchema: {
    type: 'object',
    properties: {
      defect_ids: { type: 'array', items: { type: 'integer' }, description: '缺陷 ID 列表，最多 50 个' },
      status: { type: 'string', description: '目标状态（如 acknowledged / in_progress / resolved / closed / reopened）' },
      transition_note: { type: 'string', description: '流转备注；进入解决/关闭等节点时工作流可能必填' },
      resolution_type: { type: 'string', description: `解决方式，进入已解决时必填，可选：${RESOLUTION_TYPES.join(' / ')}` },
    },
    required: ['defect_ids', 'status'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const status = String(input.status || '');
    if (!status) return fail('缺少目标状态');
    const ids = [...new Set<number>((Array.isArray(input.defect_ids) ? input.defect_ids : []).map(Number).filter(Boolean))].slice(0, 50);
    if (!ids.length) return fail('缺少缺陷 ID 列表');
    if (input.resolution_type && !RESOLUTION_TYPES.includes(input.resolution_type)) {
      return fail(`解决方式必须是：${RESOLUTION_TYPES.join(' / ')}`);
    }
    const succeeded: number[] = [];
    const failed: { defect_id: number; error: string }[] = [];
    const states = new Map((await listDefectBatchStates(ids)).map((row) => [Number(row.id), row]));
    for (const id of ids) {
      const current = states.get(id);
      if (!current) {
        failed.push({ defect_id: id, error: '缺陷不存在' });
        continue;
      }
      const permission = transitionPermission(status);
      if (!await hasPermissionAsync(ctx.userKey ?? 0, permission, current.project_id)) {
        failed.push({ defect_id: id, error: `缺少权限 ${permission}` });
        continue;
      }
      if (status === 'resolved' && Number(current.assignee_user_id) !== Number(ctx.userKey) && !await hasPermissionAsync(ctx.userKey ?? 0, 'bug.assign', current.project_id)) {
        failed.push({ defect_id: id, error: '只有缺陷负责人或具备分派权限者可以标记解决' });
        continue;
      }
      try {
        const body: any = { status, transition_note: input.transition_note };
        if (input.resolution_type) body.resolution_type = input.resolution_type;
        await transitionDefect(id, body, aiActor(ctx) as any);
        succeeded.push(id);
      } catch (error: any) {
        failed.push({ defect_id: id, error: error?.message || '流转失败' });
      }
    }
    logAudit(ctx.userId || 'ai-agent', 'ai_defect_batch_transition', `defects:${ids.length}`, `status=${status} 成功 ${succeeded.length} 失败 ${failed.length}`);
    if (!succeeded.length) {
      return { success: false, error: `全部 ${ids.length} 个缺陷流转失败，示例：${failed[0]?.error || '未知原因'}` };
    }
    return { success: true, data: { 成功: succeeded, 失败: failed } };
  },
};

const defectWriteTools: AgentTool[] = [
  createDefectTool,
  updateDefectTool,
  addDefectCommentTool,
  addDefectWatcherTool,
  mergeDefectTool,
  batchTransitionDefectsTool,
];

export default defectWriteTools;
