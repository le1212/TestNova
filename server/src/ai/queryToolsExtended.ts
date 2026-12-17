/** 内置查询工具（扩展对象与执行证据）：重复检查、迭代/开发任务、通知、接口测试、自动化与工具结果回读。 */
import { getAiProjectStats, listAiCaseComments, listAiDuplicateCaseGroups, listAiDuplicateCaseRows, searchAiDuplicateDefects } from '../modules/ai/index.js';
import { findActiveCaseById } from '../modules/cases/index.js';
import { findVersionByIdSync, listCaseSummariesByIds, listVersionCaseIds } from '../modules/versions/index.js';
import { listIterationRows, listDevTaskRows } from '../modules/collaboration/public.js';
import { findDefectInProject, listDefectTemplates, listDefectWatchers, statusLabel } from '../modules/defects/index.js';
import { searchAutomationAssetsForMcp } from '../repositories/mcpTools.js';
import { listTestPoints } from '../modules/requirements/public.js';
import { findRequirementPointAccess, listRequirementPointComments } from '../modules/requirements/index.js';
import { listApiTestCaseRows } from '../modules/apitest/index.js';
import { countNotifications, listNotificationRows, loadNotificationPreferencesAsync } from '../modules/notifications/public.js';
import { isValidHandle, loadToolResult, READ_WINDOW_CHARS, searchToolResult } from './toolResultStore.js';
import type { AgentTool, ToolResult, ToolContext } from './types.js';

import { fail, projectId } from './queryToolsCore.js';

export const listIterationsTool: AgentTool = {
  name: 'list_iterations',
  description: '列出当前项目的研发迭代（名称、状态、起止日期、负责人）。',
  inputSchema: { type: 'object', properties: {} },
  isReadOnly: () => true,
  async call(_input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const rows = (await listIterationRows(pid)).slice(0, 20);
    return {
      success: true,
      data: rows.map((i) => ({
        迭代ID: i.id,
        名称: i.name,
        状态: i.status,
        开始日期: i.start_date || null,
        结束日期: i.end_date || null,
        负责人: i.owner_name || null,
      })),
    };
  },
};

export const listDevTasksTool: AgentTool = {
  name: 'list_dev_tasks',
  description: '查询研发协作任务列表：可按迭代、状态、负责人、关键词过滤，返回标题、类型、优先级、状态、负责人、关联缺陷。',
  inputSchema: {
    type: 'object',
    properties: {
      迭代ID: { type: 'integer', description: '按迭代过滤（来自 list_iterations）' },
      状态: { type: 'string', description: '按状态过滤，如 todo / doing / done' },
      负责人ID: { type: 'integer', description: '按负责人用户 ID 过滤' },
      关键词: { type: 'string', description: '在任务标题中模糊匹配' },
      条数上限: { type: 'integer', description: '返回条数上限，默认 20，最大 50' },
    },
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const limit = Math.min(50, Math.max(1, Number(input['条数上限']) || 20));
    const iterationId = input['迭代ID'] ? Number(input['迭代ID']) : null;
    const status = input['状态'] ? String(input['状态']) : '';
    const assigneeId = input['负责人ID'] ? Number(input['负责人ID']) : null;
    const keyword = String(input['关键词'] || '').trim();
    const rows = (await listDevTaskRows(pid))
      .filter((row) => !iterationId || Number(row.iteration_id) === iterationId)
      .filter((row) => !status || row.status === status)
      .filter((row) => !assigneeId || Number(row.assignee_user_id) === assigneeId)
      .filter((row) => !keyword || String(row.title || '').includes(keyword))
      .slice(0, limit);
    return {
      success: true,
      data: rows.map((t) => ({
        任务ID: t.id,
        标题: t.title,
        类型: t.task_type,
        优先级: t.priority,
        状态: t.status,
        负责人: t.assignee_name || null,
        迭代: t.iteration_name || null,
        关联缺陷: t.defect_no || null,
        预估工时: t.estimate_hours ?? null,
        更新时间: t.updated_at,
      })),
    };
  },
};

