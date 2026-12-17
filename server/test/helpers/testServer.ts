/**
 * 测试用 HTTP 服务：与生产同构（全局错误处理 + JSON 解析 + 路由前缀），
 * 路由实例自带挂载前缀，测试只需按顺序传入。
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Koa from 'koa';
import type Router from '@koa/router';
import { errorHandler } from '../../src/http/error.js';
import { jsonBody } from '../../src/http/body.js';

export interface TestServer {
  server: Server;
  baseUrl: string;
  close: () => Promise<void>;
}

export async function startTestServer(
  routers: Router[],
  options: { jsonLimit?: string } = {},
): Promise<TestServer> {
  const app = new Koa();
  app.silent = true;
  app.use(errorHandler());
  app.use(jsonBody(options.jsonLimit ?? '10mb'));
  for (const router of routers) app.use(router.routes());
  // 与生产一致：未命中的 API 返回 JSON 404，便于断言错误码。
  app.use(async (ctx) => {
    if (ctx.path.startsWith('/api/')) {
      ctx.status = 404;
      ctx.body = { error: 'not_found' };
    }
  });

  const server = app.listen(0);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const { port } = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
