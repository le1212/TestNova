/**
 * 路由包装器：给处理器打上业务域标签，异常统一冒泡到全局错误中间件。
 * Koa 原生捕获 async 异常，这里只承担诊断标签，不再重复 try/catch 与响应写出。
 */
import type { Middleware, Next } from 'koa';
import type { AppContext, AppState } from './context.js';

export type RouteHandler = (ctx: AppContext, next: Next) => Promise<unknown> | unknown;

export function route(label: string, handler: RouteHandler): Middleware<AppState, AppContext> {
  return async (ctx, next) => {
    ctx.state.routeLabel = label;
    await handler(ctx, next);
  };
}