export const listDefectTemplatesTool: AgentTool = {
  name: 'list_defect_templates',
  description: '列出当前项目的缺陷模板（名称、类型、预置字段）。创建缺陷时参考模板字段。',
  inputSchema: { type: 'object', properties: {} },
  isReadOnly: () => true,
  async call(_input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const rows = (await listDefectTemplates(pid)).sort((a, b) => Number(a.id) - Number(b.id));
    return {
      success: true,
      data: rows.map((t) => {
        let fields: unknown = t.fields;
        try { fields = JSON.parse(t.fields); } catch {}
        return { 模板ID: t.id, 名称: t.name, 缺陷类型: t.defect_type || null, 预置字段: fields };
      }),
    };
  },
};

export const getDefectWatchersTool: AgentTool = {
  name: 'get_defect_watchers',
  description: '查看某个缺陷的关注人列表。',
  inputSchema: { type: 'object', properties: { 缺陷ID: { type: 'integer', description: '缺陷 ID' } }, required: ['缺陷ID'] },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const defectId = Number(input['缺陷ID']);
    const defect = await findDefectInProject(defectId, pid);
    if (!defect) return fail(`未找到缺陷 #${defectId}`);
    const rows = await listDefectWatchers(defectId);
    return { success: true, data: { 缺陷ID: defectId, 关注人: rows.map((w) => ({ 姓名: w.display_name || '未知', 账号: w.username || null, 关注时间: w.created_at })) } };
  },
};

