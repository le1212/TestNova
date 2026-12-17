/** MCP 写工具审计：业务库与工具审计双写。 */
import { logAuditAsync } from '../../modules/platform/public.js';
import type { McpToolContext } from '../registry.js';

export async function auditWrite(ctx: McpToolContext, action: string, target: string, detail: string): Promise<void> {
  await logAuditAsync(ctx.userName, action, target, detail, ctx.database);
  ctx.audit(action, detail);
}
