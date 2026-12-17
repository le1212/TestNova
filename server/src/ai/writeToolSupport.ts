/** Agent 写工具的用户上下文与用例步骤辅助（无数据访问）。 */
import { splitSteps } from '../modules/cases/index.js';
import type { ToolContext } from './types.js';

/** 用例库里的 steps 是 JSON 数组文本，不能直接交给按行拆分的 splitSteps。 */
export function storedSteps(row: { steps?: unknown }): string[] {
  try {
    const parsed = JSON.parse(String(row.steps || '[]'));
    if (Array.isArray(parsed)) return parsed.map((step) => String(step));
  } catch {
    // 历史脏数据退回按行拆分
  }
  return splitSteps(row.steps);
}

/** 用例编辑权限：管理员或用例负责人（与用例库接口的 canEditCaseUser 语义一致）。 */
export function mayWriteAiCase(ctx: ToolContext, author: string | null | undefined): boolean {
  if (ctx.userRole === 'admin') return true;
  const owner = String(author || '').trim();
  return Boolean(owner) && owner === String(ctx.userId || '').trim();
}

/** 构造路由层服务函数期望的最小用户对象（id 为数字主键）。 */
export function aiActor(ctx: ToolContext) {
  return { id: ctx.userKey ?? null, display_name: ctx.userId || 'AI Agent', username: ctx.userId || 'ai-agent', role: ctx.userRole || 'member' };
}

/** 与用例路由同口径的编辑权限对象：canEditCaseUser 依赖数字主键与 display_name。 */
export function aiActingUser(ctx: ToolContext) {
  return { ...aiActor(ctx), id: ctx.userKey ?? 0 };
}