export const findDuplicateDefectsTool: AgentTool = {
  name: 'find_duplicate_defects',
  description: '按关键词在当前项目查找疑似重复的缺陷（标题/描述模糊匹配）。提交新缺陷前用本工具查重。',
  inputSchema: {
    type: 'object',
    properties: {
      关键词: { type: 'string', description: '缺陷核心现象关键词，至少 2 个字符' },
      排除缺陷ID: { type: 'integer', description: '排除指定缺陷（如正在编辑的缺陷本身）' },
    },
    required: ['关键词'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const keyword = String(input['关键词'] || '').trim();
    if (keyword.length < 2) return fail('关键词至少 2 个字符');
    const rows = await searchAiDuplicateDefects(pid, keyword, input['排除缺陷ID'] ? Number(input['排除缺陷ID']) : null);
    return {
      success: true,
      data: rows.map((d) => ({ 编号: d.id, 缺陷编号: d.defect_no, 标题: d.title, 状态: statusLabel(d.status), 严重程度: d.severity, 更新时间: d.updated_at })),
    };
  },
};

export const findDuplicateCasesTool: AgentTool = {
  name: 'find_duplicate_cases',
  description: '检测当前项目中标题完全相同的重复用例分组。用例设计/批量导入前用本工具排查重复。',
  inputSchema: { type: 'object', properties: {} },
  isReadOnly: () => true,
  async call(_input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const groups = await listAiDuplicateCaseGroups(pid);
    return {
      success: true,
      data: {
        重复分组数: groups.length,
        分组: await Promise.all(groups.map(async (g) => ({
          标题: g.title,
          数量: g.n,
          用例: (await listAiDuplicateCaseRows(pid, g.title)).map((c) => ({
            用例ID: c.id,
            外部编号: c.external_id || null,
            模块: c.module_name || null,
            优先级: c.priority,
            状态: c.status,
            更新时间: c.updated_at,
          })),
        }))),
      },
    };
  },
};

export const listNotificationsTool: AgentTool = {
  name: 'list_notifications',
  description: '查看当前用户自己的站内通知（缺陷提醒、评论、提及等），可只看未读。仅能查看本人通知。',
  inputSchema: {
    type: 'object',
    properties: {
      仅未读: { type: 'boolean', description: 'true 时只返回未读通知' },
      条数上限: { type: 'integer', description: '返回条数上限，默认 20，最大 50' },
    },
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const uid = ctx.userKey ? Number(ctx.userKey) : null;
    if (!uid) return fail('缺少用户上下文');
    const limit = Math.min(50, Math.max(1, Number(input['条数上限']) || 20));
    const preferences = await loadNotificationPreferencesAsync(uid);
    const preferenceValues = {
      mutedTypes: preferences.muted_types,
      mutedProjectIds: preferences.muted_project_ids,
    };
    const rows = await listNotificationRows(
      { userId: uid, category: input['仅未读'] === true ? 'unread' : 'all', keyword: '', ...preferenceValues },
      { page: 1, pageSize: limit, beforeId: null },
    );
    const unread = await countNotifications(
      { userId: uid, category: 'unread', keyword: '', ...preferenceValues },
    );
    return {
      success: true,
      data: {
        未读总数: unread,
        通知: rows.map((n) => ({
          通知ID: n.id,
          类型: n.type,
          标题: n.title,
          内容: n.content || '',
          关联缺陷: n.defect_no || null,
          时间: n.created_at,
          已读: n.read_at !== null,
        })),
      },
    };
  },
};

export const diffVersionCasesTool: AgentTool = {
  name: 'diff_version_cases',
  description: '对比两个版本的用例集差异：目标版本相对对比版本新增了哪些用例、少了哪些用例。调整版本用例集前评估影响时使用。',
  inputSchema: {
    type: 'object',
    properties: {
      版本ID: { type: 'integer', description: '目标版本 ID' },
      对比版本ID: { type: 'integer', description: '用来对比的另一版本 ID' },
    },
    required: ['版本ID', '对比版本ID'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const targetId = Number(input['版本ID']);
    const fromId = Number(input['对比版本ID']);
    for (const [label, id] of [['版本', targetId], ['对比版本', fromId]] as const) {
      const v = await findVersionByIdSync(id);
      if (!v || Number(v.project_id) !== pid) return fail(`未找到${label} #${id}`);
    }
    const load = async (versionId: number) => new Set(await listVersionCaseIds(versionId));
    const targetSet = await load(targetId);
    const fromSet = await load(fromId);
    const describe = async (ids: number[]) => {
      if (!ids.length) return [];
      return (await listCaseSummariesByIds(ids)).map((c) => ({ 用例ID: c.id, 标题: c.title, 优先级: c.priority, 状态: c.status, 模块: c.module_name || null }));
    };
    const added = [...targetSet].filter((id) => !fromSet.has(id));
    const removed = [...fromSet].filter((id) => !targetSet.has(id));
    // 差异可能上百条：明细只回传前 50 条，其余用计数概括，避免结果过长
    const MAX_DIFF_ROWS = 50;
    return {
      success: true,
      data: {
        新增用例数: added.length,
        移除用例数: removed.length,
        新增用例: await describe(added.slice(0, MAX_DIFF_ROWS)),
        新增明细已省略: Math.max(0, added.length - MAX_DIFF_ROWS),
        移除用例: await describe(removed.slice(0, MAX_DIFF_ROWS)),
        移除明细已省略: Math.max(0, removed.length - MAX_DIFF_ROWS),
      },
    };
  },
};

export const queryApiCasesTool: AgentTool = {
  name: 'query_api_cases',
  description: '查询接口测试用例库（请求名、方法、URL、断言数）。可按关键词匹配名称/URL。',
  inputSchema: {
    type: 'object',
    properties: {
      关键词: { type: 'string', description: '在接口名称、URL 中模糊匹配' },
      条数上限: { type: 'integer', description: '返回条数上限，默认 20，最大 50' },
    },
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const limit = Math.min(50, Math.max(1, Number(input['条数上限']) || 20));
    const rows = (await listApiTestCaseRows(pid, String(input['关键词'] || '').trim())).slice(0, limit);
    return {
      success: true,
      data: rows.map((c) => {
        let assertions: unknown = [];
        try { assertions = JSON.parse(c.assertions || '[]'); } catch {}
        return {
          接口用例ID: c.id,
          名称: c.name,
          方法: c.method,
          URL: c.url,
          说明: c.description || '',
          断言数: Array.isArray(assertions) ? assertions.length : 0,
          更新时间: c.updated_at,
        };
      }),
    };
  },
};

export const queryAutomationScenariosTool: AgentTool = {
  name: 'query_automation_scenarios',
  description: '查询自动化测试场景库（步骤编排/Playwright 脚本/接口流程）：名称、格式、状态、最新版本号。可按格式与关键词过滤。',
  inputSchema: {
    type: 'object',
    properties: {
      格式: { type: 'string', enum: ['steps', 'script', 'api'], description: '按场景格式过滤' },
      关键词: { type: 'string', description: '在场景名称中模糊匹配' },
      条数上限: { type: 'integer', description: '返回条数上限，默认 20，最大 50' },
    },
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const limit = Math.min(50, Math.max(1, Number(input['条数上限']) || 20));
    const { rows } = await searchAutomationAssetsForMcp({
      projectId: pid,
      keyword: String(input['关键词'] || '').trim() || undefined,
      format: input['格式'] ? String(input['格式']) : undefined,
      limit,
      offset: 0,
    });
    return {
      success: true,
      data: rows.map((s) => ({
        场景ID: s.id,
        名称: s.name,
        格式: s.format,
        状态: s.status,
        最新版本号: s.current_version ?? null,
        更新时间: s.updated_at,
      })),
    };
  },
};

export const listTestPointsTool: AgentTool = {
  name: 'list_test_points',
  description: '列出当前项目的测试点定义（可按需求文档/关键词过滤，分页返回）：标题、分类、说明、来源。全量核对时用 条数上限+偏移 翻页。',
  inputSchema: {
    type: 'object',
    properties: {
      需求文档ID: { type: 'integer', description: '按需求文档 ID 过滤，可省略' },
      关键词: { type: 'string', description: '按标题/说明模糊过滤，可省略' },
      条数上限: { type: 'integer', description: '返回条数，默认 50，最大 200' },
      偏移: { type: 'integer', description: '跳过条数，配合条数上限翻页，默认 0' },
    },
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const keyword = String(input['关键词'] || '').trim().toLowerCase();
    const limit = Math.min(200, Math.max(1, Number(input['条数上限']) || 50));
    const offset = Math.max(0, Number(input['偏移']) || 0);
    const allRows = await listTestPoints({
      projectId: pid,
      requirementId: input['需求文档ID'] ? Number(input['需求文档ID']) : undefined,
    });
    const filtered = keyword
      ? allRows.filter((row) => String(row.title || '').toLowerCase().includes(keyword) || String(row.detail || '').toLowerCase().includes(keyword))
      : allRows;
    const total = filtered.length;
    const rows = filtered.slice(offset, offset + limit);
    const DETAIL_CLIP = 200;
    return {
      success: true,
      data: {
        符合条件总数: total,
        本页条数: rows.length,
        偏移: offset,
        还有更多: offset + rows.length < total,
        测试点: rows.map((p) => ({
          测试点ID: p.id,
          需求文档ID: p.requirement_id || null,
          标题: p.title,
          分类: p.category || null,
          说明: p.detail && p.detail.length > DETAIL_CLIP ? p.detail.slice(0, DETAIL_CLIP) + '…' : (p.detail || ''),
          来源: p.source,
        })),
      },
    };
  },
};

export const listRequirementPointCommentsTool: AgentTool = {
  name: 'list_requirement_point_comments',
  description: '查看某个需求点的讨论评论列表（默认最近 50 条，可调 条数上限）。',
  inputSchema: {
    type: 'object',
    properties: {
      需求点ID: { type: 'integer', description: '需求点 ID（来自 list_requirement_points）' },
      条数上限: { type: 'integer', description: '返回条数，默认 50，最大 200' },
    },
    required: ['需求点ID'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const pointId = Number(input['需求点ID']);
    const point = await findRequirementPointAccess(pointId);
    if (!point || Number(point.project_id) !== pid) return fail(`未找到需求点 #${pointId}`);
    const limit = Math.min(200, Math.max(1, Number(input['条数上限']) || 50));
    const allComments = await listRequirementPointComments(pointId);
    const total = allComments.length;
    const rows = allComments.slice(-limit).reverse();
    return { success: true, data: { 需求点ID: pointId, 评论总数: total, 本页条数: rows.length, 评论: rows.map((c) => ({ 用户: c.author || '未知', 时间: c.created_at, 内容: c.content })) } };
  },
};

/** 超长工具结果的补读工具：与 toolResultStore 的句柄落盘配套（agent.ts shapeToolOutputForModel） */
export const readToolResultTool: AgentTool = {
  name: 'read_tool_result',
  description: '分段读取此前因过长而落盘的工具结果（工具返回「句柄」时使用）。可按 偏移+字符数 顺序读取，或传 关键词 直接定位相关片段。',
  inputSchema: {
    type: 'object',
    properties: {
      句柄: { type: 'string', description: '工具结果句柄（来自结果中的「句柄」字段）' },
      偏移: { type: 'integer', description: '起始字符偏移，默认 0；传了关键词时忽略' },
      字符数: { type: 'integer', description: '本次读取的字符数，默认与最大 6000' },
      关键词: { type: 'string', description: '在落盘结果中检索关键词，返回最多 8 处命中及前后文' },
    },
    required: ['句柄'],
  },
  isReadOnly: () => true,
  call(input: any): ToolResult {
    const handle = String(input['句柄'] || '');
    if (!isValidHandle(handle)) return fail('句柄格式不合法');
    const record = loadToolResult(handle);
    if (!record) return fail('句柄不存在或已过期（落盘结果保留 24 小时），请重新发起原查询');
    const output = record.output;
    const keyword = String(input['关键词'] || '').trim();
    if (keyword) {
      const hits = searchToolResult(output, keyword);
      return {
        success: true,
        data: {
          句柄: handle,
          来源工具: record.tool,
          总字符数: output.length,
          关键词: keyword,
          命中数: hits.length,
          命中: hits.map((h) => ({ 位置: h.position, 上下文: h.context })),
          说明: hits.length >= 8 ? '已返回前 8 处命中，可换更精确的关键词继续' : hits.length ? '已返回全部命中' : '未命中，请换关键词，或用 偏移+字符数 分段读取',
        },
      };
    }
    const offset = Math.max(0, Number(input['偏移']) || 0);
    const chars = Math.min(READ_WINDOW_CHARS, Math.max(1, Number(input['字符数']) || READ_WINDOW_CHARS));
    const content = output.slice(offset, offset + chars);
    return {
      success: true,
      data: {
        句柄: handle,
        来源工具: record.tool,
        总字符数: output.length,
        起始偏移: offset,
        返回字符数: content.length,
        是否到末尾: offset + content.length >= output.length,
        内容: content,
      },
    };
  },
};


export const getCaseCommentsTool: AgentTool = {
  name: 'get_case_comments',
  description: '查看某个用例的留言/评论列表（默认最近 50 条，可调 条数上限）。用例详情请用 get_case_detail。',
  inputSchema: {
    type: 'object',
    properties: {
      用例ID: { type: 'integer', description: '用例 ID' },
      条数上限: { type: 'integer', description: '返回条数，默认 50，最大 200' },
    },
    required: ['用例ID'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const caseId = Number(input['用例ID']);
    const row = await findActiveCaseById(caseId);
    if (!row || Number(row.project_id) !== pid) return fail(`未找到用例 #${caseId}`);
    const limit = Math.min(200, Math.max(1, Number(input['条数上限']) || 50));
    const { total, rows } = await listAiCaseComments(caseId, limit);
    return { success: true, data: { 用例ID: caseId, 评论总数: total, 本页条数: rows.length, 评论: rows.map((c) => ({ 用户: c.user_name || '未知', 时间: c.created_at, 内容: c.content })) } };
  },
};

export const getProjectStatsTool: AgentTool = {
  name: 'get_project_stats',
  description: '获取当前项目的聚合统计：执行结果分布（passed/failed/blocked/skipped）、各模块通过情况、缺陷状态与严重程度分布、版本与进行中轮次数量。回答项目整体质量状况类问题时使用。',
  inputSchema: { type: 'object', properties: {} },
  isReadOnly: () => true,
  async call(_input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const stats = await getAiProjectStats(pid);
    const byResult = stats.byResult;
    const byModule = stats.byModule;
    const toCounts = (rows: any[]) => Object.fromEntries(rows.map((r) => [r.key, r.n]));
    const defectByStatus = stats.defectByStatus;
    const defectBySeverity = stats.defectBySeverity;
    const scale = stats.scale;
    return {
      success: true,
      data: {
        执行统计: {
          各结果: toCounts(byResult),
          各模块: byModule.map((m) => ({ 模块: m.module_name, 已执行: m.total, 通过: m.passed || 0, 失败: m.failed || 0 })),
        },
        缺陷统计: {
          各状态: Object.fromEntries(Object.entries(toCounts(defectByStatus)).map(([k, n]) => [statusLabel(k), n])),
          各严重程度: toCounts(defectBySeverity),
        },
        规模: { 版本数: scale.versions, 进行中轮次: scale.running_rounds, 用例数: scale.cases },
      },
    };
  },
};


/* ---------- 内置工具：用例库 / 执行记录 / 版本统计 ---------- */
