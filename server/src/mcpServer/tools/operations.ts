/**
 * MCP 工具 · 运营动作域：轮次管理、报告生成、缺陷协作、批量用例治理、通知/原型/成员读取。
 *
 * 写操作全部复用共享服务（roundWrite / reportGenerate / defectComment / projectMember）与既有
 * 用例更新服务（updateCase partial），不复制第二套落库逻辑；读操作按项目守卫查询。
 */
import { registerMcpTool, READ_ONLY_ANNOTATIONS, WRITE_ANNOTATIONS, type McpToolContext, type McpToolDefinition } from '../registry.js';
import { asyncDb } from '../../db.js';
import { InlineAttachmentError, discardAttachmentFiles, persistInlineAttachment } from '../../http/attachmentUpload.js';
import type { JsonObject } from '../../ai/types.js';
import { guardProjectAccess, actorOf, toolJson, normalizePaging, assertActiveRole } from '../shared.js';
import { McpToolError } from '../errors.js';
import { updateRound, RoundWriteError } from '../../modules/execution/public.js';
import { generateReport, ReportGenerateError } from '../../services/reportGenerate.js';
import { addDefectComment, COMMENT_ATTACHMENT_LIMIT, DefectCommentError, findDefectById, findDefectProjectId, transitionDefect } from '../../modules/defects/index.js';
import { ProjectMemberError } from '../../services/projectMember.js';
import { setMemberRoles } from '../../services/projects.js';
import { bulkUpdateCases, canEditCaseUser, CaseUpdateError, updateCase } from '../../modules/cases/index.js';
import { findRoundById } from '../../modules/execution/index.js';
import { findModuleInProject } from '../../modules/modtree/public.js';
import { listProjectMemberRoles } from '../../modules/projects/index.js';
import { findVersionProjectId } from '../../modules/versions/index.js';
import {
  listAutomationRunsForMcp,
  listCaseMoveRows,
  listNotificationsForMcp,
  listPrototypesForMcp,
} from '../../repositories/mcpTools.js';

/**
 * 附件二选一：已上传附件原样透传；内联 base64 由服务端落盘成真实附件（MCP 没有 multipart 通道）。
 * 落盘发生在评论校验之前：超限必须在写盘前拒绝，写入成功但评论失败的由调用方按 created 回滚删除。
 */
function materializeCommentAttachments(input: unknown, created: string[]): unknown {
  if (!Array.isArray(input)) return input;
  if (input.length > COMMENT_ATTACHMENT_LIMIT) {
    throw new McpToolError(`单条评论最多 ${COMMENT_ATTACHMENT_LIMIT} 个附件`);
  }
  return input.map((item) => {
    if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).content_base64 === 'string') {
      const file = persistInlineAttachment(item as { name?: unknown; mime?: unknown; content_base64?: unknown });
      created.push(file.stored_name);
      return file;
    }
    return item;
  });
}

