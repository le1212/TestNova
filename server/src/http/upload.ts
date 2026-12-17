/**
 * 上传中间件包装：把 multer 的拒收错误（超限/字段不符）转成带业务文案的 400，
 * 避免落进全局 500 的英文报错；其余异常原样上抛。
 */
import type { Middleware } from 'koa';
import multer from 'multer';
import { ApiError } from '../errors.js';
import type { AppContext, AppState } from './context.js';

export function guardUpload(
  middleware: Middleware<AppState, AppContext>,
  describe: (error: multer.MulterError) => ApiError,
): Middleware<AppState, AppContext> {
  return async (ctx, next) => {
    try {
      await middleware(ctx, next);
    } catch (error) {
      if (error instanceof multer.MulterError) throw describe(error);
      throw error;
    }
  };
}
