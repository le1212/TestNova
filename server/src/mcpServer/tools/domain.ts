/**
 * MCP 只读工具 · 缺陷 / 执行 / 版本 / 自动化 / 接口 / 报告 / AI 能力目录。
 *
 * 全部只读；查询口径与既有 REST 路由一致（状态集合走 OPEN_DEFECT_STATUSES 单一来源，
 * 验收统计走 computeVersionAcceptance 共享服务，不另造第二套口径）。
 */
// 数据库连接来自 ctx.database（注入模式，对齐 capability runner），不持有全局单例
import { OPEN_DEFECT_STATUSES } from '../../defectStatuses.js';
import { computeVersionAcceptance } from '../../services/versionAcceptance.js';
import { listVersions } from '../../services/versionWrite.js';
import { listCapabilities } from '../../ai/capabilities/index.js';
import { registerMcpTool, READ_ONLY_ANNOTATIONS, type McpToolContext, type McpToolDefinition } from '../registry.js';
import type { JsonObject } from '../../ai/types.js';
import { findRoundById } from '../../modules/execution/index.js';
import { findVersionProjectId } from '../../modules/versions/index.js';
import {
  countOpenDefectsForProject,
  findReportForMcp,
  findRoundBrief,
  findVersionBrief,
  findDefectDetailRow,
  getDefectRelationsForMcp,
  getExecutionSummaryForMcp,
  listReportsForMcp,
  listRoundsForMcp,
  listVersionRoundsForMcp,
  searchApiCasesForMcp,
  searchAutomationAssetsForMcp,
  searchDefectsForMcp,
  searchExecutionRecordsForMcp,
  searchTestPointsForMcp,
} from '../../repositories/mcpTools.js';
import { guardProjectAccess, guardResourceProject, normalizePaging, parseIdList, toolJson } from '../shared.js';

