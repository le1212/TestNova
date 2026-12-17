/**
 * MCP 工具 · 性能测试域（k6）：引擎状态、场景 CRUD、运行触发/查询/取消。
 *
 * 写操作全部复用 services/performance.ts（校验、审计与 k6 子进程编排在服务层），
 * 读走 repositories/performance.ts 并注入 ctx.database；本文件不写 SQL、不复制落库逻辑。
 * 权限口径对齐 REST /api/performance：读 = 项目成员；写 = admin/member + 项目成员。
 * 场景删除是软下线（retire，运行历史保留），因此只暴露 retire，不暴露物理删除。
 */
import { registerMcpTool, READ_ONLY_ANNOTATIONS, WRITE_ANNOTATIONS, type McpToolContext, type McpToolDefinition } from '../registry.js';
import type { JsonObject } from '../../ai/types.js';
import { McpToolError } from '../errors.js';
import { actorOf, assertActiveRole, callApiService, guardProjectMembership, normalizePaging, toolJson } from '../shared.js';
import {
  cancelRun,
  createScenario,
  deleteScenario,
  getK6Status,
  startRun,
  updateScenario,
} from '../../services/performance.js';
import {
  findPreviousRun,
  findRunById,
  findScenarioById,
  listActiveScenarios,
  listRunHistory,
  listRuns,
  type PerformanceRunRow,
  type PerformanceScenarioRow,
} from '../../repositories/performance.js';

