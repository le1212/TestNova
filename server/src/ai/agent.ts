/**
 * Agent 主循环：状态机驱动
 * - while(true) + state 更新的轮询状态机，无递归栈风险
 * - 错误即消息：工具/模型错误不中断会话，转为 is_error 消息喂回模型
 * - 孤儿 tool_use 修复：流中断时给未执行的 tool_use 补发错误结果
 * - 并发编排：只读工具并行、写工具串行（partitionToolCalls）
 * - 收敛判断：有产出的轮次续跑（只烧"无产出配额"），连续全失败快速收敛；总轮次硬顶兜住成本，超限注入终止提示让模型总结
 * - 上下文预算：超长历史裁剪（保留首尾锚定）；工具结果在创建时就地定级（行内/截断/落盘句柄），
 *   历史消息入列后不再回改，保证请求前缀逐字节稳定以命中供应商提示词缓存
 */
import { chatCompleteStream, extractJsonFromText, AiError, StreamDelta } from './client.js';
import { listTools, toAgentTools, callTool as callMcpTool } from './mcp.js';
import { getBuiltinTools, getShellTools, findTool, validateInput, ToolInputError } from './tools.js';
import { getFileTools } from './localTools.js';
import { getAgentCapabilityTools } from './agentTools.js';
import { getWriteTools } from './writeTools.js';
import { getBusinessTools } from './businessTools.js';
import { getPlanTools } from './planTools.js';
import { getPrototypeTools } from './prototypeTools.js';
import { searchRequirementsTool } from './knowledge.js';
import { loadSkills, readSkillFileTool } from './skills.js';
import { withDeadline, TOOL_TIMEOUT_MS } from './timeout.js';
import { saveToolResult } from './toolResultStore.js';
import type { AgentTool, AgentEvent, AgentToolRisk, ChatMessage, ToolDef, ToolResult, ToolContext } from './types.js';
import { applyContextBudget, normalizeToolCalls, repairOrphanToolCalls, safeParseArgs, sanitizeMessageWindow, type PendingToolCall } from './agentMessages.js';
import {
  authorizeTool,
  isToolAllowedInPlanMode,
  normalizeAgentMode,
  onlyReadOnlyTools,
  permissionDeniedMessage,
  type AgentMode,
  type ApprovalClient,
} from './controlPlane.js';
import { createApprovalRequest } from './approvals.js';
import { buildSystemPrompt } from './agentPrompt.js';
import { estimateTokens, hashPrefix, prepareConversation } from './compaction.js';
import { asyncDb } from '../db.js';
import { logAudit } from '../modules/platform/public.js';
export { extractTestPoints, generateCases, analyzeFailures } from './caseDesign.js';
export type { TestPoint, GeneratedCase, FailureAnalysis } from './caseDesign.js';
/** 无产出轮次配额：只有「本轮所有工具调用都失败」的轮次才消耗它；有进展的轮不烧配额 */
const MAX_TURNS = 8;
/** 总轮次硬顶：即使每轮都有进展也不能越过，兜住长跑任务的时延与成本 */
const HARD_TURN_CAP = 24;
/** 压缩生效后放宽条数窗口：压缩按 token 触发，条数窗口只作为上下文失控的硬兜底。 */
/** 工具结果行内长度的基准上限（前端展示另有 3000 字符截断） */
const MAX_TOOL_OUTPUT_FOR_MODEL = 6000;
/** 运行后期（工具消息数达到阈值后）行内配额收紧，抑制多轮大结果叠加导致的上下文膨胀 */
const LATE_RUN_TOOL_MESSAGES = 12;
const LATE_RUN_INLINE_CAP = 1500;
export interface AgentParams {
  projectId: number;
  history: ChatMessage[];
  system?: string;
  /** 用户通过 / 显式引用的技能名，注入系统提示并优先加载 */
  mentionedSkills?: string[];
  /** 无产出（工具全失败）轮次配额，默认 8；有产出的轮次不消耗配额，总轮次另有硬顶 */
  maxTurns?: number;
  /** 调用方对工具集的最终收紧（在能力与通道过滤之后生效），如微信通道只放行只读查询 */
  toolFilter?: (tools: AgentTool[]) => AgentTool[];
  /** plan=只读规划、build=标准执行（高危需确认）、yolo=全部放行；默认 build */
  mode?: AgentMode;
  /** 审批通道：流式对话用 sse，后台任务/机器人用 none（高危工具直接拒绝而不是挂起） */
  approvalClient?: ApprovalClient;
  /** 会话任务 ID：用于上下文压缩状态与审批记录的归属 */
  taskId?: number;
  /** 关闭上下文压缩（仅排查问题时使用），默认开启 */
  compact?: boolean;
  signal?: AbortSignal;
  userId?: string;
  userKey?: number;
  userRole?: string;
  onEvent?: (e: AgentEvent) => void;
}

