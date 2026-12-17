/**
 * AI 内部消息模型与事件类型
 * 设计参考 Claude Code 的 message 层：内部统一消息模型 + 发送前转换（normalizeMessagesForAPI）
 * 协议保持 OpenAI 兼容（chat/completions + tool_calls），工具结果即消息（error-as-message）
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: unknown;
}

/** OpenAI-compatible JSON schema subset used by agent tools. */
export interface JsonSchema {
  [key: string]: unknown;
  type?: string;
  description?: string;
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  enum?: JsonValue[];
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: JsonSchema;
  };
}

/** 会话图片附件引用：内部只保存附件 ID，storage_key/mime 由服务端水合后才用于读取文件。 */
export interface ChatImageRef {
  id: number;
  /** 展示用原始文件名 */
  name?: string;
  size?: number;
  mime?: string;
  /** 仅服务端水合后存在（指向 data/ai-attachments 下的文件），不下发给客户端 */
  storage_key?: string;
}

/** OpenAI 兼容消息（内部模型与协议一致） */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  /** 用户消息携带的图片附件（内部模型；发送前转换为 content 多模态数组） */
  images?: ChatImageRef[];
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  finish_reason?: string | null;
  /** 工具结果是否错误（内部标记，发 API 时转为内容前缀） */
  is_error?: boolean;
  /** 元消息（合成提示，如终止/恢复提示），发送前可剔除 */
  isMeta?: boolean;
  /** 工具原始输出对象（供前端展示，不发模型） */
  toolUseResult?: unknown;
}

/** 发给 OpenAI 兼容接口的内容分片（多模态） */
export type WireContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

/** 发送到 provider 的消息形态：文本消息仍是字符串，带图消息转 content 数组。 */
export interface WireMessage {
  role: ChatMessage['role'];
  content?: string | WireContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

/** 工具风险分级：read=只读查询、write=项目数据写入、destructive=删除/合并、external=外部服务副作用。 */
export type AgentToolRisk = 'read' | 'write' | 'destructive' | 'external';

/** 流式/对话过程中向调用方（路由层）推送的事件 */
export type AgentEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_start'; tool_call_id: string; name: string; input: JsonObject }
  | { type: 'tool_result'; tool_call_id: string; name: string; is_error: boolean; output: string }
  /** 高风险工具等待人工确认：客户端必须调用审批接口，服务端超时按拒绝处理。 */
  | {
      type: 'approval_request';
      approval_id: string;
      tool_call_id: string;
      name: string;
      input: JsonObject;
      risk: AgentToolRisk;
      expires_at: string;
    }
  | { type: 'approval_resolved'; approval_id: string; approved: boolean; reason: string }
  /** 较早对话已被摘要压缩（仅用于观测，消息展示层不消费）。 */
  | { type: 'context_compacted'; before_tokens: number; after_tokens: number; dropped_messages: number }
  | { type: 'done'; messages: ChatMessage[] }
  | { type: 'error'; message: string };

/** 工具结果（Tool 接口统一返回） */
export interface ToolResult {
  success: boolean;
  data?: unknown;
  error?: string;
}

/** 工具执行上下文 */
export interface ToolContext {
  projectId?: number;
  userId?: string;
  userKey?: number;
  userRole?: string;
  /** 贯穿一次 Agent 会话的取消信号，工具必须在长任务中及时响应。 */
  signal?: AbortSignal;
}

/** Agent 工具接口（参考 c-code src/Tool.ts：schema 自描述 + 能力声明 + 统一 call） */
export interface AgentTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  /** 是否只读（决定同轮可并行执行） */
  isReadOnly?: (input: JsonObject) => boolean;
  call: (input: JsonObject, ctx: ToolContext) => Promise<ToolResult> | ToolResult;
}