/** options_json 是字符串列；工具输出解析成对象便于客户端消费，解析失败退化为空对象。 */
function parseOptions(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function parseSeries(raw: string | null | undefined): Array<{ metric: string; points: Array<{ t: number; v: number }> }> {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/** 场景输出：默认省略脚本体（最长 512KB，会挤爆客户端上下文），只给字节数；详情工具再带全量脚本。 */
function scenarioView(row: PerformanceScenarioRow, includeScript = false): Record<string, unknown> {
  const { script, options_json: optionsJson, ...rest } = row;
  return {
    ...rest,
    options: parseOptions(optionsJson),
    ...(includeScript ? { script } : { script_bytes: Buffer.byteLength(script, 'utf8') }),
  };
}

/** 运行输出：summary_json 解析成 summary；series_json 只在显式要求时回传（采样后仍可能很大）。 */
function runView(row: PerformanceRunRow): Record<string, unknown> {
  const { summary_json: summaryJson, series_json: seriesJson, ...rest } = row;
  return {
    ...rest,
    summary: parseOptions(summaryJson),
    has_series: parseSeries(seriesJson).length > 0,
  };
}

/** 业务异常统一转 MCP 用户可见错误；内部异常继续上抛由协议层兜底。 */
const performanceTools: McpToolDefinition[] = [
  {
    name: 'get_performance_status',
    description: '性能测试引擎状态：k6 是否可用及解析到的路径。available=false 表示未安装或未放入 server/bin/k6。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: {} },
    call: async () => ({ content: [{ type: 'text', text: toolJson(getK6Status()) }] }),
  },
  {
    name: 'list_performance_scenarios',
    description: '按项目列出仍在用的性能测试场景（k6 脚本 + 压力配置摘要）。脚本体不在此返回，用 get_performance_scenario 读取。支持关键词与分页。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        keyword: { type: 'string', description: '按场景名称模糊匹配' },
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 20，最大 50' },
      },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectMembership(ctx, projectId);
      const { page, pageSize } = normalizePaging(input);
      const rows = await listActiveScenarios(projectId, input.keyword ? String(input.keyword) : undefined, ctx.database);
      const sliced = rows.slice((page - 1) * pageSize, page * pageSize);
      return {
        content: [{
          type: 'text',
          text: toolJson({ total: rows.length, page, page_size: pageSize, scenarios: sliced.map((row) => scenarioView(row)) }),
        }],
      };
    },
  },
  {
    name: 'get_performance_scenario',
    description: '获取性能测试场景完整内容：k6 脚本、压力配置（vus/duration/stages/thresholds）、状态与时间戳。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { scenario_id: { type: 'number', description: '场景 ID' } },
      required: ['scenario_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const scenario = await findScenarioById(Number(input.scenario_id), ctx.database);
      if (!scenario) throw new McpToolError('场景不存在或已删除');
      await guardProjectMembership(ctx, scenario.project_id);
      return { content: [{ type: 'text', text: toolJson({ scenario: scenarioView(scenario, true) }) }] };
    },
  },
  {
    name: 'list_performance_runs',
    description: '按项目列出压测运行记录（新到旧，含场景名、状态、退出码、耗时、阈值判定）。summary 明细用 get_performance_run 读取。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        limit: { type: 'number', description: '返回条数，默认 20，最大 100' },
      },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectMembership(ctx, projectId);
      const rawLimit = Number(input.limit);
      const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(Math.trunc(rawLimit), 100) : 20;
      return { content: [{ type: 'text', text: toolJson({ runs: await listRuns(projectId, limit, ctx.database) }) }] };
    },
  },
  {
    name: 'get_performance_run',
    description: '获取压测运行详情：k6 summary、阈值判定、同场景上一次运行对比与最近 10 次历史。include_series=true 时附采样时间序列（可能较大）。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        run_id: { type: 'number', description: '运行记录 ID' },
        include_series: { type: 'boolean', description: '是否返回采样时间序列，默认 false' },
      },
      required: ['run_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const run = await findRunById(Number(input.run_id), ctx.database);
      if (!run) throw new McpToolError('运行记录不存在或已删除');
      await guardProjectMembership(ctx, run.project_id);
      let previous: { id: number; created_at: string; summary: Record<string, unknown> } | null = null;
      let history: Array<{ id: number; created_at: string }> = [];
      if (run.scenario_id && run.status !== 'running') {
        const previousRow = await findPreviousRun(run.scenario_id, run.created_at, ctx.database);
        previous = previousRow
          ? { id: previousRow.id, created_at: previousRow.created_at, summary: parseOptions(previousRow.summary_json) }
          : null;
        history = (await listRunHistory(run.scenario_id, 10, ctx.database)).map((row) => ({ id: row.id, created_at: row.created_at }));
      }
      return {
        content: [{
          type: 'text',
          text: toolJson({
            run: runView(run),
            ...(input.include_series === true ? { series: parseSeries(run.series_json) } : {}),
            previous,
            history,
          }),
        }],
      };
    },
  },
  {
    name: 'create_performance_scenario',
    description: '创建性能测试场景。script 为 k6 脚本（禁止声明 export const options，压力配置由 options 统一注入）。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        name: { type: 'string', description: '场景名称（项目内唯一）' },
        script: { type: 'string', description: 'k6 JS 脚本体（不得包含 export const options）' },
        description: { type: 'string', description: '场景说明' },
        options: {
          type: 'object',
          description: '压力配置对象：{vus, duration, stages, thresholds}，如 {"vus":10,"duration":"30s"}',
        },
        options_json: { type: 'string', description: '压力配置 JSON 字符串（与 options 二选一，options 优先）' },
      },
      required: ['project_id', 'name', 'script'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '创建性能测试场景');
      const projectId = Number(input.project_id);
      await guardProjectMembership(ctx, projectId);
      // options 对象优先于 options_json 字符串，统一成服务层认识的 options_json。
      const body: Record<string, unknown> = { ...input };
      if (input.options !== undefined) body.options_json = JSON.stringify(input.options);
      else if (typeof input.options_json === 'string') body.options_json = input.options_json;
      const result = await callApiService(() => createScenario(actorOf(ctx), body));
      const scenario = result.scenario as PerformanceScenarioRow;
      ctx.audit('mcp_performance_scenario_create', `创建性能场景 #${scenario.id}（项目 ${projectId}）`);
      return { content: [{ type: 'text', text: toolJson({ scenario: scenarioView(scenario) }) }] };
    },
  },
  {
    name: 'update_performance_scenario',
    description: '更新性能测试场景：只传需要修改的字段；options 会整体替换压力配置。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        scenario_id: { type: 'number', description: '场景 ID' },
        name: { type: 'string', description: '场景名称' },
        script: { type: 'string', description: 'k6 JS 脚本体（不得包含 export const options）' },
        description: { type: 'string', description: '场景说明' },
        options: {
          type: 'object',
          description: '压力配置对象，整体替换；如 {"vus":10,"duration":"30s","thresholds":{"http_req_failed":["rate<0.01"]}}',
        },
        options_json: { type: 'string', description: '压力配置 JSON 字符串（与 options 二选一，options 优先）' },
      },
      required: ['scenario_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '更新性能测试场景');
      const scenarioId = Number(input.scenario_id);
      const existing = await findScenarioById(scenarioId, ctx.database);
      if (!existing) throw new McpToolError('场景不存在或已删除');
      await guardProjectMembership(ctx, existing.project_id);
      const patch: Record<string, unknown> = {};
      for (const key of ['name', 'script', 'description']) {
        if (input[key] !== undefined) patch[key] = input[key];
      }
      // 服务层 update 只认 options_json 字符串：options 对象在这里序列化，避免被静默忽略。
      if (input.options !== undefined) patch.options_json = JSON.stringify(input.options);
      else if (typeof input.options_json === 'string') patch.options_json = input.options_json;
      const result = await callApiService(() => updateScenario(actorOf(ctx), scenarioId, patch));
      const scenario = result.scenario as PerformanceScenarioRow;
      ctx.audit('mcp_performance_scenario_update', `更新性能场景 #${scenarioId}`);
      return { content: [{ type: 'text', text: toolJson({ scenario: scenarioView(scenario) }) }] };
    },
  },
  {
    name: 'retire_performance_scenario',
    description: '下线性能测试场景（软删除）：场景不再出现在列表且不可运行，历史运行记录保留。同名场景可重新创建。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { scenario_id: { type: 'number', description: '场景 ID' } },
      required: ['scenario_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '下线性能测试场景');
      const scenarioId = Number(input.scenario_id);
      const existing = await findScenarioById(scenarioId, ctx.database);
      if (!existing) throw new McpToolError('场景不存在或已删除');
      await guardProjectMembership(ctx, existing.project_id);
      await callApiService(() => deleteScenario(actorOf(ctx), scenarioId));
      ctx.audit('mcp_performance_scenario_retire', `下线性能场景 #${scenarioId}`);
      return { content: [{ type: 'text', text: toolJson({ ok: true, scenario_id: scenarioId, retired: true }) }] };
    },
  },
  {
    name: 'run_performance_scenario',
    description: '触发一次 k6 压测（异步）：立即返回 running 运行记录，用 get_performance_run 轮询结果。本机并发上限 2，k6 未安装时返回错误。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { scenario_id: { type: 'number', description: '场景 ID' } },
      required: ['scenario_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '运行性能测试');
      const scenarioId = Number(input.scenario_id);
      const existing = await findScenarioById(scenarioId, ctx.database);
      if (!existing) throw new McpToolError('场景不存在或已删除');
      await guardProjectMembership(ctx, existing.project_id);
      const result = await callApiService(() => startRun(actorOf(ctx), scenarioId));
      const run = result.run as PerformanceRunRow;
      ctx.audit('mcp_performance_run_start', `触发性能场景 #${scenarioId}（运行 #${run.id}）`);
      return { content: [{ type: 'text', text: toolJson({ run: runView(run) }) }] };
    },
  },
  {
    name: 'cancel_performance_run',
    description: '取消正在运行的压测：向 k6 子进程树发送终止信号；已结束的运行会返回「无需取消」。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { run_id: { type: 'number', description: '运行记录 ID' } },
      required: ['run_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '取消性能测试运行');
      const runId = Number(input.run_id);
      const run = await findRunById(runId, ctx.database);
      if (!run) throw new McpToolError('运行记录不存在或已删除');
      await guardProjectMembership(ctx, run.project_id);
      const result = await callApiService(() => cancelRun(actorOf(ctx), runId));
      ctx.audit('mcp_performance_run_cancel', `取消性能运行 #${runId}（信号已发送：${result.signaled}）`);
      return { content: [{ type: 'text', text: toolJson(result) }] };
    },
  },
];

for (const tool of performanceTools) registerMcpTool(tool);
