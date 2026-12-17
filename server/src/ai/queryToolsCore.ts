/** 内置查询工具（核心对象）：用例、执行记录、版本、缺陷、报告与需求点查询。 */
import { resolveModuleIds } from './toolModuleResolve.js';
import { getAiDefectRelations, listAiExecRecords, listAiRequirementPoints, listAiRoundExecRows, listAiRoundExecStats, queryAiCasePage, searchAiDefects } from '../modules/ai/index.js';
import { findActiveCaseById, listCaseTagRows } from '../modules/cases/index.js';
import { findVersionByIdSync, listVersionSummaries } from '../modules/versions/index.js';
import { findReportDetail, listReports } from '../repositories/reports.js';
import { countVersionCases, listVersionRounds } from '../modules/execution/index.js';
import { findRoundById } from '../modules/projects/index.js';
import { statusLabel } from '../modules/defects/index.js';
import { findDefectDetailRow, getProjectContext } from '../repositories/mcpTools.js';
import { findProjectRequirementRaw } from '../modules/requirements/public.js';
import { caseEndpointIds, endpointNamesByIds, endpointNamesByCaseIds, resolveEndpointTerms } from '../modules/cases/public.js';
import type { AgentTool, ToolResult, ToolContext } from './types.js';

export const queryCasesTool: AgentTool = {
  name: 'query_cases',
  description:
    '查询用例库中的测试用例列表。可按关键字、优先级、类型、标签、状态、模块、适用端过滤；未分类=true 只查模块为空的用例，未指定端=true 只查未标注适用端的用例；结果带总数，超过上限时只返回最新的一部分。用于回答用例覆盖情况、查找具体用例等问题。',
  inputSchema: {
    type: 'object',
    properties: {
      关键字: { type: 'string', description: '标题关键字，模糊匹配' },
      优先级: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '优先级' },
      类型: { type: 'string', description: '用例类型（功能/接口/性能/兼容/安全）' },
      标签: { type: 'string', description: '标签，精确匹配' },
      状态: { type: 'string', description: '用例状态（draft/active/deprecated 等）' },
      模块: { type: 'string', description: '模块名称或路径（自动包含子模块），如「门店端」或「门店端 / 员工管理」；不知道模块 ID 时用这个' },
      模块ID: { type: 'integer', description: '模块 ID' },
      未分类: { type: 'boolean', description: '为 true 时只查所属模块为空的用例（未分类）' },
      涉及端: { type: 'array', items: { type: 'string' }, description: '按适用端筛选（满足任一端即命中），元素为端名称、标识或端 ID（来自 get_project_context），如 ["小程序端"]' },
      未指定端: { type: 'boolean', description: '为 true 时只查未标注适用端的用例（不分端）' },
      条数上限: { type: 'integer', description: '返回条数上限，默认 20，最大 50' },
    },
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const projectId = ctx.projectId;
    if (!projectId) return { success: false, error: '缺少项目上下文' };
    let moduleIds: number[] | undefined;
    if (input['模块']) {
      const resolved = await resolveModuleIds(Number(projectId), String(input['模块']));
      if (!resolved.ids.length) {
        return { success: false, error: `未找到模块「${input['模块']}」。当前项目顶层模块：${resolved.paths.slice(0, 20).join('、')}` };
      }
      moduleIds = resolved.ids;
    }
    let endpointIds: number[] | undefined;
    if (input['涉及端']) {
      const resolved = await resolveEndpointTerms(Number(projectId), input['涉及端']);
      if (!resolved.ok) return { success: false, error: resolved.error };
      if (!resolved.ids.length) return { success: false, error: '涉及端筛选条件为空：请传入端名称、标识或端 ID' };
      endpointIds = resolved.ids;
    }
    const limit = Math.min(50, Math.max(1, Number(input['条数上限']) || 20));
    const { total, rows } = await queryAiCasePage({
      projectId: Number(projectId),
      keyword: input['关键字'] ? String(input['关键字']) : undefined,
      priority: input['优先级'] ? String(input['优先级']) : undefined,
      type: input['类型'] ? String(input['类型']) : undefined,
      tag: input['标签'] ? String(input['标签']) : undefined,
      status: input['状态'] ? String(input['状态']) : undefined,
      moduleIds,
      moduleId: input['模块ID'] ? Number(input['模块ID']) : undefined,
      unclassified: input['未分类'] === true,
      endpointIds,
      unspecifiedEndpoint: input['未指定端'] === true,
    }, limit);
    const endpointNames = await endpointNamesByCaseIds(rows.map((r) => Number(r.id)));
    return {
      success: true,
      data: {
        // 模型不能拿返回行数当总数下结论，截断时显式提示。
        总数: total,
        ...(total > rows.length ? { 提示: `命中 ${total} 条，已按最新排序只返回前 ${rows.length} 条` } : {}),
        列表: rows.map((r) => ({
          编号: r.id,
          标题: r.title,
          优先级: r.priority,
          类型: r.type,
          状态: r.status,
          标签: (() => {
            try {
              return JSON.parse(r.tags || '[]');
            } catch {
              return [];
            }
          })(),
          模块: r.module_name || null,
          涉及端: endpointNames.get(Number(r.id)) ?? [],
        })),
      },
    };
  },
};

