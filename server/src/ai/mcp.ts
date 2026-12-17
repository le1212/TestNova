/**
 * MCP 客户端：连接管理、工具发现、工具调用
 * - 会话按配置快照版本失效（修改配置后自动重连）
 * - 工具名 `mcp__server__tool` 命名空间 + 原名别名
 * - 错误分类（auth / timeout / session_expired / network），session 过期自动重连一次
 * - 支持 Streamable HTTP 与 stdio 两种传输
 */

import { listMcpConfigs as listMcpConfigRows } from '../modules/mcp/public.js';
import type { JsonObject, JsonSchema, ToolResult } from './types.js';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { findMcpCapabilityCache, upsertMcpCapabilityConnected, upsertMcpCapabilityError } from '../modules/ai/index.js';

type McpRawTool = { name?: string; description?: string; inputSchema?: JsonSchema };
type McpToolList = { tools?: McpRawTool[] };
type McpPrompt = { name: string; description?: string };
type McpResource = { uri: string; name?: string; description?: string };
type McpCapabilityCacheRow = { prompts_json?: string; resources_json?: string };
type McpContentPart = { type?: string; text?: string; mimeType?: string; resource?: { uri?: string }; uri?: string };

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface McpToolInfo {
  name: string;
  fullName: string;
  description: string;
  inputSchema: JsonSchema;
}

export interface McpServerTools {
  server: string;
  transport: string;
  tools: McpToolInfo[];
  prompts?: { name: string; description: string }[];
  resources?: { uri: string; name: string; description: string }[];
  error?: string;
}

export type McpErrorKind = 'auth' | 'timeout' | 'network' | 'session_expired' | 'not_found' | 'server' | 'config';

export class McpError extends Error {
  kind: McpErrorKind;
  serverName: string;
  constructor(kind: McpErrorKind, serverName: string, message: string) {
    super(message);
    this.kind = kind;
    this.serverName = serverName;
  }
}

export interface McpConfigRow {
  id: number;
  name: string;
  url: string;
  headers: string;
  enabled: number;
  transport_type?: string;
  command?: string;
  args?: string;
  env?: string;
}

export interface McpCapabilitySnapshot {
  mcp_id: number;
  tools: McpToolInfo[];
  prompts: { name: string; description: string }[];
  resources: { uri: string; name: string; description: string }[];
  status: string;
  error: string | null;
  refreshed_at: string;
}

interface McpSession {
  server: Client;
  snapshot: string;
  version: number;
}

const sessions = new Map<number, McpSession>();
const TOOL_TIMEOUT_MS = 60000;

export async function getMcpConfigs(): Promise<McpConfigRow[]> {
  return (await listMcpConfigRows())
    .filter((row) => Number(row.enabled) === 1)
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((row) => row as unknown as McpConfigRow);
}

export async function getAllMcpConfigs(): Promise<McpConfigRow[]> {
  return (await listMcpConfigRows()).map((row) => row as unknown as McpConfigRow);
}

/** 配置快照：任一字段变化都视为新版本（参考 c-code memoize 失效策略） */
function configSnapshot(cfg: McpConfigRow): string {
  return JSON.stringify({
    url: cfg.url,
    headers: cfg.headers,
    transport_type: cfg.transport_type || 'http',
    command: cfg.command || '',
    args: cfg.args || '',
    env: cfg.env || '{}',
  });
}

