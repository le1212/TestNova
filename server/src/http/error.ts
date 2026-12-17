/**
 * 全局异常出口：分类状态码、按路由标签留痕、headersSent 时只记录不再写响应。
 * 业务异常（ApiError）保留原始状态与响应体；解析类 4xx（body 解析、上传拒收）按原状态透出。
 */
import type { Middleware } from 'koa';
import multer from 'multer';
import { ApiError } from '../errors.js';
import type { AppContext, AppState } from './context.js';

/** 从错误对象解出可对外使用的 HTTP 状态码；未声明状态的异常一律按 500 处理。 */
function resolveStatus(error: unknown): number {
  if (error instanceof ApiError) return error.status;
  const status = Number((error as { status?: unknown; statusCode?: unknown } | null)?.status
    ?? (error as { statusCode?: unknown } | null)?.statusCode);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}

/** 远端 MySQL/连接池故障统一转为可重试的 503，避免前端把基础设施故障当成业务 500 刷屏。 */
function databaseUnavailable(error: unknown): boolean {
  const code = String((error as { code?: unknown } | null)?.code || '');
  if ([
    'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE',
    'ER_NET_READ_INTERRUPTED', 'ER_NET_WRITE_INTERRUPTED', 'ER_GET_CONNECTION_QUEUE_LIMIT',
    'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_SEQUENCE_TIMEOUT',
  ].includes(code)) return true;
  // mysql2 连接池拒绝排队/无可用连接时抛的是没有 code 的普通 Error（lib/base/pool.js）。
  const message = error instanceof Error ? error.message : '';
  return /Queue limit reached|No connections available/i.test(message);
}

export function errorHandler(): Middleware<AppState, AppContext> {
  return async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      const status = resolveStatus(error);
      if (status >= 500) {
        console.error(`[${ctx.state.routeLabel || 'http'}] ${ctx.method} ${ctx.originalUrl} 未处理异常：`, error);
      }
      // 响应已开始写出（SSE/流式）时无法再改状态码，交给 Koa 的错误事件留痕。
      if (ctx.headerSent) {
        ctx.app.emit('error', error, ctx);
        return;
      }
      if (databaseUnavailable(error)) {
        ctx.status = 503;
        ctx.body = { error: '数据库暂时不可用，请稍后重试', code: 'database_unavailable' };
        return;
      }
      if (error instanceof multer.MulterError) {
        ctx.status = 400;
        ctx.body = { error: '上传失败，请检查文件大小与字段名' };
        return;
      }
      const message = error instanceof Error ? error.message : '服务器内部错误';
      // body 解析失败按前端可读文案返回，不把解析器内部位置信息透给调用方。
      let friendly = message;
      if (status === 400 && /JSON/i.test(message)) friendly = '请求体不是合法的 JSON';
      else if (status === 413) friendly = '请求体过大';
      ctx.status = status;
      ctx.body = error instanceof ApiError && error.body ? error.body : { error: friendly };
    }
  };
}