export const getCaseDetailTool: AgentTool = {
  name: 'get_case_detail',
  description:
    '获取单条测试用例的完整信息：前置条件、步骤、预期结果、标签、负责人、适用端、自定义字段。用于回答具体用例内容相关的问题。',
  inputSchema: {
    type: 'object',
    properties: {
      用例ID: { type: 'integer', description: '用例 ID（来自 query_cases 的结果）' },
    },
    required: ['用例ID'],
  },
  isReadOnly: () => true,
  async call(input: any): Promise<ToolResult> {
    const row = await findActiveCaseById(Number(input['用例ID'])) as any;
    if (!row) return { success: false, error: `未找到用例 #${input['用例ID']}` };
    const parse = (s: string, fallback: any) => {
      try {
        return JSON.parse(s);
      } catch {
        return fallback;
      }
    };
    const endpointIds = await caseEndpointIds(Number(row.id));
    const endpointNames = await endpointNamesByIds(endpointIds);
    return {
      success: true,
      data: {
        编号: row.id,
        外部编号: row.external_id,
        标题: row.title,
        优先级: row.priority,
        类型: row.type,
        状态: row.status,
        标签: parse(row.tags, []),
        前置条件: row.precondition || '',
        步骤: parse(row.steps, []),
        预期结果: row.expected || '',
        负责人: row.author,
        适用端: endpointIds.map((id) => ({ 端ID: id, 名称: endpointNames.get(id) ?? null })),
        自定义字段: parse(row.custom, {}),
        创建时间: row.created_at,
      },
    };
  },
};

export const queryExecRecordsTool: AgentTool = {
  name: 'query_exec_records',
  description:
    '查询用例执行记录。可按轮次、用例、结果（passed/failed/blocked/skipped，小写）过滤；返回执行人、时间、耗时、备注。用于回答历史执行情况、失败原因等问题。',
  inputSchema: {
    type: 'object',
    properties: {
      轮次ID: { type: 'integer', description: '执行轮次 ID' },
      用例ID: { type: 'integer', description: '用例 ID' },
      结果: { type: 'string', enum: ['passed', 'failed', 'blocked', 'skipped'], description: '执行结果（小写）' },
      条数上限: { type: 'integer', description: '返回条数上限，默认 20，最大 50' },
    },
  },
  isReadOnly: () => true,
  async call(input: any): Promise<ToolResult> {
    const limit = Math.min(50, Math.max(1, Number(input['条数上限']) || 20));
    const rows = await listAiExecRecords({
      roundId: input['轮次ID'] ? Number(input['轮次ID']) : undefined,
      caseId: input['用例ID'] ? Number(input['用例ID']) : undefined,
      result: input['结果'] ? String(input['结果']) : undefined,
    }, limit);
    return {
      success: true,
      data: rows.map((r) => ({
        编号: r.id,
        用例ID: r.case_id,
        用例标题: r.case_title,
        轮次ID: r.round_id,
        结果: r.result,
        执行人: r.executor,
        执行时间: r.executed_at,
        耗时毫秒: r.duration_ms,
        备注: r.note,
        缺陷链接: r.defect_url,
      })),
    };
  },
};

