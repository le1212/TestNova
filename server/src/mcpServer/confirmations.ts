/**
 * MCP 破坏性操作二次确认：服务端短期令牌，绑定「用户 + 工具 + 入参 + 时效」，单次使用。
 *
 * 为什么不用进程内 Promise 等待人工点击：MCP 是请求/响应通道，没有对话内的审批卡片；
 * 这里采用 MCP 客户端通用的两段式约定——首次调用只返回预览与令牌，用户确认后带令牌复调。
 * 令牌不落库（服务重启即失效，需重新确认），避免为一次性确认引入持久化表和清理任务。
 * 真正的防越权仍由工具内的项目/权限守卫负责；令牌只解决「一次误触就删数据」的问题。
 */
import { createHash, randomUUID } from 'node:crypto';
import type { JsonObject } from '../ai/types.js';
import { McpToolError } from './errors.js';
import type { McpToolContext } from './registry.js';

/** 确认窗口：足够用户阅读预览并回复，又不会让旧令牌长期可用。 */
const CONFIRM_TTL_MS = 10 * 60 * 1000;
/** 进程内待确认上限：防止反复调用刷内存，超出按创建时间淘汰最旧。 */
const MAX_PENDING = 200;

interface PendingConfirmation {
  token: string;
  userId: number;
  toolName: string;
  /** 入参（不含 confirm_token）的稳定哈希：参数一变令牌即失效。 */
  inputHash: string;
  createdAt: number;
  expiresAt: number;
}

const pending = new Map<string, PendingConfirmation>();

/** 递归按键排序后序列化：同一对象不同键序必须得到同一哈希。 */
function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) sorted[key] = stableValue(source[key]);
    return sorted;
  }
  return value;
}

function hashInput(input: JsonObject): string {
  const payload: JsonObject = { ...input };
  delete payload.confirm_token;
  return createHash('sha256').update(JSON.stringify(stableValue(payload))).digest('hex');
}

function prune(now = Date.now()): void {
  for (const [token, item] of pending) {
    if (item.expiresAt <= now) pending.delete(token);
  }
  if (pending.size <= MAX_PENDING) return;
  const overflow = [...pending.values()]
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, pending.size - MAX_PENDING);
  for (const item of overflow) pending.delete(item.token);
}

export interface ConfirmationTicket {
  token: string;
  /** ISO 时间，供调用方展示「多久内有效」。 */
  expiresAt: string;
}

/** 创建一个待确认令牌。同一用户重复发起会得到多个令牌，旧令牌在过期/使用前仍有效。 */
export function issueConfirmation(ctx: McpToolContext, toolName: string, input: JsonObject): ConfirmationTicket {
  prune();
  const now = Date.now();
  const token = randomUUID();
  pending.set(token, {
    token,
    userId: ctx.userId,
    toolName,
    inputHash: hashInput(input),
    createdAt: now,
    expiresAt: now + CONFIRM_TTL_MS,
  });
  return { token, expiresAt: new Date(now + CONFIRM_TTL_MS).toISOString() };
}

/**
 * 校验并消费令牌：用户、工具名、入参、时效全部匹配才放行；消费后立即失效。
 * 错误消息面向用户，说明下一步该怎么做。
 */
export function consumeConfirmation(ctx: McpToolContext, token: string, toolName: string, input: JsonObject): void {
  prune();
  if (!token.trim()) {
    throw new McpToolError('该操作需要二次确认：请先不带 confirm_token 调用一次获取预览，用户确认后再携带令牌执行');
  }
  const item = pending.get(token);
  if (!item) {
    throw new McpToolError('确认令牌无效或已过期，请重新发起并让用户确认');
  }
  if (item.userId !== ctx.userId) {
    throw new McpToolError('确认令牌不属于当前用户，请重新发起确认');
  }
  if (item.toolName !== toolName) {
    throw new McpToolError('确认令牌与当前工具不匹配，请重新发起确认');
  }
  if (item.expiresAt <= Date.now()) {
    pending.delete(token);
    throw new McpToolError('确认令牌已过期，请重新发起确认');
  }
  if (item.inputHash !== hashInput(input)) {
    throw new McpToolError('确认令牌与本次调用参数不一致（参数已变化），请重新确认');
  }
  pending.delete(token);
}

/** 仅供测试清理进程内令牌，生产代码不要调用。 */
export function resetConfirmationsForTest(): void {
  pending.clear();
}