function parseArgs(args?: string): string[] {
  try {
    const parsed = JSON.parse(args || '');
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {}
  return (args || '').split(/\s+/).filter(Boolean);
}

/** 使某个服务的会话失效（配置修改/删除/停用后调用） */
export function invalidateServer(id: number): void {
  const s = sessions.get(id);
  if (s) {
    try {
      s.server.close().catch(() => {});
    } catch {}
    sessions.delete(id);
  }
}

export function invalidateAllServers(): void {
  for (const id of [...sessions.keys()]) invalidateServer(id);
}

async function buildSession(cfg: McpConfigRow): Promise<McpSession> {
  const mod = await import('@modelcontextprotocol/sdk/client/index.js');
  const server = new mod.Client({ name: 'tcm-agent', version: '1.0.0' });
  let transport: Transport;
  const headers = JSON.parse(cfg.headers || '{}');
  if ((cfg.transport_type || 'http') === 'stdio') {
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    if (!cfg.command?.trim()) throw new McpError('config', cfg.name, 'stdio 传输需要配置启动命令（command）');
    const args = parseArgs(cfg.args);
    const configuredEnv = JSON.parse(cfg.env || '{}');
    transport = new StdioClientTransport({ command: cfg.command.trim(), args, env: { ...process.env, ...configuredEnv } });
  } else if (cfg.transport_type === 'sse') {
    if (!cfg.url?.trim()) throw new McpError('config', cfg.name, '缺少 SSE 服务地址');
    const { SSEClientTransport } = await import('@modelcontextprotocol/sdk/client/sse.js');
    transport = new SSEClientTransport(new URL(cfg.url.trim()), { requestInit: { headers } });
  } else {
    if (!cfg.url?.trim()) throw new McpError('config', cfg.name, '缺少服务地址');
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    transport = new StreamableHTTPClientTransport(new URL(cfg.url.trim()), { requestInit: { headers } });
  }
  await server.connect(transport);
  return { server, snapshot: configSnapshot(cfg), version: cfg.id };
}

function toCapabilityTools(list: McpToolList | undefined): McpToolInfo[] {
  return (list?.tools || []).map((tool) => ({
    name: tool.name || '',
    fullName: '',
    description: tool.description || '',
    inputSchema: tool.inputSchema || { type: 'object', properties: {} },
  }));
}

export async function refreshCapabilities(cfg: McpConfigRow): Promise<McpCapabilitySnapshot> {
  try {
    const session = await getSession(cfg);
    const [toolList, promptList, resourceList] = await Promise.all([
      session.server.listTools(),
      session.server.listPrompts?.().catch(() => ({ prompts: [] })) || Promise.resolve({ prompts: [] }),
      session.server.listResources?.().catch(() => ({ resources: [] })) || Promise.resolve({ resources: [] }),
    ]);
    const tools = toCapabilityTools(toolList as McpToolList).map((tool) => ({ ...tool, fullName: buildMcpToolName(cfg.name, tool.name) }));
    const prompts = ((promptList?.prompts || []) as McpPrompt[]).map((prompt) => ({ name: prompt.name, description: prompt.description || '' }));
    const resources = ((resourceList?.resources || []) as McpResource[]).map((resource) => ({ uri: resource.uri || '', name: resource.name || resource.uri || '', description: resource.description || '' }));
    await upsertMcpCapabilityConnected({
      mcpId: cfg.id,
      toolsJson: JSON.stringify(tools),
      promptsJson: JSON.stringify(prompts),
      resourcesJson: JSON.stringify(resources),
    });
    return { mcp_id: cfg.id, tools, prompts, resources, status: 'connected', error: null, refreshed_at: new Date().toISOString() };
  } catch (error: unknown) {
    const message = errorMessage(error);
    upsertMcpCapabilityError(cfg.id, message);
    return { mcp_id: cfg.id, tools: [], prompts: [], resources: [], status: 'error', error: message, refreshed_at: new Date().toISOString() };
  }
}

export async function refreshAllCapabilities(): Promise<McpCapabilitySnapshot[]> {
  const configs = await getAllMcpConfigs();
  return Promise.all(configs.map((config) => refreshCapabilities(config)));
}

export async function reconnectServer(id: number): Promise<McpCapabilitySnapshot | null> {
  const config = (await getAllMcpConfigs()).find((item) => item.id === id);
  if (!config) return null;
  invalidateServer(id);
  return refreshCapabilities(config);
}

export async function getSession(cfg: McpConfigRow): Promise<McpSession> {
  const snap = configSnapshot(cfg);
  const existing = sessions.get(cfg.id);
  if (existing && existing.snapshot === snap) return existing;
  if (existing) invalidateServer(cfg.id);
  const s = await buildSession(cfg);
  sessions.set(cfg.id, s);
  return s;
}

/** 工具名规范化：mcp__{server}__{tool}（参考 c-code buildMcpToolName） */
function normalizeServerPart(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'server';
}

export function buildMcpToolName(serverName: string, toolName: string): string {
  return `mcp__${normalizeServerPart(serverName)}__${toolName}`;
}

const MAX_MCP_RESULT_CHARS = 200_000;

/** 结果归一化：content 数组 / structuredContent / 截断（参考 c-code processMCPResult） */
function formatMcpResult(result: unknown): string {
  const parts: string[] = [];
  const payload = asRecord(result);
  const content = payload?.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      const c = asRecord(item) as McpContentPart | undefined;
      if (!c) continue;
      if (typeof c?.text === 'string') parts.push(c.text);
      else if (c?.type === 'image') parts.push(`[图片资源: ${c.mimeType || 'unknown'}（前端展示，不送入模型）]`);
      else if (c?.type === 'resource') parts.push(`[资源: ${c.resource?.uri || c.uri || ''}]`);
      else if (c?.type) parts.push(`[内容类型: ${c.type}]`);
    }
  }
  if (payload?.structuredContent !== undefined && payload?.structuredContent !== null) {
    try {
      parts.push(JSON.stringify(payload.structuredContent));
    } catch {}
  }
  let text = parts.join('\n').trim();
  if (text.length > MAX_MCP_RESULT_CHARS) {
    text = text.slice(0, MAX_MCP_RESULT_CHARS) + `\n…（结果过长已截断，共 ${parts.join('\n').length} 字符）`;
  }
  return text || '（工具无返回内容）';
}