/* ---------- 工具组装（参考 c-code src/tools.ts 注册表 + Skill allowed-tools 过滤） ---------- */

export async function buildAgentTools(projectId: number, ctx?: ToolContext): Promise<AgentTool[]> {
  const builtin = getBuiltinTools();
  // 记忆/清单/后台任务：始终可用（无本地文件/命令风险）
  const capabilities = getAgentCapabilityTools();
  // 项目知识库检索：始终可用
  const knowledge = [searchRequirementsTool];
  // 本地文件/命令/脚本只开放给管理员，且仍受 ai.allow_shell 开关控制。
  const local = ctx?.userRole === 'admin' ? [...getShellTools(), ...getFileTools()] : [];
  // MCP 能力发现属于可选能力，任何单个服务不可用都不能阻断主对话。
  const mcpList = await listToolsWithTimeout(ctx?.signal);
  // MCP 工具的副作用由外部服务决定，默认按可写处理，避免与其他调用并发执行。
  const mcpTools: AgentTool[] = toAgentTools(mcpList).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    isReadOnly: () => false,
    call: (input: any, callCtx: ToolContext) => callMcpTool(t.name, input, callCtx.signal),
  }));
  let tools: AgentTool[] = [...builtin, ...capabilities, ...getWriteTools(), ...getBusinessTools(), ...getPlanTools(ctx), ...getPrototypeTools(), readSkillFileTool, ...knowledge, ...local, ...mcpTools];
  // Skill allowed-tools 过滤：若任一启用 Skill 声明了 allowed-tools，取其并集并只保留并集内的工具
  const skills = await loadSkills(projectId);
  const allowed = new Set<string>();
  for (const s of skills) {
    if (s.allowed_tools?.length) s.allowed_tools.forEach((t) => allowed.add(t));
  }
  if (allowed.size > 0) {
    tools = tools.filter((t) => allowed.has(t.name));
  }
  return tools;
}

async function listToolsWithTimeout(signal?: AbortSignal): Promise<Awaited<ReturnType<typeof listTools>>> {
  if (signal?.aborted) return [];
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: Awaited<ReturnType<typeof listTools>>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => finish([]);
    const timer = setTimeout(() => finish([]), 15_000);
    signal?.addEventListener('abort', onAbort, { once: true });
    listTools().then(finish, () => finish([]));
  });
}

function toToolDefs(tools: AgentTool[]): ToolDef[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
}

/* ---------- 上下文预算（参考 c-code tokenBudget/compact 思路的简化版） ---------- */

/**
 * 只做消息条数窗口，不回改任何已入列消息的内容。
 * 此前的实现会在每轮请求前把较早的工具结果截成片段：历史字节随轮次变化，
 * 供应商前缀缓存从首个变化点起全部失效，每轮都在重付预填充。现在工具结果
 * 的大小在 executeToolCall 创建时就地定级（行内/截断/落盘句柄），入列后不变。
 */
/* ---------- 单轮模型调用（参考 c-code deps.callModel + 流式解析） ---------- */

interface TurnResult {
  message?: any;
  error?: AiError;
}

