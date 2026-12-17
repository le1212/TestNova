/** 响应写出助手：统一「状态码 + 响应体」原子赋值，避免状态与 body 分两步写时被下游覆盖。 */
import type { AppContext } from './context.js';

/** 写出指定状态与响应体，并返回响应体供 `return reply(...)` 使用。 */
export function reply(ctx: AppContext, status: number, body: unknown): unknown {
  ctx.status = status;
  ctx.body = body;
  return body;
}

/** Koa 对 body=null 会自动改写成 204；这些状态本身允许空体，交给 Koa 统一收尾。 */
const KOA_EMPTY_STATUSES = new Set([204, 205, 304]);

/** 仅写状态、不带响应体。非空语义状态（如 416）直接结束原生响应，避免被 Koa 改写成 204。 */
export function replyEmpty(ctx: AppContext, status: number): void {
  ctx.status = status;
  if (KOA_EMPTY_STATUSES.has(status)) {
    ctx.body = null;
    return;
  }
  ctx.respond = false;
  ctx.res.end();
}

/** 在保留已有显式状态码的前提下写响应体（Koa 未显式设状态时自动回 200）。 */
export function sendBody(ctx: AppContext, body: unknown): unknown {
  ctx.body = body;
  return body;
}