function classifyError(e: unknown, serverName: string): McpError {
  const msg = errorMessage(e);
  if (/session|expired|invalid session|404/i.test(msg) && /session/i.test(msg)) {
    return new McpError('session_expired', serverName, msg);
  }
  if (/timeout|timed out|abort/i.test(msg)) return new McpError('timeout', serverName, msg);
  if (/unauthorized|forbidden|401|403|auth/i.test(msg)) return new McpError('auth', serverName, msg);
  if (/fetch failed|network|ECONNREFUSED|ENOTFOUND|socket/i.test(msg)) return new McpError('network', serverName, msg);
  return new McpError('server', serverName, msg);
}

/** 发现所有启用服务的工具 */
export async function listTools(): Promise<McpServerTools[]> {
  const configs = await getMcpConfigs();
  const results: McpServerTools[] = [];
  await Promise.all(
    configs.map(async (cfg) => {
      try {
        const s = await getSession(cfg);
        const list = await s.server.listTools() as McpToolList;
        const cached = await findMcpCapabilityCache(cfg.id);
        results.push({
          server: cfg.name,
          transport: cfg.transport_type || 'http',
          tools: (list.tools || []).map((t) => ({
            name: t.name || '',
            fullName: buildMcpToolName(cfg.name, t.name || 'tool'),
            description: t.description || '',
            inputSchema: t.inputSchema || { type: 'object', properties: {} },
          })),
          prompts: cached ? JSON.parse(cached.prompts_json || '[]') : [],
          resources: cached ? JSON.parse(cached.resources_json || '[]') : [],
        });
      } catch (e: unknown) {
        results.push({ server: cfg.name, transport: cfg.transport_type || 'http', tools: [], error: errorMessage(e) });
      }
    })
  );
  return results.sort((a, b) => a.server.localeCompare(b.server));
}

/** 注册为 Agent 工具（带命名空间 + 原名别名） */
export function toAgentTools(mcpTools: McpServerTools[]): { name: string; description: string; inputSchema: JsonSchema; serverName: string; originalName: string }[] {
  const out: { name: string; description: string; inputSchema: JsonSchema; serverName: string; originalName: string }[] = [];
  for (const s of mcpTools) {
    for (const t of s.tools) {
      out.push({
        name: t.fullName || buildMcpToolName(s.server, t.name),
        description: `${t.description || t.name}（来自 MCP 服务: ${s.server}）`,
        inputSchema: t.inputSchema || { type: 'object', properties: {} },
        serverName: s.server,
        originalName: t.name,
      });
    }
  }
  return out;
}

