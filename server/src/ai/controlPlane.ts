/**
 * Agent 控制平面：工具风险分级 + 权限三态判定。
 *
 * 判定结果回答三个问题：
 * - allow：直接执行；
 * - ask：需要人工确认（删除/合并、本地命令与文件写入），由审批通道决定，超时按拒绝处理；
 * - deny：直接拒绝（越权、只读规划模式、没有审批通道）。
 */
import type { AgentTool, AgentToolRisk, JsonObject, ToolContext } from './types.js';

export type { AgentToolRisk } from './types.js';

/** 对话模式：plan=只读规划、build=默认执行（高风险需确认）、yolo=全部放行（仅可信自动化场景）。 */
export type AgentMode = 'plan' | 'build' | 'yolo';

/** 审批通道：sse=可交互的流式对话；none=后台任务/机器人等无人值守入口。 */
export type ApprovalClient = 'sse' | 'none';

export type PermissionDecision = 'allow' | 'ask' | 'deny';

export interface AgentCapability {
  name: string;
  description: string;
  risk: AgentToolRisk;
  readOnly: boolean;
  requiresAdmin: boolean;
  requiresApproval: boolean;
  inputSchema: AgentTool['inputSchema'];
}

export interface ToolPermissionResult {
  decision: PermissionDecision;
  reason?: string;
  risk: AgentToolRisk;
}

export interface PermissionPolicy {
  mode?: AgentMode;
  approvalClient?: ApprovalClient;
}

const destructiveNames = new Set(['delete_cases', 'delete_module', 'merge_modules', 'merge_defect', 'remove_project_member']);
/** 即使不在 destructiveNames 内，本地命令与文件写入也必须人工确认（仅管理员可见）。 */
const approvalRequiredNames = new Set(['run_command', 'run_script', 'write_file']);
/** 只读规划模式下仍允许的内部状态工具：不触碰项目业务数据。 */
const planModeInternalTools = new Set(['update_todo_list', 'remember_note']);
const adminOnlyNames = new Set(['run_command', 'run_script', 'write_file']);

export function normalizeAgentMode(value: unknown): AgentMode {
  return value === 'plan' || value === 'yolo' ? value : 'build';
}

function inferRisk(tool: AgentTool): AgentToolRisk {
  if (destructiveNames.has(tool.name)) return 'destructive';
  if (tool.name.startsWith('mcp_') || tool.name.includes('external')) return 'external';
  if (tool.isReadOnly?.({}) === true) return 'read';
  return 'write';
}

function requiresApproval(tool: AgentTool, risk: AgentToolRisk, input?: JsonObject): boolean {
  if (risk === 'destructive' || approvalRequiredNames.has(tool.name)) return true;
  // 后台任务本身是普通写操作，但其中夹带 shell 命令时按命令执行处理
  return tool.name === 'task_create' && typeof input?.['命令'] === 'string' && String(input['命令']).trim().length > 0;
}

export function describeCapabilities(tools: AgentTool[]): AgentCapability[] {
  return tools.map((tool) => {
    const risk = inferRisk(tool);
    return {
      name: tool.name,
      description: tool.description,
      risk,
      readOnly: risk === 'read',
      requiresAdmin: adminOnlyNames.has(tool.name),
      requiresApproval: requiresApproval(tool, risk),
      inputSchema: tool.inputSchema,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export function capabilitySummary(tools: AgentTool[]) {
  const capabilities = describeCapabilities(tools);
  return {
    version: '1.1',
    architecture: 'plan-act-observe',
    generatedAt: new Date().toISOString(),
    counts: capabilities.reduce<Record<string, number>>((acc, item) => {
      acc[item.risk] = (acc[item.risk] || 0) + 1;
      return acc;
    }, {}),
    capabilities,
  };
}

/**
 * 集中权限判定（工具执行前唯一入口）：
 * 1. 请求已取消 → 拒绝；
 * 2. 管理员专属工具 → 角色校验；
 * 3. 只读规划模式 → 非只读工具拒绝（内部状态工具除外）；
 * 4. yolo → 放行；
 * 5. 删除/合并、本地命令与文件写入 → 有审批通道则 ask，否则拒绝（无人值守入口绝不能静默执行）。
 */
export function authorizeTool(
  tool: AgentTool,
  input: JsonObject,
  ctx: ToolContext,
  policy: PermissionPolicy = {},
): ToolPermissionResult {
  const risk = inferRisk(tool);
  if (ctx.signal?.aborted) return { decision: 'deny', reason: 'request_aborted', risk };
  if (adminOnlyNames.has(tool.name) && ctx.userRole !== 'admin') {
    return { decision: 'deny', reason: 'admin_role_required', risk };
  }
  const mode = normalizeAgentMode(policy.mode);
  if (mode === 'plan' && risk !== 'read' && !planModeInternalTools.has(tool.name)) {
    return { decision: 'deny', reason: 'plan_mode_read_only', risk };
  }
  if (mode === 'yolo') return { decision: 'allow', risk };
  if (requiresApproval(tool, risk, input)) {
    if (policy.approvalClient === 'sse') return { decision: 'ask', reason: 'approval_required', risk };
    return { decision: 'deny', reason: 'approval_client_unavailable', risk };
  }
  return { decision: 'allow', risk };
}

/** 只读规划模式的工具集：只暴露只读工具与内部状态工具，避免模型反复尝试被拒绝的写操作。 */
export function isToolAllowedInPlanMode(tool: AgentTool): boolean {
  return inferRisk(tool) === 'read' || planModeInternalTools.has(tool.name);
}

/** 内部只读运行（版本用例筛选、需求分析等）的工具集：只保留查询类，不暴露任何写入入口。 */
export function onlyReadOnlyTools(tools: AgentTool[]): AgentTool[] {
  return tools.filter((tool) => inferRisk(tool) === 'read');
}

/** 拒绝原因 → 面向用户/模型的说明（统一措辞，避免各处自造文案）。 */
export function permissionDeniedMessage(reason?: string): string {
  switch (reason) {
    case 'plan_mode_read_only':
      return '当前处于只读规划模式，不能修改项目数据。请先给出执行方案，用户切换到执行模式后再操作。';
    case 'admin_role_required':
      return '该操作仅管理员可用。';
    case 'approval_client_unavailable':
      return '该操作需要人工确认，但当前入口不支持交互审批（后台任务/机器人通道），已拒绝执行。';
    case 'request_aborted':
      return '请求已取消，操作未执行。';
    default:
      return '操作被权限策略拒绝。';
  }
}
