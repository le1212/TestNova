/** MCP 服务管理：CRUD/启停/重连/测试/导入与已授权客户端。 */
import { http } from '../../../shared/api/client';

export function listMcps() {
  return http.get('/mcp');
}

export function createMcp(payload: Record<string, unknown>) {
  return http.post('/mcp', payload);
}

export function updateMcp(mcpId: number, payload: Record<string, unknown>) {
  return http.put(`/mcp/${mcpId}`, payload);
}

export function deleteMcp(mcpId: number) {
  return http.delete(`/mcp/${mcpId}`);
}

export function toggleMcp(mcpId: number, enabled: boolean) {
  return http.patch(`/mcp/${mcpId}/toggle`, { enabled });
}

export function reconnectMcp(mcpId: number) {
  return http.post(`/mcp/${mcpId}/reconnect`);
}

export function listAiMcpTools() {
  return http.get('/ai/mcp-tools');
}

export function testMcp(payload: Record<string, unknown>) {
  return http.post('/ai/mcp-test', payload);
}

export function importMcps(form: FormData) {
  return http.post('/mcp/import', form, { headers: { 'Content-Type': 'multipart/form-data' } });
}

export function listAuthorizedClients() {
  return http.get('/mcp-oauth/authorized-clients', { suppressErrorToast: true });
}

export function deleteAuthorizedClient(clientId: string) {
  return http.delete(`/mcp-oauth/authorized-clients/${encodeURIComponent(clientId)}`);
}

/** MCP OAuth 授权页：客户端信息读取与批准/拒绝。 */
export function readMcpOAuthClient(clientId: string) {
  return http.get<{ client_name?: string }>(`/mcp-oauth/clients/${encodeURIComponent(clientId)}`, {
    suppressErrorToast: true,
  });
}

export function approveMcpOAuth(payload: {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  state?: string;
  scope?: string;
}) {
  return http.post<{ redirect_url: string }>('/mcp-oauth/authorize/approve', payload);
}

export function denyMcpOAuth(payload: { client_id: string; redirect_uri: string; state?: string }) {
  return http.post<{ redirect_url: string }>('/mcp-oauth/authorize/deny', payload);
}