async function callOnce(opts: {
  messages: ChatMessage[];
  system: string;
  tools: ToolDef[];
  signal?: AbortSignal;
  onEvent?: (e: AgentEvent) => void;
}): Promise<TurnResult> {
  const { messages, system, tools, signal, onEvent } = opts;
  let content = '';
  const { message, aborted, error } = await chatCompleteStream(
    {
      messages: [{ role: 'system', content: system }, ...messages],
      tools: tools.length ? tools : undefined,
      // agent 每轮固定成本高：请求关闭深度思考；供应商强制思考（400）时 client 会自动回退默认
      disableThinking: true,
      signal,
    },
    {
      onDelta: (d: StreamDelta) => {
        if (d.content) {
          content += d.content;
          onEvent?.({ type: 'text_delta', delta: d.content });
        }
      },
    }
  );
  if (aborted) return {};
  // 透传具体失败原因（连接失败/流中断/HTTP 错误），不再吞成统一的“未返回有效结果”
  if (!message) return { error: error ?? new AiError('AI 服务未返回有效结果') };
  const calls = normalizeToolCalls(message.tool_calls);
  const toolCalls = calls.length
    ? calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } }))
    : undefined;
  const finalMsg: any = {
    role: 'assistant',
    content: content || null,
    tool_calls: toolCalls,
    finish_reason: message.finish_reason,
  };
  return { message: finalMsg };
}

/* ---------- 工具执行（参考 c-code toolExecution.ts 管线：查找→校验→执行→结果即消息） ---------- */

interface ToolExecutionPolicy {
  mode: AgentMode;
  approvalClient: ApprovalClient;
  taskId?: number;
}

function approvalDeniedMessage(reason: string): string {
  switch (reason) {
    case 'user_denied':
      return '用户拒绝了该操作，未执行。请说明你的方案，或提出替代做法，不要重复尝试同一操作。';
    case 'approval_timeout':
      return '等待用户确认超时，操作未执行。如需继续，请先向用户说明将要执行的操作，再重新尝试。';
    case 'request_aborted':
      return '请求已取消，操作未执行。';
    default:
      return `审批未通过（${reason || '未说明原因'}），操作未执行。`;
  }
}

