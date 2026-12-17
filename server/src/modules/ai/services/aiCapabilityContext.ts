/**
 * AI 能力上下文构造（服务层）：把连接、身份与审计收敛到一处。
 * 能力 runner 已切换为 AsyncQueryable，这里统一提供全局 asyncDb，路由/MCP 不再直接拿同步连接。
 */
import { asyncDb } from '../../../db.js';
import { logAuditAsync } from '../../platform/public.js';
import type { CapabilityContext } from '../../../ai/capabilities/types.js';
import type { JsonObject } from '../../../ai/types.js';

export interface CapabilityActor {
  id: number;
  display_name?: string | null;
  username?: string | null;
  role?: string;
}

export interface CapabilityContextOptions {
  signal?: AbortSignal;
  internal?: boolean;
  audit?: CapabilityContext['audit'];
}

export function buildCapabilityContext(
  actor: CapabilityActor,
  payload: JsonObject,
  options: CapabilityContextOptions = {},
): CapabilityContext {
  const name = actor.display_name || actor.username || String(actor.id);
  return {
    // 项目由能力的 resolveProjectId 解析；这里给 0 只是占位
    projectId: 0,
    userKey: actor.id,
    userName: name,
    userRole: actor.role,
    database: asyncDb,
    payload,
    signal: options.signal,
    internal: options.internal,
    audit: options.audit
      ?? ((action, detail, projectId) => {
        // 能力审计是旁路信息：失败记日志，不改变能力结果
        void logAuditAsync(name, action, `project:${projectId}`, detail)
          .catch((error) => console.error('[ai-capability] audit failed', error));
      }),
  };
}
