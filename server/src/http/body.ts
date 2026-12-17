/** 全局请求体解析：口径与迁移前一致——只解析 JSON，上限 50MB。 */
import bodyParser from '@koa/bodyparser';
import type { Middleware } from 'koa';

/**
 * 只把 JSON 请求交给解析器：@koa/bodyparser 会对非 JSON 请求也读取流，
 * 导致后续的表单解析与 multipart 上传拿到空请求体。按 Content-Type 前置分流。
 */
export function jsonBody(limit = '50mb'): Middleware {
  const parser = bodyParser({ enableTypes: ['json'], jsonLimit: limit });
  return async (ctx, next) => {
    if (!ctx.is('json')) return next();
    await parser(ctx, next);
  };
}

/** OAuth 等规范要求表单编码的端点单独挂载；全局仍只解析 JSON，保持迁移前行为。 */
export function formBody(limit = '56kb') {
  return bodyParser({ enableTypes: ['form'], formLimit: limit });
}
