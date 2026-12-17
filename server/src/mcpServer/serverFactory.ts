/**
 * MCP Server 装配工厂：构建携带工具处理器的 Server 实例。
 *
 * HTTP 层与测试共用同一工厂（单一实现）：HTTP 挂 StreamableHTTPServerTransport，
 * 测试挂 InMemoryTransport，handler 装配完全一致。
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  InitializeRequestSchema,
  ListPromptsRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { callMcpTool, listMcpServerTools, toSdkTools, type McpToolContext } from './registry.js';
import { listMcpPrompts, renderMcpPrompt } from './prompts.js';
import { mcpResourceTemplates, mcpStaticResources, readMcpResource } from './resources.js';
import { McpToolError } from './errors.js';

export const SERVER_INFO = { name: 'tcm-mcp-server', version: '1.0.0' } as const;

/** 协议能力声明：构造函数与 initialize 响应共用同一份，避免两处漂移。 */
const SERVER_CAPABILITIES = { tools: { listChanged: false }, prompts: { listChanged: false }, resources: { listChanged: false } } as const;

export function buildMcpServer(context: McpToolContext): Server {
  const server = new Server(SERVER_INFO, { capabilities: SERVER_CAPABILITIES });

  server.setRequestHandler(InitializeRequestSchema, async (request) => {
    const clientInfo = request.params.clientInfo;
    context.audit('mcp_session_init', `客户端 ${clientInfo?.name || 'unknown'} ${clientInfo?.version || ''}`.trim());
    return {
      protocolVersion: request.params.protocolVersion,
      capabilities: SERVER_CAPABILITIES,
      serverInfo: SERVER_INFO,
    };
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: listMcpPrompts().map((prompt) => ({
      name: prompt.name,
      description: prompt.description,
      arguments: prompt.arguments,
    })),
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const messages = renderMcpPrompt(request.params.name, request.params.arguments || {});
    if (!messages) {
      throw new McpError(ErrorCode.InvalidParams, `未知指令模板：${request.params.name}`);
    }
    context.audit('mcp_prompt_read', request.params.name);
    return { messages };
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: mcpStaticResources }));

  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({ resourceTemplates: mcpResourceTemplates }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const content = await readMcpResource(request.params.uri, context);
    return { contents: [content] };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toSdkTools(listMcpServerTools()) }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const definition = listMcpServerTools().find((item) => item.name === toolName);
    if (!definition) {
      return { content: [{ type: 'text', text: `未知工具：${toolName}` }], isError: true };
    }
    const startedAt = Date.now();
    const audit = (outcome: string) =>
      context.audit('mcp_tool_call', `${toolName} ${outcome} ${Date.now() - startedAt}ms`);
    try {
      const result = await callMcpTool(definition, request.params.arguments || {}, context);
      audit(result.isError ? '失败' : '成功');
      return result;
    } catch (error) {
      if (!(error instanceof McpToolError)) {
        console.error(`[mcp-server] 工具 ${toolName} 执行异常：`, error);
      }
      audit(error instanceof McpToolError ? '拒绝' : '异常');
      const message = error instanceof McpToolError ? error.message : '工具执行失败，请稍后重试';
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  });

  return server;
}
