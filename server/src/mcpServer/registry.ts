/**
 * MCP 工具注册表与执行上下文。
 *
 * 对齐 capability runner 的注入模式：数据库与审计由调用方注入上下文，
 * 工具内不持有全局单例——HTTP 层注入真实 db/logAudit，测试注入隔离库。
 * 每个工具声明：名称、描述、输入 schema、处理器；权限校验在工具内显式调用
 * shared 守卫，保证「先鉴权再查询」的顺序不可能被绕过。
 */
import type { AsyncDatabase } from '../db/async.js';
import type { JsonSchema, JsonObject } from '../ai/types.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { validateInput, ToolInputError } from '../ai/tools.js';
import { McpToolError } from './errors.js';

export interface McpToolContext {
  userId: number;
  userName?: string;
  /** 调用方角色码：AI 能力执行需要按 admin/member 前置门禁（与 REST 统一入口同口径）。 */
  userRole?: string;
  /** 授权范围：'read' = 只读授权（工具层拒绝一切写操作）；缺省 = 完整授权。 */
  scope?: 'read';
  /** 发起调用的 MCP 客户端 ID（OAuth 动态注册生成），用于草稿等写入数据的溯源标记。 */
  mcpClient?: string;
  /** 由入口注入的数据库连接：HTTP 层用全局单例，测试用隔离内存库。 */
  database: AsyncDatabase;
  /** 审计回调由入口注入，注册表不直接依赖审计表。 */
  audit: (action: string, detail: string) => void;
}

export type McpToolCallResult = CallToolResult;

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  /** MCP 工具注解：声明只读/破坏性，AI 客户端据此自动决定哪些工具免审批直调。 */
  annotations?: Tool['annotations'];
  /** 处理器：入参已过 schema 校验；错误抛 McpToolError（用户可见）或普通 Error（内部异常）。 */
  call: (input: JsonObject, ctx: McpToolContext) => Promise<McpToolCallResult>;
}

/** 只读工具统一注解：本系统工具不访问开放网络，openWorldHint 恒为 false。 */
export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** 写入工具统一注解：会改数据但均为业务写（建/改），无删除语义，destructiveHint 恒为 false。 */
export const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

/**
 * 破坏性工具统一注解：删除/合并等不可逆或高影响动作。
 * 客户端据此弹出自己的确认；服务端仍强制要求二次确认令牌（confirmations.ts），两道闸缺一不可。
 */
export const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const;

export function resolveMcpToolContext(
  user: { id: number; display_name?: string; username?: string; role?: string },
  database: AsyncDatabase,
  audit: (action: string, detail: string) => void,
  options: { scope?: 'read'; mcpClient?: string } = {},
): McpToolContext {
  return {
    userId: user.id,
    userName: user.display_name || user.username,
    userRole: user.role,
    ...(options.scope ? { scope: options.scope } : {}),
    ...(options.mcpClient ? { mcpClient: options.mcpClient } : {}),
    database,
    audit,
  };
}

const definitions: McpToolDefinition[] = [];

export function registerMcpTool(definition: McpToolDefinition): void {
  const existing = definitions.find((item) => item.name === definition.name);
  if (existing) {
    throw new Error(`MCP 工具重名：${definition.name}`);
  }
  definitions.push(definition);
}

export function listMcpServerTools(): readonly McpToolDefinition[] {
  return definitions;
}

/** schema 校验 + 结构化错误：所有工具入参先过这一关再进 handler。 */
export async function callMcpTool(
  definition: McpToolDefinition,
  input: JsonObject,
  ctx: McpToolContext,
): Promise<McpToolCallResult> {
  // 只读授权强制：以注解为唯一读写依据，写入工具在此统一拦截（单个工具无法绕过）
  if (ctx.scope === 'read' && definition.annotations?.readOnlyHint !== true) {
    throw new McpToolError('该客户端为只读授权，不能执行写入操作；如需写入请在系统内重新授权为完整权限');
  }
  try {
    validateInput(definition.inputSchema, input);
  } catch (error) {
    if (error instanceof ToolInputError) {
      throw new McpToolError(error.message);
    }
    throw error;
  }
  return definition.call(input, ctx);
}

/** SDK Tool 形态转换：注册表 schema 与注解直接下发，符合 MCP tools/list 契约。 */
export function toSdkTools(list: readonly McpToolDefinition[]): Tool[] {
  return list.map((definition) => ({
    name: definition.name,
    description: definition.description,
    inputSchema: definition.inputSchema as Tool['inputSchema'],
    ...(definition.annotations ? { annotations: definition.annotations } : {}),
  }));
}
