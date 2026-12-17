/**
 * MCP 工具 · 低风险写入层：创建项目 / 创建用例 / 更新用例 / 创建缺陷 / 缺陷流转 / 创建执行轮次。
 *
 * 纪律：
 * - 落库全部复用既有服务与路由层函数（createProject/updateCase/createDefect/transitionDefect/
 *   createRoundFromVersion），不复制第二套事务、diff 留痕与通知逻辑；
 * - 权限走与 REST 同码的权限门禁（case.write / bug.create / execution.write，项目创建按登录角色）；
 * - 写前查重（用例标题查重走 caseReuse 共享服务）、写后审计走 ctx.audit；
 * - 删除/合并/批量流转/自动化执行等破坏性操作**有意不暴露**：MCP 协议无交互审批通道。
 */
import { asyncDb } from '../../db.js';
import { normalizeExpectedForImport } from '../../ai/caseExpectation.js';
import { scheduleProjectIndex } from '../../ai/rag.js';
import { assignGeneratedCaseIdentifier, findTitleDuplicateHit, replaceCaseEndpoints } from '../../modules/cases/public.js';
import { createProject } from '../../services/projectCreate.js';
import { CaseImportError, CaseUpdateError, countEnabledEndpoints, findActiveCaseById, importAiCases, splitSteps, splitTags, updateCase } from '../../modules/cases/index.js';
import { buildDefectSnapshot, createDefect, findDefectById, statusLabel, transitionDefect } from '../../modules/defects/index.js';
import { BackfillDraftError, createBackfillDraft, findRoundById, findRunningVersionRound } from '../../modules/execution/index.js';
import { findModuleInProject } from '../../modules/modtree/public.js';
import { findRequirementPointsInProject, findRequirementProjectId } from '../../modules/requirements/public.js';
import { findVersionByIdSync, findVersionProjectId } from '../../modules/versions/index.js';
import { countCasesInProjectForMcp, insertCaseForMcp } from '../../repositories/mcpTools.js';
import { DEFECT_STATUS_FLOW } from '../../defectStatuses.js';
import { createRoundFromVersion, parseRoundPlanFields } from '../../modules/execution/public.js';
import { saveTestPointsForRequirement, TestPointSaveError } from '../../services/testPointSave.js';
import { auditWrite } from './auditWrite.js';
import { apiWriteTools } from './writeApi.js';
import { registerMcpTool, WRITE_ANNOTATIONS, type McpToolContext, type McpToolDefinition } from '../registry.js';
import type { JsonObject } from '../../ai/types.js';
import { guardProjectAccess, guardResourceProject, parseIdList, toolJson, actorOf, assertActiveRole } from '../shared.js';
import { McpToolError } from '../errors.js';

const CASE_TYPES = ['功能', '接口', '性能', '兼容', '安全'];

