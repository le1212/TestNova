/** MCP 配置应用服务：参数归一化、校验、能力刷新与导入编排；SQL 在 repositories/mcp.ts。 */
import { now } from '../../../db.js';
import { ApiError } from '../../../errors.js';
import {
  invalidateServer,
  reconnectServer,
  refreshAllCapabilities,
  refreshCapabilities,
} from '../../../ai/mcp.js';
import * as mcp from '../repositories/mcp.js';

const transports = new Set(['http', 'sse', 'stdio']);

function normalizedTransport(value: unknown): 'http' | 'sse' | 'stdio' {
  return transports.has(String(value)) ? String(value) as 'http' | 'sse' | 'stdio' : 'http';
}

function configValues(body: any): mcp.McpConfigInput {
  const transport = normalizedTransport(body?.transport_type);
  return {
    name: String(body?.name || '').trim(),
    url: String(body?.url || '').trim(),
    headers: typeof body?.headers === 'object' && body.headers ? body.headers : {},
    env: typeof body?.env === 'object' && body.env ? body.env : {},
    transport_type: transport,
    command: String(body?.command || '').trim(),
    args: Array.isArray(body?.args) ? JSON.stringify(body.args.map(String)) : String(body?.args || ''),
    enabled: body?.enabled === false ? 0 : 1,
  };
}

function validateConfig(config: mcp.McpConfigInput): string | null {
  if (!config.name) return '服务名称必填';
  if (config.transport_type === 'stdio' && !config.command) return 'stdio 服务必须配置启动命令';
  if (config.transport_type !== 'stdio' && !config.url) return '远程 MCP 服务必须配置地址';
  return null;
}

function invalidConfig(message: string): never {
  throw new ApiError(400, message, { error: message });
}

function capabilityInput(id: number, config: mcp.McpConfigInput) {
  return {
    id,
    name: config.name,
    url: config.url,
    headers: JSON.stringify(config.headers),
    env: JSON.stringify(config.env),
    enabled: config.enabled,
    transport_type: config.transport_type,
    command: config.command,
    args: config.args,
  };
}

export async function listConfigs(): Promise<mcp.McpConfigRow[]> {
  return mcp.listMcpConfigs();
}

export async function createConfig(body: any): Promise<{ id: number; capability: unknown }> {
  const config = configValues(body);
  const error = validateConfig(config);
  if (error) invalidConfig(error);
  const id = await mcp.insertMcpConfig(config);
  const capability = config.enabled ? await refreshCapabilities(capabilityInput(id, config)) : null;
  return { id, capability };
}

export async function updateConfig(id: number, body: any): Promise<{ ok: true; capability: unknown }> {
  const config = configValues(body);
  const error = validateConfig(config);
  if (error) invalidConfig(error);
  await mcp.updateMcpConfig(id, config, now());
  invalidateServer(id);
  const capability = config.enabled ? await reconnectServer(id) : null;
  return { ok: true, capability };
}

export async function deleteConfig(id: number): Promise<{ ok: true }> {
  invalidateServer(id);
  await mcp.deleteMcpConfig(id);
  return { ok: true };
}

export async function toggleConfig(id: number, enabled: boolean): Promise<{ ok: true; capability: unknown }> {
  const flag = enabled ? 1 : 0;
  await mcp.setMcpConfigEnabled(id, flag, now());
  invalidateServer(id);
  const capability = flag ? await reconnectServer(id) : null;
  return { ok: true, capability };
}

export async function reconnect(id: number): Promise<unknown> {
  const snapshot = await reconnectServer(id);
  if (!snapshot) throw new ApiError(404, 'MCP 服务不存在', { error: 'MCP 服务不存在' });
  return snapshot;
}

export async function refreshAll(): Promise<unknown> {
  return refreshAllCapabilities();
}

export async function importConfigs(file: { buffer: Buffer }): Promise<{
  imported: string[];
  rejected: Array<{ name: string; error: string }>;
  servers: unknown;
}> {
  let json: any;
  try {
    json = JSON.parse(file.buffer.toString('utf-8'));
  } catch {
    throw new ApiError(400, 'MCP 配置不是有效 JSON', { error: 'MCP 配置不是有效 JSON' });
  }
  const servers = json?.mcpServers || json?.servers || json;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    throw new ApiError(400, '未找到 mcpServers 配置对象', { error: '未找到 mcpServers 配置对象' });
  }
  const imported: string[] = [];
  const rejected: Array<{ name: string; error: string }> = [];
  for (const [name, raw] of Object.entries(servers)) {
    const source: any = raw || {};
    const transport = source.type === 'sse' || source.transport === 'sse' ? 'sse' : source.command ? 'stdio' : 'http';
    const config = configValues({
      name,
      url: source.url,
      headers: source.headers || source.envHeaders,
      env: source.env,
      transport_type: transport,
      command: source.command,
      args: source.args,
      enabled: true,
    });
    const error = validateConfig(config);
    if (error) {
      rejected.push({ name, error });
      continue;
    }
    const existing = await mcp.findMcpConfigByName(config.name);
    if (existing) {
      await mcp.updateMcpConfig(existing.id, config, now());
      invalidateServer(existing.id);
    } else {
      await mcp.insertMcpConfig(config);
    }
    imported.push(config.name);
  }
  const snapshots = await refreshAllCapabilities();
  return { imported, rejected, servers: snapshots };
}
