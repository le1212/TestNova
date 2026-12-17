/**
 * Mock 数据面路由（免 JWT，对标 MeterSphere Mock 调用面：token 即凭据、URL 不可猜解）。
 * 挂载点必须在 serveWeb(app) 之前（index.ts），否则 GET 会被 SPA 回退成 index.html。
 * 管理面在 routes/mock.ts（全量鉴权）；本文件只做 HTTP 请求解包与响应写出，
 * 匹配、计数与延迟计算在 services/mock.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import type { JsonValue } from '../ai/types.js';
import { reply } from '../http/reply.js';
import * as mock from '../services/mock.js';

export const mockInvokeRouter = new Router({ prefix: '/mock' });

interface ParsedBody {
  raw: unknown;
  object: unknown;
}

/** 尽力解析 JSON 请求体；解析失败按纯文本处理（不阻断匹配）。 */
function parseRequestBody(ctx: AppContext): ParsedBody {
  const raw = ctx.request.body;
  if (raw === undefined || raw === null) return { raw: '', object: undefined };
  if (typeof raw === 'object') return { raw, object: raw };
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return { raw: parsed, object: parsed };
    } catch {
      return { raw, object: undefined };
    }
  }
  return { raw, object: undefined };
}

/** 未显式声明 Content-Type 时按 body_type 兜底（json 默认 application/json）。 */
const CONTENT_TYPES: Record<string, string> = {
  json: 'application/json; charset=utf-8',
  text: 'text/plain; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  html: 'text/html; charset=utf-8',
};

mockInvokeRouter.all('/:token/*path', async (ctx: AppContext) => {
  const token = String(ctx.params.token || '');
  const mockPath = `/${ctx.params.path ?? ''}`;
  const query = Object.fromEntries(
    Object.entries(ctx.query as Record<string, unknown>).map(([key, value]) => [key, String(value)])
  );
  const headers = Object.fromEntries(
    Object.entries(ctx.headers as Record<string, unknown>).map(([key, value]) => [key, String(value)])
  );
  const { raw: rawBody, object: bodyObject } = parseRequestBody(ctx);
  const bodyValue = (bodyObject ?? rawBody ?? null) as JsonValue;
  const result = await mock.invokeMock(token, { method: ctx.method, path: mockPath, query, headers, body: bodyValue });
  // 延迟响应必须 await：Koa 在处理器返回后立即结算响应，定时器里再写会晚于 404。
  if (result.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, result.delayMs));
  for (const [key, value] of Object.entries(result.headers || {})) {
    if (value !== undefined && value !== null) ctx.set(key, String(value));
  }
  if (!ctx.response.get('Content-Type')) {
    ctx.set('Content-Type', CONTENT_TYPES[result.bodyType] ?? CONTENT_TYPES.text);
  }
  reply(ctx, result.status, result.body);
});
