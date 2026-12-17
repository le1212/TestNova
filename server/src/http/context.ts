/** Koa 请求上下文：集中声明 state 扩展与解析后的请求体类型。 */
/// <reference types="koa__multer" />
import type { RouterContext } from '@koa/router';
import type { AuthedUser } from '../auth.js';

/** 请求级状态：由鉴权中间件与路由包装器写入，生命周期与单次请求一致。 */
export interface AppState {
  user?: AuthedUser;
  /** 路由包装器写入的诊断标签，异常日志据此定位业务域。 */
  routeLabel?: string;
  /** 开放 API 的 key 归属，由 authenticateApiKey 写入。 */
  apiKey?: { keyId: number; projectId: number };
  /** MCP OAuth 只读授权档与客户端溯源。 */
  mcpScope?: 'read';
  mcpClient?: string;
}

type BaseContext = RouterContext<AppState>;

/** 全局 JSON 解析器把请求体挂在 ctx.request.body；沿用迁移前按任意对象消费的口径。 */
export type AppContext = BaseContext & {
  request: BaseContext['request'] & { body?: any };
};