async function executeToolCall(
  call: PendingToolCall,
  tools: AgentTool[],
  ctx: ToolContext,
  onEvent: ((e: AgentEvent) => void) | undefined,
  inlineCap: number,
  policy: ToolExecutionPolicy,
): Promise<ChatMessage> {
  const tool = findTool(tools, call.name);
  const parsed = safeParseArgs(call.args);
  onEvent?.({
    type: 'tool_start',
    tool_call_id: call.id,
    name: call.name,
    input: parsed.ok ? parsed.input : {},
  });
  let result: ToolResult = { success: false, error: '工具调用失败' };
  let auditedRisk: AgentToolRisk | undefined;
  if (ctx.signal?.aborted) {
    result = { success: false, error: '工具调用已取消' };
  } else if (!tool) {
    result = { success: false, error: `未知工具「${call.name}」，请从提供的工具列表中选择` };
  } else if (!parsed.ok) {
    result = { success: false, error: '工具参数不是合法 JSON，请重新构造参数后调用' };
  } else {
    try {
      const permission = authorizeTool(tool, parsed.input, ctx, {
        mode: policy.mode,
        approvalClient: policy.approvalClient,
      });
      let approved = permission.decision === 'allow';
      if (permission.decision === 'deny') {
        result = { success: false, error: `工具访问被拒绝：${permissionDeniedMessage(permission.reason)}` };
      } else if (permission.decision === 'ask') {
        const ticket = await createApprovalRequest({
          projectId: ctx.projectId,
          ownerUserId: ctx.userKey,
          ownerName: ctx.userId,
          taskId: policy.taskId,
          toolName: call.name,
          toolInput: parsed.input,
          risk: permission.risk,
          signal: ctx.signal,
        }, asyncDb);
        onEvent?.({
          type: 'approval_request',
          approval_id: ticket.id,
          tool_call_id: call.id,
          name: call.name,
          input: parsed.input,
          risk: permission.risk,
          expires_at: ticket.expiresAt,
        });
        const outcome = await ticket.outcome;
        onEvent?.({ type: 'approval_resolved', approval_id: ticket.id, approved: outcome.approved, reason: outcome.reason });
        logAudit(
          ctx.userId || 'ai-agent',
          outcome.approved ? 'ai_tool_approval_approved' : 'ai_tool_approval_denied',
          `project:${ctx.projectId ?? ''}`,
          `${call.name} ${outcome.approved ? '已允许' : outcome.reason}`,
        );
        approved = outcome.approved;
        if (!approved) result = { success: false, error: approvalDeniedMessage(outcome.reason) };
      }
      if (approved) {
        auditedRisk = permission.risk === 'read' ? undefined : permission.risk;
        validateInput(tool.inputSchema, parsed.input);
        // 统一工具截止时间（guard/timeout-policy 模式）：任何工具都不能无限挂起循环。
        // 超时后底层调用继续静息运行，但结果替换为结构化超时错误喂回模型，由模型决定重试或绕行。
        const outcome = await withDeadline(() => tool.call(parsed.input, ctx), { signal: ctx.signal, timeoutMs: TOOL_TIMEOUT_MS });
        if (outcome.ok) {
          result = outcome.value;
        } else if (outcome.reason === 'timeout') {
          result = {
            success: false,
            error: `工具调用超时（${TOOL_TIMEOUT_MS / 1000} 秒未返回结果）。请缩小查询范围（如指定轮次/用例/条数上限）后重试，或改用其他工具获取该信息。`,
          };
        } else {
          result = { success: false, error: '工具调用已取消' };
        }
      }
    } catch (e: unknown) {
      if (e instanceof ToolInputError) {
        result = { success: false, error: e.message };
      } else {
        const message = e instanceof Error ? e.message : String(e);
        result = { success: false, error: `工具执行异常: ${message}` };
      }
    }
  }
  // 写操作与高危操作留痕（只读查询不写审计，避免刷屏）；审批结论已在等待分支单独留痕。
  if (auditedRisk) {
    logAudit(
      ctx.userId || 'ai-agent',
      'ai_tool_execute',
      `project:${ctx.projectId ?? ''}`,
      `${call.name} risk=${auditedRisk} ${result.success ? '成功' : '失败'}`,
    );
  }
  const output = result.success ? JSON.stringify(result.data) : result.error || '工具调用失败';
  onEvent?.({
    type: 'tool_result',
    tool_call_id: call.id,
    name: call.name,
    is_error: !result.success,
    output: output.length > 3000 ? output.slice(0, 3000) + '…（已截断）' : output,
  });
  return {
    role: 'tool',
    tool_call_id: call.id,
    content: shapeToolOutputForModel(call.name, output, inlineCap),
    is_error: !result.success,
    toolUseResult: result.success ? result.data : undefined,
  };
}

/**
 * 工具结果创建时就地定级，入列后永不回改：
 * - 未超行内配额：原样行内；
 * - 超基准上限（6000）：完整落盘为句柄，行内只给预览 + read_tool_result 读取说明，数据零丢失；
 * - 介于两者（仅运行后期小配额时出现）：截断到配额并提示缩小范围。
 */
function shapeToolOutputForModel(toolName: string, output: string, inlineCap: number): string {
  if (output.length <= inlineCap) return output;
  if (output.length > MAX_TOOL_OUTPUT_FOR_MODEL) {
    const { handle } = saveToolResult(toolName, output);
    return JSON.stringify({
      结果过长已落盘: true,
      来源工具: toolName,
      总字符数: output.length,
      句柄: handle,
      行内预览: output.slice(0, 1200),
      读取方式: '调用 read_tool_result：{"句柄": "<句柄>", "偏移": 0, "字符数": 6000} 分段读取全文，或传 "关键词" 直接定位相关片段',
    });
  }
  return output.slice(0, inlineCap) + `\n…（结果较长已截断，共 ${output.length} 字符；需要更多请缩小查询范围或分批查询）`;
}