export const getRoundSummaryTool: AgentTool = {
  name: 'get_round_summary',
  description:
    '获取某执行轮次的统计汇总：总用例数、各结果数量（passed/failed/blocked/skipped，均为小写）、未执行数、失败用例明细（标题+步骤+预期+备注）。用于回答执行结果统计、缺陷汇总等问题。',
  inputSchema: {
    type: 'object',
    properties: {
      轮次ID: { type: 'integer', description: '执行轮次 ID' },
    },
    required: ['轮次ID'],
  },
  isReadOnly: () => true,
  async call(input: any): Promise<ToolResult> {
    const roundId = Number(input['轮次ID']);
    const round = await findRoundById(roundId);
    if (!round) return { success: false, error: `未找到轮次 #${input['轮次ID']}` };
    const version = await findVersionByIdSync(round.version_id);
    const rows = await listAiRoundExecRows(roundId);
    const total = await countVersionCases(round.version_id);
    // exec_records.result 为小写（passed/failed/blocked/skipped/unexecuted），统计键保持一致
    const counts: Record<string, number> = { passed: 0, failed: 0, blocked: 0, skipped: 0 };
    const failed: any[] = [];
    const parse = (s: string, fb: any) => {
      try {
        return JSON.parse(s);
      } catch {
        return fb;
      }
    };
    for (const r of rows) {
      counts[r.result] = (counts[r.result] || 0) + 1;
      if (r.result === 'failed') {
        failed.push({
          用例ID: r.case_id,
          标题: r.title,
          步骤: parse(r.steps, []),
          预期: r.expected || '',
          备注: r.note || '',
        });
      }
    }
    return {
      success: true,
      data: {
        轮次ID: round.id,
        轮次名称: round.name,
        版本名称: version?.name ?? null,
        状态: round.status,
        用例总数: total,
        已执行: rows.length,
        未执行: total - rows.length,
        结果统计: counts,
        通过率: rows.length ? Math.round((counts.passed / rows.length) * 100) / 100 : 0,
        失败用例: failed,
      },
    };
  },
};

/** 轮次执行概况：与旧版逐轮查询同口径，批量取回后按 id 映射。 */
async function roundViews(rounds: Array<Record<string, any>>): Promise<Array<Record<string, any>>> {
  const stats = await listAiRoundExecStats(rounds.map((r) => Number(r.id)));
  const byId = new Map(stats.map((row) => [Number(row.round_id), row]));
  return rounds.map((r) => {
    const rec = byId.get(Number(r.id));
    return {
      轮次ID: r.id,
      轮次名称: r.name,
      状态: r.status,
      已执行: rec?.n || 0,
      通过: rec?.pass || 0,
      通过率: rec?.n ? Math.round(((rec.pass || 0) / rec.n) * 100) : null,
      最近执行时间: rec?.last_at || null,
    };
  });
}

export const listVersionsRoundsTool: AgentTool = {
  name: 'list_versions_rounds',
  description: '列出当前项目的版本及其执行轮次（含状态、计划时间、轮次通过率）。用于回答"某版本测试进行到哪、第几轮"等问题。',
  inputSchema: {
    type: 'object',
    properties: {
      项目ID: { type: 'integer', description: '项目 ID，省略时使用当前项目' },
    },
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const projectId = input['项目ID'] || ctx.projectId;
    if (!projectId) return { success: false, error: '缺少项目上下文' };
    const versions = (await listVersionSummaries(Number(projectId))).slice(0, 20);
    const data = versions.map(async (v) => {
      const rounds = await listVersionRounds(v.id);
      return {
        版本ID: v.id,
        版本名称: v.name,
        版本标识: v.code,
        状态: v.status,
        计划开始: v.plan_start,
        计划结束: v.plan_end,
        轮次: await roundViews(rounds),
      };
    });
    return { success: true, data };
  },
};