/** 按工具名路由到对应 MCP 服务并调用（参考 c-code callMCPToolWithUrlElicitationRetry） */
export async function callTool(name: string, args: JsonObject, signal?: AbortSignal): Promise<ToolResult> {
  const configs = await getMcpConfigs();
  const parseQualified = (n: string) => {
    const m = n.match(/^mcp__([a-z0-9_]+)__(.+)$/);
    return m ? { serverPart: m[1], tool: m[2] } : null;
  };
  const q = parseQualified(name);
  const candidates: McpConfigRow[] = [];
  for (const cfg of configs) {
    if (q && normalizeServerPart(cfg.name) === q.serverPart) {
      candidates.unshift(cfg);
      continue;
    }
    candidates.push(cfg);
  }
  if (q) {
    const target = candidates.find((c) => normalizeServerPart(c.name) === q.serverPart);
    if (target) return await callOnServer(target, q.tool, args, signal);
    return { success: false, error: `未找到 MCP 服务（工具 ${name}），请检查服务是否已启用` };
  }
  // 原名别名路由：第一个拥有该工具的服务
  for (const cfg of candidates) {
    try {
      const s = await getSession(cfg);
      const list = await s.server.listTools() as McpToolList;
      if ((list.tools || []).some((t) => t.name === name)) {
        return await callOnServer(cfg, name, args, signal);
      }
    } catch {
      continue;
    }
  }
  return { success: false, error: `工具 ${name} 未在任何已启用的 MCP 服务中找到` };
}

async function callOnServer(cfg: McpConfigRow, toolName: string, args: JsonObject, signal?: AbortSignal): Promise<ToolResult> {
  let attempts = 0;
  while (attempts < 2) {
    attempts++;
    try {
      const s = await getSession(cfg);
      const r: unknown = await withTimeout(s.server.callTool({ name: toolName, arguments: args ?? {} }), TOOL_TIMEOUT_MS, signal);
      const text = formatMcpResult(r);
      if (asRecord(r)?.isError) return { success: false, error: text || `工具 ${toolName} 执行失败` };
      return { success: true, data: text || `工具 ${toolName} 执行成功（无返回内容）` };
    } catch (e: unknown) {
      const err = e instanceof McpError ? e : classifyError(e, cfg.name);
      if (err.kind === 'session_expired' && attempts === 1) {
        invalidateServer(cfg.id);
        continue;
      }
      return { success: false, error: `调用 ${cfg.name} 的工具 ${toolName} 失败（${err.kind}）: ${err.message}` };
    }
  }
  return { success: false, error: `调用 ${cfg.name} 的工具 ${toolName} 失败` };
}

function withTimeout<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new McpError('timeout', 'mcp', '工具调用已取消'));
      return;
    }
    const onAbort = () => reject(new McpError('timeout', 'mcp', '工具调用已取消'));
    signal?.addEventListener('abort', onAbort, { once: true });
    const t = setTimeout(() => reject(new McpError('timeout', 'mcp', `工具调用超时（${ms / 1000}s）`)), ms);
    p.then((v) => {
      clearTimeout(t);
      signal?.removeEventListener('abort', onAbort);
      resolve(v);
    }).catch((e) => {
      clearTimeout(t);
      signal?.removeEventListener('abort', onAbort);
      reject(e);
    });
  });
}

/** 测试连接（支持 http / stdio） */
export async function testConnection(
  opts: { url?: string; headers?: Record<string, string>; name: string; transport_type?: string; command?: string; args?: string; env?: Record<string, string> }
): Promise<{ ok: boolean; error?: string; tools: string[] }> {
  const cfg: McpConfigRow = {
    id: -1,
    name: opts.name || 'probe',
    url: opts.url || '',
    headers: JSON.stringify(opts.headers || {}),
    enabled: 1,
    transport_type: opts.transport_type || 'http',
    command: opts.command || '',
    args: opts.args || '',
    env: JSON.stringify(opts.env || {}),
  };
  try {
    const s = await buildSession(cfg);
    const list = await s.server.listTools() as McpToolList;
    const names = (list.tools || []).map((t) => t.name || '');
    try {
      await s.server.close();
    } catch {}
    return { ok: true, tools: names };
  } catch (e: unknown) {
    return { ok: false, error: errorMessage(e), tools: [] };
  }
}