/** 并发编排：只读工具成批并行、写工具独占串行（参考 c-code toolOrchestration.partitionToolCalls） */
async function runToolCalls(
  calls: PendingToolCall[],
  tools: AgentTool[],
  ctx: ToolContext,
  onEvent: ((e: AgentEvent) => void) | undefined,
  inlineCap: number,
  policy: ToolExecutionPolicy,
): Promise<ChatMessage[]> {
  const batches: PendingToolCall[][] = [];
  let currentBatch: PendingToolCall[] = [];
  for (const c of calls) {
    const tool = findTool(tools, c.name);
    const isReadOnly = tool?.isReadOnly?.(safeParseArgs(c.args).input) ?? false;
    currentBatch.push(c);
    if (!isReadOnly) {
      batches.push(currentBatch);
      currentBatch = [];
    }
  }
  if (currentBatch.length) batches.push(currentBatch);
  const out: ChatMessage[] = [];
  for (const batch of batches) {
    const results = await Promise.all(batch.map((c) => executeToolCall(c, tools, ctx, onEvent, inlineCap, policy)));
    out.push(...results);
  }
  return out;
}

/* ---------- 主循环（参考 c-code queryLoop：状态机 + 终止判定） ---------- */

/**
 * 轮次续停判定（纯函数，便于单测）：
 * - 总轮次达到硬顶 → 收尾（tooMany，注入预算耗尽提示）；
 * - 累计无产出轮次（工具全失败）烧完配额 → 收尾（tooMany）；
 * - 连续两轮全失败 → 快速止损收敛（注入失败说明提示，不算 tooMany）；
 * - 其余情况续跑。
 */
export function decideTurnContinuation(input: {
  totalTurns: number;
  hardTurnCap: number;
  stalledTurns: number;
  stalledTurnBudget: number;
  consecutiveAllFailedTurns: number;
}): { continueTurn: boolean; tooMany: boolean } {
  if (input.totalTurns >= input.hardTurnCap) return { continueTurn: false, tooMany: true };
  if (input.stalledTurns >= input.stalledTurnBudget) return { continueTurn: false, tooMany: true };
  if (input.consecutiveAllFailedTurns >= 2) return { continueTurn: false, tooMany: false };
  return { continueTurn: true, tooMany: false };
}