export const queryDefectsTool: AgentTool = {
  name: 'query_defects',
  description:
    '查询缺陷工单。可按版本、状态、严重程度、优先级、关键词、负责人过滤；返回缺陷列表与整体统计（总数、各状态、各严重程度，统计不受条数上限影响）。' +
    '用于回答"当前版本有几个缺陷、有哪些未关闭缺陷、缺陷分布"等问题。',
  inputSchema: {
    type: 'object',
    properties: {
      版本ID: { type: 'integer', description: '按版本过滤（发现版本、修复版本或手动关联的版本），省略时查整个当前项目' },
      状态: { type: 'string', enum: ['new', 'pending_confirmation', 'acknowledged', 'in_progress', 'deferred', 'resolved', 'pending_verification', 'reopened', 'closed'], description: '按状态过滤（小写英文值）' },
      仅开放: { type: 'boolean', description: 'true 时只返回未关闭的缺陷（不含 closed）' },
      严重程度: { type: 'string', enum: ['critical', 'high', 'medium', 'low'], description: '按严重程度过滤（小写英文值）' },
      优先级: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
      关键词: { type: 'string', description: '在标题、描述、缺陷编号中模糊匹配' },
      负责人ID: { type: 'integer', description: '按处理负责人用户 ID 过滤' },
      条数上限: { type: 'integer', description: '返回明细条数上限，默认 20，最大 100；统计数字始终是全量' },
    },
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = ctx.projectId ? Number(ctx.projectId) : null;
    if (!pid) return { success: false, error: '缺少项目上下文' };
    const limit = Math.min(100, Math.max(1, Number(input['条数上限']) || 20));
    const { total, rows, byStatus, bySeverity } = await searchAiDefects({
      projectId: pid,
      versionId: input['版本ID'] ? Number(input['版本ID']) : undefined,
      status: input['状态'] ? String(input['状态']) : undefined,
      onlyOpen: input['仅开放'] === true,
      severity: input['严重程度'] ? String(input['严重程度']) : undefined,
      priority: input['优先级'] ? String(input['优先级']) : undefined,
      keyword: String(input['关键词'] || '').trim() || undefined,
      assigneeId: input['负责人ID'] ? Number(input['负责人ID']) : undefined,
      limit,
    });
    const toCounts = (countRows: any[]) => Object.fromEntries(countRows.map((r) => [r.key, r.n]));
    return {
      success: true,
      data: {
        统计: {
          总数: total,
          各状态: toCounts(byStatus),
          各严重程度: toCounts(bySeverity),
        },
        明细: rows.map((r) => ({
          编号: r.id,
          缺陷编号: r.defect_no,
          标题: r.title,
          状态: statusLabel(r.status),
          严重程度: r.severity,
          优先级: r.priority,
          类型: r.defect_type,
          负责人: r.assignee_name || null,
          报告人: r.reporter_name || null,
          发现版本: r.found_version_name || null,
          修复版本: r.fixed_version_name || null,
          解决方式: r.resolution || null,
          创建时间: r.created_at,
          更新时间: r.updated_at,
        })),
        明细已截断: total > rows.length,
      },
    };
  },
};

/* ---------- 项目上下文与跨域查询工具 ---------- */

export function projectId(ctx: ToolContext): number | null {
  return ctx.projectId ? Number(ctx.projectId) : null;
}

export function fail(error: string): ToolResult {
  return { success: false, error };
}