const domainTools: McpToolDefinition[] = [
  {
    name: 'search_defects',
    description: '搜索缺陷：关键词、状态、优先级、严重度、指派人、关联用例/需求/版本。支持分页，返回缺陷摘要。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        keyword: { type: 'string', description: '关键词匹配编号或标题' },
        statuses: { type: 'string', description: '状态，逗号分隔（new/resolved/closed/pending_verification 等）' },
        priorities: { type: 'string', description: '优先级，逗号分隔 P0-P3' },
        severities: { type: 'string', description: '严重度，逗号分隔 critical/high/medium/low' },
        assignee_user_ids: { type: 'string', description: '指派人用户 ID，逗号分隔' },
        case_id: { type: 'number', description: '只看关联到该用例的缺陷' },
        version_id: { type: 'number', description: '只看该版本发现/修复/关联的缺陷' },
        only_open: { type: 'boolean', description: '只看未关闭的活跃缺陷，默认 false' },
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 20，最大 50' },
      },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'bug.read');
      const { page, pageSize } = normalizePaging(input);
      const result = await searchDefectsForMcp({
        projectId,
        keyword: input.keyword ? String(input.keyword) : undefined,
        statuses: input.statuses ? String(input.statuses).split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        openStatuses: OPEN_DEFECT_STATUSES,
        onlyOpen: input.only_open === true,
        priorities: input.priorities ? String(input.priorities).split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        severities: input.severities ? String(input.severities).split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        assigneeIds: parseIdList(input.assignee_user_ids, 'assignee_user_ids'),
        caseId: input.case_id ? Number(input.case_id) : undefined,
        versionId: input.version_id ? Number(input.version_id) : undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: result.total, page, page_size: pageSize, defects: result.rows }) }] };
    },
  },
  {
    name: 'get_defect',
    description: '获取缺陷完整详情：描述、流转状态、处理人/验证人、关联用例与需求、最近评论。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { defect_id: { type: 'number', description: '缺陷 ID' } },
      required: ['defect_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const defectId = Number(input.defect_id);
      const row = await findDefectDetailRow(defectId, ctx.database);
      if (!row) {
        return { content: [{ type: 'text', text: '缺陷不存在或已删除' }], isError: true };
      }
      await guardResourceProject(ctx, Number(row.project_id), 'bug.read', '缺陷');
      const relations = await getDefectRelationsForMcp(defectId, ctx.database);
      return {
        content: [{
          type: 'text',
          text: toolJson({
            ...row,
            linked_cases: relations.linkedCases,
            linked_requirements: relations.linkedRequirements,
            recent_comments: relations.comments,
          }),
        }],
      };
    },
  },
  {
    name: 'get_version_quality',
    description: '获取版本质量全景：版本信息、轮次列表、验收口径统计（通过率/执行率按用例×端跨轮次汇总）、失败实例清单、未关闭缺陷概况。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { version_id: { type: 'number', description: '版本 ID' } },
      required: ['version_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const versionId = Number(input.version_id);
      const version = await findVersionBrief(versionId, ctx.database);
      if (!version) {
        return { content: [{ type: 'text', text: '版本不存在' }], isError: true };
      }
      await guardProjectAccess(ctx, Number(version.project_id), 'execution.read');
      const rounds = await listVersionRoundsForMcp(versionId, ctx.database);
      const acceptance = await computeVersionAcceptance(ctx.database, versionId);
      const openDefects = await countOpenDefectsForProject(Number(version.project_id), OPEN_DEFECT_STATUSES, ctx.database);
      return {
        content: [{
          type: 'text',
          text: toolJson({
            version,
            rounds,
            acceptance: {
              total_cases: acceptance.totalCases,
              executed: acceptance.executed,
              unexecuted: acceptance.unexecuted,
              passed: acceptance.passed,
              failed: acceptance.failed,
              blocked: acceptance.blocked,
              skipped: acceptance.skipped,
              partial: acceptance.partial,
              pass_rate: acceptance.passRate,
              execute_rate: acceptance.executeRate,
              by_endpoint: acceptance.byEndpoint,
            },
            failed_instances: acceptance.failedInstances.slice(0, 20),
            open_defect_count: openDefects,
          }),
        }],
      };
    },
  },
  {
    name: 'list_versions',
    description: '列出项目的版本（含状态、负责人、计划时间与用例数），用于创建轮次或版本质量分析前的定位。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'number', description: '项目 ID' } },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'project.read');
      const versions = await listVersions(ctx.database, projectId);
      return { content: [{ type: 'text', text: toolJson({ total: versions.length, versions }) }] };
    },
  },
  {
    name: 'list_rounds',
    description: '列出版本的测试轮次（阶段类型、目标、时间窗、准出门禁与状态）。round_id 提供时返回单轮完整字段。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        version_id: { type: 'number', description: '版本 ID' },
        round_id: { type: 'number', description: '轮次 ID（提供时忽略 version_id，返回单轮详情）' },
      },
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      let versionId = input.version_id ? Number(input.version_id) : null;
      const roundId = input.round_id ? Number(input.round_id) : null;
      let round: Awaited<ReturnType<typeof findRoundById>> = undefined;
      if (roundId) {
        round = await findRoundById(roundId, ctx.database);
        if (!round) {
          return { content: [{ type: 'text', text: '轮次不存在' }], isError: true };
        }
        versionId = Number(round.version_id);
      }
      if (!versionId) {
        throw new Error('缺少版本 ID 或轮次 ID');
      }
      const version = await findVersionProjectId(versionId, ctx.database);
      await guardResourceProject(ctx, version?.project_id, 'execution.read', '版本');
      if (roundId) {
        return { content: [{ type: 'text', text: toolJson({ rounds: [round] }) }] };
      }
      const rows = await listRoundsForMcp(versionId, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ rounds: rows }) }] };
    },
  },
  {
    name: 'get_execution_summary',
    description: '获取轮次执行概况：用例总数、各结果计数（取每用例最新结论）、未执行 P0/P1 清单（前 20 条）、模块维度失败分布。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { round_id: { type: 'number', description: '轮次 ID' } },
      required: ['round_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const roundId = Number(input.round_id);
      const round = await findRoundBrief(roundId, ctx.database);
      if (!round) {
        return { content: [{ type: 'text', text: '轮次不存在' }], isError: true };
      }
      const version = await findVersionProjectId(Number(round.version_id), ctx.database);
      await guardResourceProject(ctx, version?.project_id, 'execution.read', '轮次');
      const summary = await getExecutionSummaryForMcp(roundId, ctx.database);
      const stats = { passed: 0, failed: 0, blocked: 0, skipped: 0, unexecuted: 0 };
      for (const row of summary.latest) {
        if (String(row.result) in stats) stats[String(row.result) as keyof typeof stats] = Number(row.n);
      }
      stats.unexecuted = Math.max(0, summary.total - stats.passed - stats.failed - stats.blocked - stats.skipped);
      return {
        content: [{
          type: 'text',
          text: toolJson({
            round,
            stats,
            total: summary.total,
            unexecuted_critical: summary.unexecutedCritical,
            module_failures: summary.moduleFailures,
          }),
        }],
      };
    },
  },
  {
    name: 'search_automation_assets',
    description: '搜索自动化场景资产：名称关键词、格式（steps/script/api）、状态、关联用例。返回资产摘要与当前版本号。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        keyword: { type: 'string', description: '名称/描述关键词' },
        format: { type: 'string', enum: ['steps', 'script', 'api'], description: '场景格式' },
        status: { type: 'string', enum: ['active', 'retired'], description: '资产状态' },
        case_id: { type: 'number', description: '只看关联到该用例的资产' },
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 20，最大 50' },
      },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'case.read');
      const { page, pageSize } = normalizePaging(input);
      const result = await searchAutomationAssetsForMcp({
        projectId,
        keyword: input.keyword ? String(input.keyword) : undefined,
        format: input.format ? String(input.format) : undefined,
        status: input.status ? String(input.status) : undefined,
        caseId: input.case_id ? Number(input.case_id) : undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: result.total, page, page_size: pageSize, assets: result.rows }) }] };
    },
  },
  {
    name: 'search_api_cases',
    description: '搜索接口用例：名称/URL 关键词、请求方法。返回接口定义摘要（不含完整请求体）。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        keyword: { type: 'string', description: '名称/URL 关键词' },
        method: { type: 'string', description: '请求方法，如 GET/POST' },
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 20，最大 50' },
      },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'case.read');
      const { page, pageSize } = normalizePaging(input);
      const result = await searchApiCasesForMcp({
        projectId,
        keyword: input.keyword ? String(input.keyword) : undefined,
        method: input.method ? String(input.method).toUpperCase() : undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: result.total, page, page_size: pageSize, api_cases: result.rows }) }] };
    },
  },
  {
    name: 'list_reports',
    description: '列出项目测试报告：名称、摘要、关联版本/轮次、更新时间。按更新时间倒序分页。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        keyword: { type: 'string', description: '名称/摘要关键词' },
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 20，最大 50' },
      },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'report.read');
      const { page, pageSize } = normalizePaging(input);
      const result = await listReportsForMcp({
        projectId,
        keyword: input.keyword ? String(input.keyword) : undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: result.total, page, page_size: pageSize, reports: result.rows }) }] };
    },
  },
  {
    name: 'get_report',
    description: '获取测试报告完整内容（Markdown 正文）。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { report_id: { type: 'number', description: '报告 ID' } },
      required: ['report_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const reportId = Number(input.report_id);
      const row = await findReportForMcp(reportId, ctx.database);
      if (!row) {
        return { content: [{ type: 'text', text: '报告不存在' }], isError: true };
      }
      await guardResourceProject(ctx, Number(row.project_id), 'report.read', '报告');
      return { content: [{ type: 'text', text: toolJson(row) }] };
    },
  },
  {
    name: 'list_ai_capabilities',
    description: '列出本系统可用的 AI 能力目录（名称、说明、是否后台任务型）。写类工具落地前的信息入口：了解能驱动哪些 AI 任务。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: {} },
    call: async () => {
      const capabilities = listCapabilities().map((capability) => ({
        id: capability.id,
        label: capability.label,
        description: capability.description,
        is_job: capability.mode === 'job',
      }));
      return { content: [{ type: 'text', text: toolJson({ total: capabilities.length, capabilities }) }] };
    },
  },
  {
    name: 'search_execution_records',
    description: '查询轮次执行记录明细：每条判定的结果、执行备注（含失败原因/实测结果）、执行人、端、耗时、关联缺陷。过滤口径与执行页一致；配合 get_execution_summary 做归因分析。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        round_id: { type: 'number', description: '轮次 ID' },
        result: { type: 'string', enum: ['passed', 'failed', 'blocked', 'skipped', 'unexecuted'], description: '按执行结果过滤，默认全部' },
        case_id: { type: 'number', description: '只看该用例的记录' },
        endpoint_id: { type: 'number', description: '只看该端（0 = 不分端的记录）' },
        executor: { type: 'string', description: '执行人名称关键词' },
        keyword: { type: 'string', description: '关键词匹配用例标题/编号/执行备注' },
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 20，最大 50' },
      },
      required: ['round_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const roundId = Number(input.round_id);
      const round = await findRoundById(roundId, ctx.database);
      if (!round) {
        return { content: [{ type: 'text', text: '轮次不存在' }], isError: true };
      }
      const version = await findVersionProjectId(round.version_id, ctx.database);
      await guardResourceProject(ctx, version?.project_id, 'execution.read', '轮次');
      const { page, pageSize } = normalizePaging(input);
      const result = await searchExecutionRecordsForMcp({
        roundId,
        result: input.result ? String(input.result) : undefined,
        caseId: input.case_id ? Number(input.case_id) : undefined,
        endpointId: input.endpoint_id !== undefined ? Number(input.endpoint_id) : undefined,
        executor: input.executor ? String(input.executor) : undefined,
        keyword: input.keyword ? String(input.keyword) : undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }, ctx.database);
      return {
        content: [{
          type: 'text',
          text: toolJson({ total: result.total, page, page_size: pageSize, result_counts: result.summary, records: result.rows }),
        }],
      };
    },
  },
  {
    name: 'search_test_points',
    description: '搜索测试点（测试设计对象）：标题/内容关键词、需求文档、需求点、覆盖状态过滤。返回设计结构（前置/方法/数据/预期）与用例覆盖情况，用于覆盖分析与查缺。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        requirement_id: { type: 'number', description: '只看该需求文档下的测试点' },
        requirement_point_id: { type: 'number', description: '只看挂在该需求点下的测试点' },
        keyword: { type: 'string', description: '关键词匹配标题/内容/预期/前置' },
        coverage: { type: 'string', enum: ['covered', 'uncovered'], description: '按用例覆盖过滤，默认全部' },
        quality: { type: 'string', enum: ['complete', 'incomplete', 'unknown'], description: '按质量标记过滤' },
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 20，最大 50' },
      },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'story.read');
      const { page, pageSize } = normalizePaging(input);
      const result = await searchTestPointsForMcp({
        projectId,
        requirementId: input.requirement_id ? Number(input.requirement_id) : undefined,
        requirementPointId: input.requirement_point_id ? Number(input.requirement_point_id) : undefined,
        keyword: input.keyword ? String(input.keyword) : undefined,
        quality: input.quality ? String(input.quality) : undefined,
        coverage: input.coverage === 'covered' || input.coverage === 'uncovered' ? input.coverage : undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: result.total, page, page_size: pageSize, test_points: result.rows }) }] };
    },
  },
];

for (const tool of domainTools) registerMcpTool(tool);
