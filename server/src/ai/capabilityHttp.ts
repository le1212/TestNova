/**
 * AI 能力的 HTTP 上下文适配：把请求身份、数据库与审计注入能力上下文，并统一能力错误响应。
 * 独立于 modules/ai 公开入口，供需求等模块路由复用，避免「模块 index → AI 路由 → 模块 index」的环。
 */
import type { AppContext } from '../http/context.js';
import { reply } from '../http/reply.js';
import { CapabilityError } from './capabilities/runner.js';
import type { CapabilityContext } from './capabilities/types.js';
import type { JsonObject } from './types.js';
import { buildCapabilityContext } from '../modules/ai/index.js';


/** 旧路由与统一入口共用：把请求身份、数据库、审计注入能力上下文。 */
export function capabilityContext(ctx: AppContext, payload: unknown, signal?: AbortSignal): CapabilityContext {
  const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as JsonObject : {};
  return buildCapabilityContext(ctx.state.user!, input, { signal });
}

/** 能力错误 → HTTP；未知错误只回通用文案，细节留在服务端日志。 */
export function sendCapabilityError(ctx: AppContext, error: unknown): void {
  if (error instanceof CapabilityError) {
    reply(ctx, error.status, { error: error.message, code: error.code });
    return;
  }
  console.error('[ai-capability] unexpected failure', error);
  reply(ctx, 500, { error: 'AI 能力执行失败，请稍后重试' });
}