export const getProjectContextTool: AgentTool = {
  name: 'get_project_context',
  description: '获取当前项目的结构上下文：模块目录（完整路径）、适用端清单、业务域清单、用例标签清单。写用例选 module_path/endpoints、按端或标签筛选、跨模块统计之前，先用本工具了解项目结构，不要凭空猜测模块路径或端名。',
  inputSchema: { type: 'object', properties: {} },
  isReadOnly: () => true,
  async call(_input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const context = await getProjectContext(pid);
    const rows = context.modules;
    const byId = new Map(rows.map((row) => [Number(row.id), row]));
    const modules = rows.map((row) => {
      const path: string[] = [];
      let current: any = row;
      let guard = 0;
      while (current && guard < 8) {
        path.unshift(String(current.name));
        current = current.parent_id ? byId.get(Number(current.parent_id)) : null;
        guard++;
      }
      return { 模块ID: Number(row.id), 路径: path.join(' / ') };
    });
    const endpoints = context.endpoints;
    const domains = context.domains;
    const tagRows = await listCaseTagRows(pid);
    const tags = new Set<string>();
    for (const row of tagRows) {
      try {
        const parsed = JSON.parse(row.tags || '[]');
        if (Array.isArray(parsed)) parsed.forEach((tag: unknown) => { if (String(tag).trim()) tags.add(String(tag).trim()); });
      } catch {}
      if (tags.size >= 100) break;
    }
    return {
      success: true,
      data: {
        模块目录: modules,
        适用端: endpoints.map((e) => ({ 端ID: e.id, 标识: e.endpoint_key, 名称: e.name })),
        业务域: domains.map((d) => ({ 业务域ID: d.id, 名称: d.name, 标识: d.code || null })),
        用例标签: [...tags],
      },
    };
  },
};

export const getDefectDetailTool: AgentTool = {
  name: 'get_defect_detail',
  description: '获取单个缺陷的完整详情：描述、环境、负责人/验证人、状态与解决方式，附评论、流转历史、关联用例/版本/执行记录、关注人。要查看某个缺陷的来龙去脉时使用；列表筛选请用 query_defects。',
  inputSchema: { type: 'object', properties: { 缺陷ID: { type: 'integer', description: '缺陷 ID' } }, required: ['缺陷ID'] },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const id = Number(input['缺陷ID']);
    const d = await findDefectDetailRow(id);
    if (!d || Number(d.project_id) !== pid) return fail(`未找到缺陷 #${id}`);
    const foundVersion = d.found_in_version_id ? await findVersionByIdSync(Number(d.found_in_version_id)) : undefined;
    const fixedVersion = d.fixed_in_version_id ? await findVersionByIdSync(Number(d.fixed_in_version_id)) : undefined;
    const relations = await getAiDefectRelations(id);
    const comments = relations.comments;
    const flow = relations.flow;
    const linkedCases = relations.linkedCases;
    const linkedVersions = relations.linkedVersions;
    const linkedExec = relations.linkedExec;
    const watchers = relations.watchers;
    return {
      success: true,
      data: {
        编号: d.id,
        缺陷编号: d.defect_no,
        标题: d.title,
        描述: d.description,
        状态: statusLabel(d.status),
        严重程度: d.severity,
        优先级: d.priority,
        类型: d.defect_type,
        环境: d.environment || null,
        负责人: d.assignee_name || null,
        报告人: d.reporter_name || null,
        验证人: d.verifier_name || null,
        发现版本: foundVersion?.name || null,
        修复版本: fixedVersion?.name || null,
        解决方式: d.resolution || null,
        创建时间: d.created_at,
        更新时间: d.updated_at,
        解决时间: d.resolved_at || null,
        评论: comments.map((c) => ({ 用户: c.user_name || '未知', 时间: c.created_at, 内容: c.content })),
        流转历史: flow.map((f) => ({ 动作: f.action, 操作人: f.user_name || '系统', 时间: f.created_at })),
        关联用例: linkedCases.map((c) => ({ 用例ID: c.case_id, 标题: c.title })),
        关联版本: linkedVersions.map((v) => ({ 版本ID: v.version_id, 名称: v.version_name })),
        关联执行记录: linkedExec.map((r) => r.exec_record_id),
        关注人: watchers.map((w) => w.user_name || '未知'),
      },
    };
  },
};

