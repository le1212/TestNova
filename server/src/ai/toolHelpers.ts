/** Agent 工具共用的小工具：项目上下文与失败结果。 */
import type { ToolContext, ToolResult } from './types.js';

export const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];

export function projectId(ctx: ToolContext): number | null {
  return ctx.projectId ? Number(ctx.projectId) : null;
}

export function fail(error: string): ToolResult {
  return { success: false, error };
}
