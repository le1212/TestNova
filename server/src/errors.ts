/**
 * 共享业务异常：带 HTTP 状态码，路由层据此透出原始状态而不是统一 500。
 * 原先定义在 gitlab 路由内部，异步改造后多路由共用，上收到模块级避免第二份实现。
 */
export class ApiError extends Error {
  readonly status: number;
  /** 非默认响应体（错误码/字段口径与纯 message 不同时使用，如 invalid_backup）。 */
  readonly body?: Record<string, unknown>;

  constructor(status: number, message: string, body?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

/** 抛出 ApiError 的简写。 */
export function fail(status: number, message: string): never {
  throw new ApiError(status, message);
}
