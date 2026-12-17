/** 用例生成客户端共用：幂等键与服务端业务错误文案。 */
import { errorText } from '../../../shared/lib/errorText';

export function clientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function generationErrorText(error: unknown, fallback: string): string {
  return errorText(error, fallback);
}
