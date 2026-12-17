/** MCP 配置数据访问：只包含 SQL 与行映射。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface McpConfigRow {
  id: number;
  name: string;
  url: string;
  headers: string;
  env: string;
  transport_type: string;
  command: string;
  args: string;
  enabled: number;
  created_at?: string;
  updated_at?: string;
  connection_status?: string | null;
  connection_error?: string | null;
  refreshed_at?: string | null;
  tool_count: number;
  prompt_count: number;
  resource_count: number;
}

export interface McpConfigInput {
  name: string;
  url: string;
  headers: Record<string, unknown>;
  env: Record<string, unknown>;
  transport_type: string;
  command: string;
  args: string;
  enabled: number;
}

export async function listMcpConfigs(database: AsyncQueryable = asyncDb): Promise<McpConfigRow[]> {
  return database.all<McpConfigRow>(
    `SELECT m.*, c.status AS connection_status, c.error AS connection_error, c.refreshed_at,
      COALESCE(json_array_length(c.tools_json), 0) AS tool_count,
      COALESCE(json_array_length(c.prompts_json), 0) AS prompt_count,
      COALESCE(json_array_length(c.resources_json), 0) AS resource_count
     FROM mcp_configs m LEFT JOIN mcp_capabilities c ON c.mcp_id = m.id ORDER BY m.id DESC`,
  );
}

export async function findMcpConfigByName(
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(`SELECT id FROM mcp_configs WHERE name = ?`, [name]);
}

export async function findMcpConfigById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<McpConfigRow | undefined> {
  return database.get<McpConfigRow>(`SELECT * FROM mcp_configs WHERE id = ?`, [id]);
}

export async function insertMcpConfig(
  input: McpConfigInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO mcp_configs (name, url, headers, env, transport_type, command, args, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.name,
      input.url,
      JSON.stringify(input.headers),
      JSON.stringify(input.env),
      input.transport_type,
      input.command,
      input.args,
      input.enabled,
    ],
  );
  return result.lastInsertRowid;
}

export async function updateMcpConfig(
  id: number,
  input: McpConfigInput,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE mcp_configs SET name = ?, url = ?, headers = ?, env = ?, transport_type = ?, command = ?, args = ?, enabled = ?, updated_at = ? WHERE id = ?`,
    [
      input.name,
      input.url,
      JSON.stringify(input.headers),
      JSON.stringify(input.env),
      input.transport_type,
      input.command,
      input.args,
      input.enabled,
      updatedAt,
      id,
    ],
  );
}

export async function deleteMcpConfig(id: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM mcp_configs WHERE id = ?`, [id]);
}

export async function setMcpConfigEnabled(
  id: number,
  enabled: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE mcp_configs SET enabled = ?, updated_at = ? WHERE id = ?`, [enabled, updatedAt, id]);
}