const operationTools: McpToolDefinition[] = [
  {
    name: 'bulk_update_cases',
    description: '对同一项目内多条已有用例应用相同字段补丁（最多 100 条），支持标题、编号、优先级、类型、状态、前置、步骤、预期、标签、负责人、模块、需求点、涉及端、测试数据与备注。省略字段不变；任一用例无权限或参数不合法时整批拒绝。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        case_ids: { type: 'array', items: { type: 'integer' }, description: '同一项目内要修改的用例 ID，最多 100 条' },
        patch: {
          type: 'object',
          description: '所有用例共用的字段补丁；省略不修改，数组字段整体替换，空数组表示清空',
          properties: {
            title: { type: 'string' }, external_id: { type: 'string' },
            priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
            type: { type: 'string', enum: ['功能', '接口', '性能', '兼容', '安全'] },
            status: { type: 'string', enum: ['draft', 'reviewed', 'active', 'retired'] },
            precondition: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } },
            expected: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, author: { type: 'string' },
            module_id: { type: 'integer' }, requirement_point_id: { type: 'integer' },
            endpoint_ids: { type: 'array', items: { type: 'integer' } }, test_data: { type: 'string' }, remark: { type: 'string' },
          },
        },
      },
      required: ['case_ids', 'patch'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '批量修改用例');
      const caseIds = Array.isArray(input.case_ids) ? input.case_ids.map(Number) : [];
      let result: Awaited<ReturnType<typeof bulkUpdateCases>>;
      try {
        result = await bulkUpdateCases(ctx.database, caseIds, (input.patch && typeof input.patch === 'object' && !Array.isArray(input.patch) ? input.patch : {}) as JsonObject, actorOf(ctx) as any);
      } catch (error) {
        if (error instanceof CaseUpdateError) throw new McpToolError(error.message);
        throw error;
      }
      ctx.audit('mcp_cases_bulk_update', `批量修改 ${result.updated.length} 条用例（共 ${result.changes} 处字段变更）`);
      return { content: [{ type: 'text', text: toolJson(result) }] };
    },
  },
  {
    name: 'update_round',
    description: '更新执行轮次：计划字段（阶段/目标/时间盒/准出准则）与状态（running/closed）。关闭时执行准出门禁：未达标必须提供 exception_reason 才能强制关闭。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        round_id: { type: 'number', description: '轮次 ID' },
        status: { type: 'string', enum: ['running', 'closed'], description: '轮次状态' },
        phase_type: { type: 'string', enum: ['smoke', 'functional', 'regression', 'acceptance'], description: '阶段类型' },
        goal: { type: 'string', description: '轮次目标' },
        start_at: { type: 'string', description: '计划开始（YYYY-MM-DD）' },
        end_at: { type: 'string', description: '计划结束（YYYY-MM-DD）' },
        exit_criteria: { type: 'string', description: '准出准则 JSON（如 {"min_exec_rate":100,"max_open_p0":0}）' },
        exception_reason: { type: 'string', description: '未达准出准则时的强制关闭豁免原因' },
      },
      required: ['round_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const roundId = Number(input.round_id);
      const round = await findRoundById(roundId, ctx.database);
      if (!round) throw new McpToolError('轮次不存在');
      const version = await findVersionProjectId(Number(round.version_id), ctx.database);
      await guardProjectAccess(ctx, version?.project_id as number, 'execution.write');
      const { round_id: _ignored, ...patch } = input;
      try {
        const result = await updateRound(asyncDb, roundId, patch, actorOf(ctx));
        ctx.audit('mcp_round_update', `更新轮次 #${roundId}${patch.status ? `（状态 ${patch.status}）` : ''}`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof RoundWriteError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'generate_report',
    description: '按版本/轮次生成测试报告（同版本同轮次重复生成会覆盖）：默认统计模板；ai=true 启用 AI 叙事增强（失败自动回退模板）。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        version_id: { type: 'number', description: '版本 ID' },
        round_id: { type: 'number', description: '轮次 ID（可选，不传则为版本级报告）' },
        ai: { type: 'boolean', description: '是否启用 AI 叙事增强' },
      },
      required: ['project_id', 'version_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '生成报告');
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'report.write');
      try {
        const result = await generateReport(ctx.database, input, actorOf(ctx));
        ctx.audit('mcp_report_generate', `生成报告 #${result.id}${result.updated ? '（覆盖）' : ''}`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof ReportGenerateError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'add_defect_comment',
    description: '给缺陷添加评论：支持 @用户名 提及通知与附件（最多 10 个）；关注者会收到通知。附件二选一：已上传附件对象（含 stored_name），或内联 name+mime+content_base64 由服务端落盘；不接受本地文件路径。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        defect_id: { type: 'number', description: '缺陷 ID' },
        content: { type: 'string', description: '评论内容（必填）' },
        attachments: {
          type: 'array',
          description: '附件数组（可选，最多 10 个）',
          maxItems: COMMENT_ATTACHMENT_LIMIT,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '文件名（含扩展名）' },
              stored_name: { type: 'string', description: '已上传附件的服务端存储名（上传接口返回）' },
              size: { type: 'number', description: '文件字节数' },
              mime: { type: 'string', description: 'MIME 类型' },
              content_base64: { type: 'string', description: '内联文件内容（base64 或 data URL），单文件 ≤20MB；给出后服务端落盘并生成 stored_name' },
            },
          },
        },
      },
      required: ['defect_id', 'content'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '缺陷评论');
      const defectId = Number(input.defect_id);
      const defectProjectId = await findDefectProjectId(defectId, ctx.database);
      if (!defectProjectId) throw new McpToolError('缺陷不存在');
      await guardProjectAccess(ctx, defectProjectId, 'bug.read');
      const created: string[] = [];
      try {
        const attachments = materializeCommentAttachments(input.attachments, created);
        const detail = await addDefectComment(defectId, { content: input.content, attachments }, actorOf(ctx), ctx.database);
        ctx.audit('mcp_defect_comment', `缺陷 #${defectId} 新增评论`);
        return { content: [{ type: 'text', text: toolJson({ ok: true, comment_count: Array.isArray(detail?.comments) ? detail.comments.length : undefined }) }] };
      } catch (error) {
        // 评论校验/落库失败时删除本轮刚写入的内联附件，避免留下无法被任何评论引用的孤儿文件
        discardAttachmentFiles(created);
        if (error instanceof DefectCommentError || error instanceof InlineAttachmentError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'assign_defect',
    description: '指派缺陷：设置负责人/验证人/优先级/目标修复日期/标签（不改变状态）；需要 bug.assign 权限。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        defect_id: { type: 'number', description: '缺陷 ID' },
        assignee_user_id: { type: 'number', description: '负责人用户 ID' },
        verifier_user_id: { type: 'number', description: '验证人用户 ID' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '优先级' },
        target_fix_date: { type: 'string', description: '目标修复日期（YYYY-MM-DD）' },
        labels: { type: 'array', items: { type: 'string' }, description: '标签' },
      },
      required: ['defect_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const defectId = Number(input.defect_id);
      const current = await findDefectById(defectId, ctx.database);
      if (!current) throw new McpToolError('缺陷不存在');
      await guardProjectAccess(ctx, current.project_id, 'bug.assign');
      const { defect_id: _ignored, ...patch } = input;
      try {
        const result = await transitionDefect(defectId, { ...patch, status: current.status } as any, actorOf(ctx) as any);
        ctx.audit('mcp_defect_assign', `指派/更新缺陷 #${defectId}`);
        return { content: [{ type: 'text', text: toolJson({ ok: true, id: result?.id ?? defectId }) }] };
      } catch (error) {
        throw new McpToolError(error instanceof Error ? error.message : '缺陷指派失败');
      }
    },
  },
  {
    name: 'move_cases_to_module',
    description: '批量移动用例到指定模块（module_id=0 表示移到未分类）；逐条走用例更新服务（编号维护与操作留痕一致）。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        case_ids: { type: 'array', items: { type: 'integer' }, description: '用例 ID 列表（1-200 条）' },
        module_id: { type: 'number', description: '目标模块 ID（0 = 未分类；需属于用例所在项目）' },
      },
      required: ['case_ids', 'module_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '批量移动用例');
      const caseIds = [...new Set((Array.isArray(input.case_ids) ? input.case_ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
      if (!caseIds.length) throw new McpToolError('case_ids 不能为空');
      if (caseIds.length > 200) throw new McpToolError('单次最多移动 200 条用例');
      const moduleId = Number(input.module_id) || 0;
      const rows = await listCaseMoveRows(caseIds, ctx.database);
      if (rows.length !== caseIds.length) throw new McpToolError('存在不存在或已删除的用例');
      const projectIds = [...new Set(rows.map((row) => Number(row.project_id)))];
      if (projectIds.length > 1) throw new McpToolError('批量移动仅支持同一项目的用例');
      const projectId = projectIds[0];
      await guardProjectAccess(ctx, projectId, 'case.write');
      // 编辑权预检：任一用例不可编辑则整批拒绝，避免部分移动后中途失败
      const actor = actorOf(ctx) as any;
      const notEditable: any[] = [];
      for (const row of rows as any[]) {
        if (!(await canEditCaseUser(actor, row.author))) notEditable.push(row);
      }
      if (notEditable.length) throw new McpToolError('仅用例负责人或管理员可以移动用例，存在无权限的用例：' + notEditable.map((row) => '#' + row.id).join('、'));
      if (moduleId && !(await findModuleInProject(moduleId, projectId, ctx.database))) {
        throw new McpToolError('目标模块不存在或不属于该项目');
      }
      let moved = 0;
      for (const row of rows) {
        // 过渡期：同 write.ts，包装 ctx 注入的同步连接。
        await updateCase(asyncDb, Number(row.id), { module_id: moduleId || null }, actor, { partial: true });
        moved += 1;
      }
      ctx.audit('mcp_cases_move_module', `批量移动 ${moved} 条用例到模块 ${moduleId || '未分类'}（项目 ${projectId}）`);
      return { content: [{ type: 'text', text: toolJson({ moved, module_id: moduleId || null }) }] };
    },
  },
  {
    name: 'list_automation_runs',
    description: '查询自动化场景运行记录（最近 50 次）：状态、触发方式、通过/失败/错误计数与耗时区间。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'number', description: '项目 ID' } },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'case.read');
      const rows = await listAutomationRunsForMcp(projectId, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: rows.length, runs: rows }) }] };
    },
  },
  {
    name: 'list_notifications',
    description: '读取当前账号的通知（按时间倒序，默认 20 条）：类型、标题、内容、已读状态与关联项目/缺陷。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 20，最大 50' },
        unread_only: { type: 'boolean', description: '只看未读' },
      },
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const { page, pageSize } = normalizePaging(input);
      const result = await listNotificationsForMcp(ctx.userId, input.unread_only === true, pageSize, (page - 1) * pageSize, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: result.total, page, page_size: pageSize, notifications: result.rows }) }] };
    },
  },
  {
    name: 'list_prototypes',
    description: '列出项目的原型（含版本标签、状态与画板数），用于 UI 测试设计与端形态核对。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'number', description: '项目 ID' } },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'project.read');
      const rows = await listPrototypesForMcp(projectId, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: rows.length, prototypes: rows }) }] };
    },
  },
  {
    name: 'list_project_members',
    description: '读取项目成员及角色（需要成员管理权限）：用于规划指派与权限核对。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'number', description: '项目 ID' } },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'project.member.manage');
      const rows = await listProjectMemberRoles(projectId, ctx.database);
      const byUser = new Map<number, any>();
      for (const row of rows) {
        let entry = byUser.get(Number(row.user_id));
        if (!entry) {
          entry = { user_id: row.user_id, username: row.username, display_name: row.display_name, status: row.status, roles: [] };
          byUser.set(Number(row.user_id), entry);
        }
        entry.roles.push({ code: row.role_code, name: row.role_name });
      }
      return { content: [{ type: 'text', text: toolJson({ total: byUser.size, members: [...byUser.values()] }) }] };
    },
  },
  {
    name: 'set_project_member',
    description: '设置项目成员的角色（整组覆盖写）：仅项目经理或系统管理员可用；新成员会收到站内通知。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        user_id: { type: 'number', description: '用户 ID' },
        role_codes: { type: 'array', items: { type: 'string' }, description: '项目角色 code 列表（至少一个）' },
      },
      required: ['project_id', 'user_id', 'role_codes'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '成员管理');
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'project.member.manage');
      try {
        const result = await setMemberRoles(actorOf(ctx), projectId, { user_id: Number(input.user_id), role_codes: Array.isArray(input.role_codes) ? input.role_codes : [] });
        ctx.audit('mcp_project_member_set', `设置项目 ${projectId} 成员 ${input.user_id} 的角色`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof ProjectMemberError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
];

for (const tool of operationTools) registerMcpTool(tool);
