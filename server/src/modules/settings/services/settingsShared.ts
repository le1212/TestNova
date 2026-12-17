/** 设置域应用服务共用类型与错误出口。 */
import { ApiError } from '../../../errors.js';
import type { AuthedUser } from '../../../auth.js';

export type SettingsActor = Pick<AuthedUser, 'id' | 'username' | 'display_name'>;

/** 统一错误体：保持各端点既有 `{ error, ... }` 形状，由全局错误中间件透出。 */
export function fail(status: number, body: Record<string, unknown>): never {
  throw new ApiError(status, String(body.error || body.message || '请求失败'), body);
}

export function actorName(actor: SettingsActor): string {
  return actor.display_name || actor.username || '';
}