export const queryReportsTool: AgentTool = {
  name: 'query_reports',
  description: '查询测试报告列表（不含正文）：可按版本过滤、按关键词匹配名称/摘要，返回名称、摘要、关联版本/轮次、生成时间。需要查看报告正文时用 get_report。',
  inputSchema: {
    type: 'object',
    properties: {
      版本ID: { type: 'integer', description: '按关联版本过滤' },
      关键词: { type: 'string', description: '在报告名称、摘要中模糊匹配' },
      条数上限: { type: 'integer', description: '返回条数上限，默认 20，最大 50' },
    },
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const limit = Math.min(50, Math.max(1, Number(input['条数上限']) || 20));
    const rows = (await listReports({
      projectId: pid,
      versionId: input['版本ID'] ? Number(input['版本ID']) : undefined,
      keyword: String(input['关键词'] || '').trim() || undefined,
    })).slice(0, limit);
    return {
      success: true,
      data: rows.map((r) => ({
        报告ID: r.id,
        名称: r.name,
        摘要: r.summary || '',
        版本: r.version_name || null,
        轮次: r.round_name || null,
        生成人: r.created_by || null,
        生成时间: r.created_at,
        更新时间: r.updated_at,
      })),
    };
  },
};

export const getReportTool: AgentTool = {
  name: 'get_report',
  description: '读取一份测试报告的完整正文（Markdown）。先用 query_reports 定位报告 ID。',
  inputSchema: { type: 'object', properties: { 报告ID: { type: 'integer', description: '报告 ID' } }, required: ['报告ID'] },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const r = await findReportDetail(Number(input['报告ID']));
    if (!r || Number(r.project_id) !== pid) return fail(`未找到报告 #${input['报告ID']}`);
    return { success: true, data: { 报告ID: r.id, 名称: r.name, 摘要: r.summary || '', 正文: r.content } };
  },
};

export const listRequirementPointsTool: AgentTool = {
  name: 'list_requirement_points',
  description: '列出指定需求文档下的需求点（标题、描述、优先级、状态、关联用例数）。大文档请优先传 关键词 过滤（如查空格/搜索相关描述），全量核对时用 条数上限+偏移 翻页；向需求追加需求点之前先用本工具查看已有内容，避免重复。',
  inputSchema: {
    type: 'object',
    properties: {
      需求文档ID: { type: 'integer', description: '需求文档 ID（来自 list_requirements）' },
      关键词: { type: 'string', description: '按标题/描述模糊过滤，可省略' },
      条数上限: { type: 'integer', description: '返回条数，默认 50，最大 200' },
      偏移: { type: 'integer', description: '跳过条数，配合条数上限翻页，默认 0' },
    },
    required: ['需求文档ID'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少项目上下文');
    const requirementId = Number(input['需求文档ID']);
    const requirement = await findProjectRequirementRaw(requirementId, pid);
    if (!requirement) return fail(`未找到需求文档 #${requirementId}`);
    const keyword = String(input['关键词'] || '').trim();
    const limit = Math.min(200, Math.max(1, Number(input['条数上限']) || 50));
    const offset = Math.max(0, Number(input['偏移']) || 0);
    const { total, rows } = await listAiRequirementPoints(requirementId, keyword, limit, offset);
    const DESC_CLIP = 200;
    return {
      success: true,
      data: {
        需求文档ID: requirementId,
        需求文档名称: requirement.name,
        符合条件总数: total,
        本页条数: rows.length,
        偏移: offset,
        还有更多: offset + rows.length < total,
        描述截短至: `${DESC_CLIP} 字符（超长以 … 结尾）`,
        需求点: rows.map((p) => ({
          需求点ID: p.id,
          标题: p.title,
          描述: p.description && p.description.length > DESC_CLIP ? p.description.slice(0, DESC_CLIP) + '…' : (p.description || ''),
          优先级: p.priority,
          分类: p.category || null,
          状态: p.status,
          评论数: p.comment_count,
          关联用例数: p.case_count,
        })),
      },
    };
  },
};