const writeTools: McpToolDefinition[] = [
  {
    name: 'create_case',
    description: '创建一条测试用例。标题必填；可选关联模块、需求点、涉及端、步骤与预期。落库前自动做标题查重（命中重复时拒绝，返回既有用例 id）。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        title: { type: 'string', description: '用例标题' },
        module_id: { type: 'number', description: '模块 ID（可选）' },
        requirement_point_id: { type: 'number', description: '需求点 ID（可选）' },
        endpoint_ids: { type: 'string', description: '涉及端 ID，逗号分隔（可选）' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '优先级，默认 P2' },
        type: { type: 'string', enum: ['功能', '接口', '性能', '兼容', '安全'], description: '用例类型' },
        status: { type: 'string', enum: ['active', 'draft', 'reviewed'], description: '状态，默认 active（生效）' },
        precondition: { type: 'string', description: '前置条件' },
        steps: { type: 'string', description: '测试步骤，多行文本（每行一步）' },
        expected: { type: 'string', description: '预期结果' },
        tags: { type: 'string', description: '标签，逗号分隔' },
      },
      required: ['project_id', 'title'],
    },
    call: async (input, ctx) => {
      const projectId = Number(input.project_id);
      const title = String(input.title || '').trim();
      if (!title) {
        throw new McpToolError('用例标题不能为空');
      }
      await guardProjectAccess(ctx, projectId, 'case.write');
      // 模块/需求点/端归属校验：一律必须属于当前项目（防跨项目外键，与 REST 创建同口径）
      const moduleId = input.module_id ? Number(input.module_id) : null;
      if (moduleId && !(await findModuleInProject(moduleId, projectId, ctx.database))) {
        throw new McpToolError('模块不存在或不属于当前项目');
      }
      const requirementPointId = input.requirement_point_id ? Number(input.requirement_point_id) : null;
      if (requirementPointId) {
        const belongs = await findRequirementPointsInProject([requirementPointId], projectId, ctx.database);
        if (!belongs.length) {
          throw new McpToolError('需求点不存在或不属于当前项目');
        }
      }
      // 标题查重：命中即拒绝并回显既有用例，让调用方决定跳转或改名（与前端保存前查重同一服务）
      const duplicate = await findTitleDuplicateHit(projectId, title);
      if (duplicate) {
        throw new McpToolError(`已存在同名用例：${duplicate.title}（id=${duplicate.id ?? '未知'}，external_id=${duplicate.external_id ?? '未知'}），请改用更新或换标题`);
      }
      const status = ['active', 'draft', 'reviewed'].includes(String(input.status)) ? String(input.status) : 'active';
      const type = input.type && CASE_TYPES.includes(String(input.type)) ? String(input.type) : '功能';
      const stepsText = String(input.steps || '').trim();
      const endpointIds = parseIdList(input.endpoint_ids, 'endpoint_ids') || [];
      if (endpointIds.length) {
        const validCount = await countEnabledEndpoints(endpointIds, projectId, ctx.database);
        if (validCount !== endpointIds.length) {
          throw new McpToolError('存在无效或已停用的涉及端 ID');
        }
      }
      const authorName = ctx.userName || '';
      const stepsLines = stepsText ? stepsText.split(/\r?\n/).filter(Boolean) : [];
      const caseId = await asyncDb.tx(async (tx) => {
        const caseId = await insertCaseForMcp({
          projectId,
          moduleId,
          requirementPointId,
          title,
          priority: ['P0', 'P1', 'P2', 'P3'].includes(String(input.priority)) ? String(input.priority) : 'P2',
          type,
          tags: JSON.stringify(splitTags(input.tags ?? [])),
          precondition: input.precondition ? String(input.precondition) : '',
          steps: JSON.stringify(splitSteps(stepsLines)),
          // 预期按「步骤N预期：」分组落库，与导入管线同一规范化
          expected: normalizeExpectedForImport(input.expected ? String(input.expected) : '', stepsLines),
          author: authorName,
          authorUserId: ctx.userId,
          status,
        }, tx);
        if (endpointIds.length) await replaceCaseEndpoints(caseId, endpointIds, tx);
        return caseId;
      });
      const externalId = assignGeneratedCaseIdentifier(projectId, moduleId, caseId);
      scheduleProjectIndex(projectId);
      await auditWrite(ctx, 'mcp_case_create', `case:${caseId}`, `MCP 创建用例「${title}」`);
      return { content: [{ type: 'text', text: toolJson({ id: caseId, external_id: externalId, status }) }] };
    },
  },
  {
    name: 'create_defect',
    description: '创建一条缺陷。标题必填；结构化证据（前置条件/测试数据/复现步骤/预期结果/实际结果/备注）与关联用例、版本、需求点、指派人均可选。复用系统缺陷创建管线（编号生成、节点记录、通知、审计全部继承）。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        title: { type: 'string', description: '缺陷标题' },
        description: { type: 'string', description: '缺陷描述（支持 Markdown）' },
        precondition: { type: 'string', description: '前置条件（可选）' },
        test_data: { type: 'string', description: '测试数据（可选）' },
        steps: { type: 'string', description: '复现步骤，多行文本（每行一步，可选）' },
        expected: { type: 'string', description: '预期结果（可选）' },
        actual: { type: 'string', description: '实际结果（可选）' },
        remark: { type: 'string', description: '备注（可选）' },
        environment: { type: 'string', description: '发现环境地址（可选，如 https://xxx）' },
        module_id: { type: 'number', description: '所属模块 ID（可选，必须属于当前项目）' },
        severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'], description: '严重度，默认 medium' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '优先级，默认 P2' },
        defect_type: { type: 'string', description: '缺陷类型（functional/ui/performance/security/compatibility/data/other）' },
        assignee_user_id: { type: 'number', description: '指派人用户 ID（可选）' },
        case_ids: { type: 'string', description: '关联用例 ID，逗号分隔（必须属于当前项目）' },
        version_id: { type: 'number', description: '发现版本 ID（可选）' },
        requirement_point_id: { type: 'number', description: '关联需求点 ID（可选）' },
        target_fix_date: { type: 'string', description: '目标修复日期 YYYY-MM-DD（可选）' },
      },
      required: ['project_id', 'title'],
    },
    call: async (input, ctx) => {
      const projectId = Number(input.project_id);
      if (!String(input.title || '').trim()) {
        throw new McpToolError('缺陷标题不能为空');
      }
      await guardProjectAccess(ctx, projectId, 'bug.create');
      const moduleId = input.module_id ? Number(input.module_id) : null;
      if (moduleId && !(await findModuleInProject(moduleId, projectId, ctx.database))) {
        throw new McpToolError('模块不存在或不属于当前项目');
      }
      const payload: JsonObject & { case_ids?: number[]; version_ids?: number[] } = {
        project_id: projectId,
        title: String(input.title).trim(),
        description: input.description ? String(input.description) : '',
        severity: input.severity ? String(input.severity) : 'medium',
        priority: input.priority ? String(input.priority) : 'P2',
        defect_type: input.defect_type ? String(input.defect_type) : 'functional',
        assignee_user_id: input.assignee_user_id ? Number(input.assignee_user_id) : null,
        found_in_version_id: input.version_id ? Number(input.version_id) : null,
        requirement_point_id: input.requirement_point_id ? Number(input.requirement_point_id) : null,
        target_fix_date: input.target_fix_date ? String(input.target_fix_date) : null,
        source: 'manual',
        snapshot: buildDefectSnapshot(input),
      };
      const caseIds = parseIdList(input.case_ids, 'case_ids');
      if (caseIds?.length) {
        // 归属预检：createDefect 内部也会校验，这里提前给出与其它工具一致的错误语义
        const validCount = await countCasesInProjectForMcp(caseIds, projectId, ctx.database);
        if (validCount !== caseIds.length) {
          throw new McpToolError('存在不属于当前项目或已删除的关联用例');
        }
        payload.case_ids = caseIds;
      }
      if (payload.found_in_version_id) {
        const versionProjectId = await findVersionProjectId(Number(payload.found_in_version_id), ctx.database);
        if (!versionProjectId || Number(versionProjectId.project_id) !== projectId) {
          throw new McpToolError('发现版本不属于当前项目');
        }
        payload.version_ids = [Number(payload.found_in_version_id)];
      }
      let detail: any;
      try {
        detail = await createDefect(payload as any, actorOf(ctx));
      } catch (error) {
        throw new McpToolError(error instanceof Error ? error.message : '创建缺陷失败');
      }
      await auditWrite(ctx, 'mcp_defect_create', `defect:${detail?.id ?? '?'}`, `MCP 创建缺陷「${payload.title}」`);
      return { content: [{ type: 'text', text: toolJson({ id: detail?.id, defect_no: detail?.defect_no, status: detail?.status }) }] };
    },
  },
  {
    name: 'transition_defect',
    description: '流转缺陷状态。目标状态必须符合系统流转图（new→acknowledged→in_progress→resolved→pending_verification→closed 等）；节点负责人校验与备注必填规则全部继承服务端。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        defect_id: { type: 'number', description: '缺陷 ID' },
        status: { type: 'string', description: '目标状态（new/acknowledged/in_progress/deferred/resolved/pending_verification/closed/reopened）' },
        transition_note: { type: 'string', description: '流转备注（部分状态必填，服务端校验）' },
        verification_note: { type: 'string', description: '验证备注（关闭时必填，服务端校验）' },
        assignee_user_id: { type: 'number', description: '下一节点负责人（进入非关闭状态时必填）' },
        resolution: { type: 'string', description: '解决说明' },
        resolution_type: { type: 'string', description: '解决类型（fixed/duplicate/invalid/delayed/by_design 等）' },
        expected_updated_at: { type: 'string', description: '乐观锁：创建后查询到的 updated_at，防止覆盖他人修改（推荐传入）' },
      },
      required: ['defect_id', 'status'],
    },
    call: async (input, ctx) => {
      const defectId = Number(input.defect_id);
      const nextStatus = String(input.status || '');
      const current = await findDefectById(defectId, ctx.database);
      if (!current) throw new McpToolError('缺陷不存在');
      await guardResourceProject(ctx, current.project_id, 'bug.read', '缺陷');
      // 流转合法性前置提示：非法目标直接给出可走状态，不浪费服务端一次 409
      const allowed = DEFECT_STATUS_FLOW[String(current.status)] || [];
      if (!allowed.includes(nextStatus)) {
        throw new McpToolError(`状态 ${statusLabel(current.status)} 只能流转到：${allowed.map(statusLabel).join('、')}`);
      }
      // 节点权限与 REST 同口径：处理中节点需要 bug.write 之外的流转资格由服务端按负责人判定，
      // 这里只做 bug.read + 项目归属（transitionDefect 内部会校验节点负责人）。
      const body = {
        status: nextStatus,
        transition_note: input.transition_note ? String(input.transition_note) : undefined,
        verification_note: input.verification_note ? String(input.verification_note) : undefined,
        assignee_user_id: input.assignee_user_id !== undefined && input.assignee_user_id !== null ? Number(input.assignee_user_id) : undefined,
        resolution: input.resolution !== undefined && input.resolution !== null ? String(input.resolution) : undefined,
        resolution_type: input.resolution_type !== undefined && input.resolution_type !== null ? String(input.resolution_type) : undefined,
        expected_updated_at: input.expected_updated_at ? String(input.expected_updated_at) : undefined,
      };
      let detail: any;
      try {
        detail = await transitionDefect(defectId, body as any, actorOf(ctx));
      } catch (error) {
        throw new McpToolError(error instanceof Error ? error.message : '缺陷流转失败');
      }
      await auditWrite(ctx, 'mcp_defect_transition', `defect:${defectId}`, `MCP 流转缺陷 ${current.status} → ${nextStatus}`);
      return { content: [{ type: 'text', text: toolJson({ id: detail?.id, defect_no: detail?.defect_no, status: detail?.status }) }] };
    },
  },
  {
    name: 'create_round',
    description: '为版本创建执行轮次（默认覆盖版本全部用例，可用 case_ids 冻结子集）。同一版本同时只允许一个进行中的全量轮次。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        version_id: { type: 'number', description: '版本 ID' },
        name: { type: 'string', description: '轮次名称（如：第一轮功能测试）' },
        case_ids: { type: 'string', description: '用例 ID 子集，逗号分隔（不传 = 版本用例集全量）' },
        phase_type: { type: 'string', enum: ['smoke', 'functional', 'regression', 'acceptance'], description: '阶段类型' },
        goal: { type: 'string', description: '轮次目标' },
        start_at: { type: 'string', description: '计划开始 YYYY-MM-DD' },
        end_at: { type: 'string', description: '计划结束 YYYY-MM-DD' },
      },
      required: ['version_id', 'name'],
    },
    call: async (input, ctx) => {
      const versionId = Number(input.version_id);
      const name = String(input.name || '').trim();
      if (!name) {
        throw new McpToolError('轮次名称不能为空');
      }
      const version = await findVersionByIdSync(versionId, ctx.database);
      if (!version) {
        throw new McpToolError('版本不存在');
      }
      await guardProjectAccess(ctx, Number(version.project_id), 'execution.write');
      const running = await findRunningVersionRound(versionId, ctx.database);
      if (running) {
        throw new McpToolError(`该版本已有进行中的执行轮次（id=${running.id}），请先完成或改用子集轮次`);
      }
      const onlyCaseIds = parseIdList(input.case_ids, 'case_ids');
      const plan = parseRoundPlanFields({
        phase_type: input.phase_type ? String(input.phase_type) : undefined,
        goal: input.goal ? String(input.goal) : undefined,
        start_at: input.start_at ? String(input.start_at) : undefined,
        end_at: input.end_at ? String(input.end_at) : undefined,
      });
      let result: { id: number; case_count: number };
      try {
        result = await createRoundFromVersion(versionId, name, ctx.userName || '', [], onlyCaseIds, plan);
      } catch (error) {
        throw new McpToolError(error instanceof Error ? error.message : '创建执行轮次失败');
      }
      await auditWrite(ctx, 'mcp_round_create', `round:${result.id}`, `MCP 创建轮次「${name}」（${result.case_count} 条用例）`);
      return { content: [{ type: 'text', text: toolJson({ id: result.id, case_count: result.case_count }) }] };
    },
  },
  {
    name: 'create_project',
    description: '创建测试项目：自动初始化五个默认被测端与公共业务域，创建者获得项目「全部权限」角色。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '项目名称' },
        code: { type: 'string', description: '项目编码（可选，留空按名称生成）' },
        description: { type: 'string', description: '项目描述（可选）' },
      },
      required: ['name'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '创建项目');
      const name = String(input.name || '').trim();
      if (!name) {
        throw new McpToolError('项目名称不能为空');
      }
      let result: { id: number; code: string };
      try {
        result = await createProject({ name, code: input.code ? String(input.code) : null, description: input.description ? String(input.description) : null }, actorOf(ctx));
      } catch (error) {
        throw new McpToolError(error instanceof Error ? error.message : '创建项目失败');
      }
      await auditWrite(ctx, 'mcp_project_create', `project:${result.id}`, `MCP 创建项目「${name}」（${result.code}）`);
      return { content: [{ type: 'text', text: toolJson({ id: result.id, name, code: result.code }) }] };
    },
  },
  {
    name: 'update_case',
    description: '更新用例字段（部分更新：只改传入的字段，其余保持不变）。仅用例负责人或项目管理员可编辑；每次变更写入操作留痕。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        case_id: { type: 'number', description: '用例 ID' },
        title: { type: 'string', description: '用例标题' },
        external_id: { type: 'string', description: '用例编号' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '优先级' },
        type: { type: 'string', enum: ['功能', '接口', '性能', '兼容', '安全'], description: '用例类型' },
        status: { type: 'string', enum: ['active', 'draft', 'reviewed', 'retired'], description: '状态' },
        precondition: { type: 'string', description: '前置条件' },
        steps: { type: 'string', description: '测试步骤，多行文本（每行一步）' },
        expected: { type: 'string', description: '预期结果' },
        tags: { type: 'string', description: '标签，逗号分隔' },
        author: { type: 'string', description: '负责人显示名' },
        module_id: { type: 'number', description: '所属模块 ID' },
        requirement_point_id: { type: 'number', description: '关联需求点 ID' },
        endpoint_ids: { type: 'array', items: { type: 'number' }, description: '涉及端 ID 列表（传空数组=清空）' },
        test_data: { type: 'string', description: '测试数据' },
        remark: { type: 'string', description: '备注' },
      },
      required: ['case_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const caseId = Number(input.case_id);
      if (!Number.isInteger(caseId) || caseId <= 0) {
        throw new McpToolError('缺少有效的用例 ID');
      }
      const raw: JsonObject = {};
      for (const key of ['title', 'external_id', 'priority', 'type', 'status', 'precondition', 'expected', 'author', 'module_id', 'requirement_point_id']) {
        if (input[key] !== undefined && input[key] !== null) raw[key] = input[key];
      }
      if (input.steps !== undefined && input.steps !== null) {
        raw.steps = String(input.steps).split(/\r?\n/).filter(Boolean);
      }
      if (input.tags !== undefined && input.tags !== null) {
        raw.tags = String(input.tags);
      }
      if (Array.isArray(input.endpoint_ids)) {
        raw.endpoint_ids = input.endpoint_ids.map(Number);
      }
      if (input.test_data !== undefined || input.remark !== undefined) {
        // custom 里的 test_data/remark 与既有值合并，避免只改一个时清掉另一个
        const row = await findActiveCaseById(caseId, ctx.database);
        let existingCustom: JsonObject = {};
        try {
          const parsed = JSON.parse(String(row?.custom || '{}'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existingCustom = parsed;
        } catch {}
        raw.custom = {
          ...existingCustom,
          ...(input.test_data !== undefined ? { test_data: String(input.test_data) } : {}),
          ...(input.remark !== undefined ? { remark: String(input.remark) } : {}),
        };
      }
      if (!Object.keys(raw).length) {
        throw new McpToolError('没有需要更新的字段');
      }
      let changes: number;
      try {
        // 过渡期：MCP 上下文注入的是同步连接，包装成异步接口（updateCase 内部无事务）。
        changes = (await updateCase(asyncDb, caseId, raw, actorOf(ctx) as never, { partial: true })).changes;
      } catch (error) {
        if (error instanceof CaseUpdateError) {
          if (error.code === 'not_found') throw new McpToolError('用例不存在或无权访问');
          if (error.code === 'permission') throw new McpToolError('缺少权限：case.write');
          throw new McpToolError(error.message);
        }
        throw error;
      }
      await auditWrite(ctx, 'mcp_case_update', `case:${caseId}`, `MCP 更新用例，变更 ${changes} 处`);
      return { content: [{ type: 'text', text: toolJson({ id: caseId, changes }) }] };
    },
  },
  {
    name: 'propose_execution_backfill',
    description: '仅用于「没有实际执行动作、纯凭分析推断」的执行判定：落待审核草稿，执行页人工确认后才写入执行记录。必须附判定理由，且 evidence 不得含实测产物（command_output/api_response/screenshot/log_excerpt）——只要真的跑过用例并拿到实测结果，一律改用 record_execution 直接落库，不要走审核。执行记录本身支持重跑与改判，失败重跑即可。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        round_id: { type: 'number', description: '轮次 ID' },
        case_id: { type: 'number', description: '用例 ID' },
        endpoint_id: { type: 'number', description: '端 ID（不传 = 用例仅一个执行实例时自动采用；分端用例必须显式指定）' },
        result: { type: 'string', enum: ['passed', 'failed', 'blocked', 'skipped'], description: '提议的执行判定' },
        reason: { type: 'string', description: '判定理由（必填）：为什么得出该结论，人工审核时依据' },
        evidence: {
          type: 'array',
          description: '推断依据列表（如引用的历史执行记录 ID、需求原文摘录）。仅供人工审核参考；若含实测产物（type 为 command_output/api_response/screenshot/log_excerpt）服务端会拒绝，请改用 record_execution。',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', description: '依据类型；实测产物类型会被拒绝' },
              content: { type: 'string', description: '依据内容' },
            },
          },
        },
      },
      required: ['round_id', 'case_id', 'result', 'reason'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const roundId = Number(input.round_id);
      const round = await findRoundById(roundId, ctx.database);
      if (!round) {
        throw new McpToolError('轮次不存在');
      }
      const version = await findVersionProjectId(Number(round.version_id), ctx.database);
      await guardProjectAccess(ctx, version?.project_id as number, 'execution.write');
      let outcome: { id: number; updated: boolean };
      try {
        outcome = await createBackfillDraft(
          asyncDb,
          {
            round_id: roundId,
            case_id: Number(input.case_id),
            result: String(input.result),
            reason: String(input.reason),
            ...(input.endpoint_id !== undefined ? { endpoint_id: Number(input.endpoint_id) } : {}),
            ...(input.evidence !== undefined ? { evidence: input.evidence } : {}),
            mcp_client: ctx.mcpClient,
          },
          { id: ctx.userId },
        );
      } catch (error) {
        if (error instanceof BackfillDraftError) {
          throw new McpToolError(error.message);
        }
        throw error;
      }
      await auditWrite(ctx, 'mcp_backfill_propose', `draft:${outcome.id}`, `MCP 提议执行回填（${input.result}）${outcome.updated ? '：更新已有草稿' : ''}`);
      return {
        content: [{
          type: 'text',
          text: toolJson({
            draft_id: outcome.id,
            updated: outcome.updated,
            status: 'pending',
            message: `草稿已${outcome.updated ? '更新' : '创建'}，等待执行页人工确认；确认前不会写入任何执行数据`,
          }),
        }],
      };
    },
  },
  {
    name: 'save_test_points',
    description: '保存测试点（AI 提取结果落库）：默认 append 只新增、按标题去重跳过；replace 为工作台全量语义（会删除列表外的既有测试点），仅在明确需要整体覆盖时使用。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        requirement_id: { type: 'number', description: '需求文档 ID' },
        mode: { type: 'string', enum: ['append', 'replace'], description: '保存模式：append（默认，只新增）或 replace（全量覆盖，删除列表外条目）' },
        points: {
          type: 'array',
          description: '测试点列表，每项字段：title（必填）、category、priority、technique、precondition、method、test_data、expected、source_excerpt、source_ref、detail、requirement_point_id、prototype_board_id',
          items: { type: 'object' },
        },
      },
      required: ['requirement_id', 'points'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '保存测试点');
      const requirementId = Number(input.requirement_id);
      const requirement = await findRequirementProjectId(requirementId, ctx.database);
      if (!requirement) {
        throw new McpToolError('需求文档不存在');
      }
      await guardProjectAccess(ctx, Number(requirement.project_id), 'story.read');
      const points = Array.isArray(input.points) ? input.points : [];
      try {
        const result = await saveTestPointsForRequirement(asyncDb, {
          project_id: Number(requirement.project_id),
          requirement_id: requirementId,
          points,
          mode: input.mode === 'replace' ? 'replace' : 'append',
        });
        await auditWrite(ctx, 'mcp_test_points_save', `requirement:${requirementId}`, `MCP 保存测试点：新增 ${result.inserted} 条，跳过 ${result.skipped} 条（${input.mode === 'replace' ? '全量覆盖' : '追加'}）`);
        return { content: [{ type: 'text', text: toolJson({ count: result.count, inserted: result.inserted, skipped: result.skipped, mode: input.mode === 'replace' ? 'replace' : 'append' }) }] };
      } catch (error) {
        if (error instanceof TestPointSaveError) {
          throw new McpToolError(error.message);
        }
        throw error;
      }
    },
  },
  {
    name: 'import_generated_cases',
    description: '导入 AI 生成的用例草稿（与网页批量生成导入同一管线）：自动归属模块/涉及端、关联需求点与测试点、生成用例编号；带生成任务时校验归属并消费任务防重复导入。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        generation_task_id: { type: 'number', description: '生成任务 ID（整批统一溯源；每条用例也可单独携带 generation_task_id）' },
        module_id: { type: 'number', description: '统一指定模块（优先级最高，不传则按归属链自动推导）' },
        endpoint_ids: { type: 'array', items: { type: 'integer' }, description: '统一指定涉及端（不传则按需求点端继承或用例自带的 endpoint_ids 推导）' },
        cases: {
          type: 'array',
          description: '用例列表，每项字段：title（必填）、steps（数组）、expected、precondition、priority、type、tags、requirement_point_id、test_point_id、test_point_index、scenario_id、module_id、endpoint_ids',
          items: { type: 'object' },
        },
      },
      required: ['project_id', 'cases'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'case.import');
      const cases = Array.isArray(input.cases) ? input.cases : [];
      try {
        const result = await importAiCases(
          ctx.database,
          { ...input, project_id: projectId },
          { ...actorOf(ctx), role: String(ctx.userRole || 'member') },
        );
        await auditWrite(ctx, 'mcp_cases_import', `project:${projectId}`, `MCP 导入 AI 生成用例 ${result.inserted} 条（生成任务关联 ${result.generation_linked} 条，测试点关联 ${result.test_points_linked} 条）`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof CaseImportError) {
          throw new McpToolError(error.message);
        }
        throw error;
      }
    },
  },

  ...apiWriteTools,
];

for (const tool of writeTools) registerMcpTool(tool);