export async function runChat(params: AgentParams): Promise<ChatMessage[]> {
  // 每一轮交替执行模型输出和工具调用，直到模型给出最终答复。
  const { projectId, history, system, signal, userId, userKey, userRole, onEvent, mentionedSkills } = params;
  const stalledTurnBudget = params.maxTurns ?? MAX_TURNS;
  // 没有事件回调的入口（机器人、内部批处理）没有审批客户端：高危工具直接拒绝，不能挂起等待。
  const mode = normalizeAgentMode(params.mode);
  const approvalClient: ApprovalClient = params.approvalClient ?? (onEvent ? 'sse' : 'none');
  const executionPolicy: ToolExecutionPolicy = { mode, approvalClient, taskId: params.taskId };
  const toolCtx: ToolContext = { projectId, userId, userKey, userRole, signal };
  let tools: AgentTool[];
  let toolDefs: ToolDef[];
  let systemPrompt: string;
  try {
    // 稳定全量工具集：不再按“意图”裁剪工具。
    // 原意图门禁在用户换说法/短确认/多轮方案讨论时会隐藏写工具，模型因此误以为“没有写入接口”而拒绝干活；
    // 工具越权由控制平面在调用时逐次判定，不靠工具可见性兜底。
    tools = await buildAgentTools(projectId, toolCtx);
    // 只读规划模式：先按能力裁剪工具集，避免模型反复尝试会被拒绝的写操作
    if (mode === 'plan') tools = tools.filter(isToolAllowedInPlanMode);
    // 调用方可进一步收紧工具集（如微信通道只放行只读查询），在能力与通道过滤之后生效
    if (params.toolFilter) tools = params.toolFilter(tools);
    toolDefs = toToolDefs(tools);
    const lastUser = [...history].reverse().find((m) => m.role === 'user')?.content || '';
    systemPrompt = await buildSystemPrompt(projectId, lastUser, system, userKey, mentionedSkills, mode);
  } catch (e: unknown) {
    // 初始化失败也要关闭回合：错误即消息 + done 终态，避免调用方悬等
    const message = e instanceof AiError ? e.message : `Agent 初始化失败: ${e instanceof Error ? e.message : String(e)}`;
    repairOrphanToolCalls(history, onEvent);
    onEvent?.({ type: 'error', message });
    onEvent?.({ type: 'done', messages: history });
    return history;
  }

  let messages: ChatMessage[] = [...history];
  let compactionActive = false;
  if (params.compact !== false) {
    try {
      const prepared = await prepareConversation({
        projectId,
        history: [...history],
        fixedTokens: estimateTokens(systemPrompt) + estimateTokens(JSON.stringify(toolDefs)),
        taskId: params.taskId,
        userKey,
        conversationKey: `${projectId}:${userKey ?? 'anon'}:${hashPrefix(history.slice(0, 2))}`,
        signal,
        database: asyncDb,
        onCompacted: (info) => onEvent?.({ type: 'context_compacted', ...info }),
      });
      messages = prepared.messages;
      compactionActive = Boolean(prepared.state);
    } catch (e: unknown) {
      // 压缩是增强能力：失败不阻断对话，继续用未压缩历史（条数窗口兜底）
      console.log(`[ai-compact] prepare failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  let totalTurns = 0;
  let stalledTurns = 0;
  let consecutiveAllFailedTurns = 0;

  const nextTurn = async (msgs: ChatMessage[]): Promise<{ continueTurn: boolean; tooMany: boolean; allFailed: boolean }> => {
    if (signal?.aborted) return { continueTurn: false, tooMany: false, allFailed: false };
    const queryMessages = sanitizeMessageWindow(applyContextBudget(msgs, compactionActive));
    let turn: TurnResult;
    try {
      turn = await callOnce({ messages: queryMessages, system: systemPrompt, tools: toolDefs, signal, onEvent });
    } catch (e: unknown) {
      // 错误即消息：模型调用失败不中断，补发说明后收敛
      const errMsg = e instanceof AiError ? e.message : `AI 服务调用失败: ${e instanceof Error ? e.message : String(e)}`;
      repairOrphanToolCalls(msgs, onEvent);
      onEvent?.({ type: 'error', message: errMsg });
      return { continueTurn: false, tooMany: false, allFailed: false };
    }
    if (!turn.message) {
      if (signal?.aborted) return { continueTurn: false, tooMany: false, allFailed: false };
      // 错误即消息：补发错误说明（孤儿 tool_use 修复）+ 终止
      repairOrphanToolCalls(msgs, onEvent);
      onEvent?.({ type: 'error', message: turn.error?.message || 'AI 服务调用失败，请稍后重试' });
      return { continueTurn: false, tooMany: false, allFailed: false };
    }
    msgs.push(turn.message);
    const calls = normalizeToolCalls(turn.message.tool_calls);
    if (!calls.length) return { continueTurn: false, tooMany: false, allFailed: false };
    // 行内配额按"已有工具消息数"定级：后期收紧，抑制多轮大结果叠加（只影响新结果，不改历史）
    const toolMessageCount = msgs.reduce((n, m) => n + (m.role === 'tool' ? 1 : 0), 0);
    const inlineCap = toolMessageCount >= LATE_RUN_TOOL_MESSAGES ? LATE_RUN_INLINE_CAP : MAX_TOOL_OUTPUT_FOR_MODEL;
    const toolMessages = await runToolCalls(calls, tools, toolCtx, onEvent, inlineCap, executionPolicy);
    msgs.push(...toolMessages);
    totalTurns++;
    const allFailed = toolMessages.length > 0 && toolMessages.every((m) => m.is_error);
    if (allFailed) {
      stalledTurns++;
      consecutiveAllFailedTurns++;
    } else {
      consecutiveAllFailedTurns = 0;
    }
    const decision = decideTurnContinuation({ totalTurns, hardTurnCap: HARD_TURN_CAP, stalledTurns, stalledTurnBudget, consecutiveAllFailedTurns });
    return { ...decision, allFailed };
  };

  for (;;) {
    const r = await nextTurn(messages);
    if (r.continueTurn) continue;
    // 终止收敛：注入"请总结"提示，让模型基于已有信息收尾（参考 c-code tokenBudget continuation）
    if (r.tooMany || r.allFailed) {
      const hint: ChatMessage = {
        role: 'user',
        isMeta: true,
        content:
          r.tooMany
            ? '已达到本轮任务的执行预算。请停止调用工具，直接基于已有信息总结回答用户的问题。'
            : '此前的工具调用全部失败。请停止尝试调用工具，直接基于已有信息回答，并说明工具调用失败的情况。',
      };
      try {
        // 收尾轮只允许生成最终文本，禁止再次产生无法执行的 tool_calls。
        const turn = await callOnce({ messages: sanitizeMessageWindow(applyContextBudget([...messages, hint], compactionActive)), system: systemPrompt, tools: [], signal, onEvent });
        if (turn.message) {
          messages.push(turn.message);
          repairOrphanToolCalls(messages, onEvent);
        }
        else onEvent?.({ type: 'error', message: turn.error?.message || 'AI 服务调用失败，请稍后重试' });
      } catch (e: unknown) {
        onEvent?.({ type: 'error', message: e instanceof AiError ? e.message : `AI 服务调用失败: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
    break;
  }

  onEvent?.({ type: 'done', messages });
  return messages;
}

/* ---------- 对话便捷入口（非流式，供 JSON 接口与旧调用方使用） ---------- */

export async function chat(projectId: number, history: ChatMessage[], opts?: { system?: string; signal?: AbortSignal }): Promise<ChatMessage[]> {
  return runChat({ projectId, history, system: opts?.system, signal: opts?.signal });
}

/* ---------- 三个 JSON 输出功能（保持对外签名不变） ---------- */

/* ---------- 用例 AI 理解与建议（详情页 / 执行页） ---------- */

/** AI 筛选版本用例：让 Agent 自主调用 query_cases 工具查询并筛选，最后输出 case_ids */
export async function selectVersionCases(params: {
  projectId: number;
  description: string;
  maxTurns?: number;
}): Promise<{ case_ids: number[]; reason: string }> {
  const system =
    '你是测试用例筛选专家。用户会给出筛选需求，请使用 query_cases 工具查询用例库（可多次查询、组合条件），' +
    '也可用 search_requirements 检索需求知识库核对。找出符合需求的用例。' +
    '最后只输出一个 JSON 对象（不要输出其他任何内容）：{"case_ids": [用例ID列表], "reason": "筛选理由与覆盖说明，简述采用了哪些条件"}。' +
    '要求：与需求直接相关的用例优先，包含必要的 P0/P1 用例；不确定的用例不要选入。';
  const chatResult = await runChat({
    projectId: params.projectId,
    history: [{ role: 'user', content: `请按以下需求从用例库中筛选用例：\n${params.description}` }],
    system,
    maxTurns: params.maxTurns ?? 10,
    // 筛选只查不写：即使模型误解意图，也不给它任何写入工具
    toolFilter: onlyReadOnlyTools,
  });
  const last = [...chatResult].reverse().find((m) => m.role === 'assistant');
  const text = String(last?.content || '');
  const j = extractJsonFromText(text);
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new AiError('AI 未能生成筛选结果，请调整描述后重试');
  const parsed = j as Record<string, unknown>;
  const ids = Array.isArray(parsed.case_ids) ? parsed.case_ids.map(Number).filter(Boolean) : [];
  if (!ids.length) throw new AiError('AI 未筛选出符合条件的用例，请调整描述后重试');
  return { case_ids: ids.slice(0, 500), reason: String(parsed.reason || '') };
}

export { analyzeCase, buildCaseInsightHash } from './caseInsight.js';
export type { CaseInsight } from './caseInsight.js';
