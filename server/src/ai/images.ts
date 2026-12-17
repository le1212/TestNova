/**
 * AI 对话图片：内部消息里的图片引用 → provider 多模态 wire 格式。
 * 设计要点：
 * - 内部 ChatMessage 只保存附件 ID，读取文件前先由路由层做归属水合（防止枚举 ID 读到他人图片）。
 * - 图片以 base64 data URL 内联发送，provider 无需回连本服务（内网/本机部署同样可用）。
 * - 只有最近若干条带图消息进入上下文，更早的图片降级为文字说明，避免历史 base64 反复放大预填充。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AI_ATTACH_DIR, asyncDb, getSetting } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

import type { ChatImageRef, ChatMessage, WireContentPart, WireMessage } from './types.js';
import { findAiAttachmentsOwnedByIds } from '../modules/ai/index.js';

/** 单条消息最多携带的图片数（视觉模型对每轮图片量有实际成本约束） */
export const MAX_IMAGES_PER_MESSAGE = 4;
/** 进入模型上下文的带图消息条数：更早的图片只保留文字占位。 */
export const MAX_IMAGE_MESSAGES_IN_CONTEXT = 2;
/** 上传单张图片大小上限（MB） */
export const CHAT_IMAGE_MAX_MB = 10;
/** 支持的图片类型 */
export const CHAT_IMAGE_MIME_RE = /^image\/(png|jpe?g|webp|gif|bmp)$/i;

/** base64 化结果缓存：一个回合内 Agent 会多次调用模型，历史图片无需重复读盘与编码。 */
const dataUrlCache = new Map<number, string>();
const DATA_URL_CACHE_LIMIT = 16;

export function visionEnabled(): boolean {
  return getSetting('ai.vision_enabled') !== '0';
}

/** 图片未开启视觉能力时的统一提示（路由层与设置页共用）。 */
export function visionDisabledMessage(): string {
  return '当前已关闭图片理解：请在「设置 → AI 配置 → 安全与能力」开启后重试，或让管理员改用支持视觉的模型';
}

/** 附件文件名安全校验：与执行附件同一黑名单口径，防止路径穿越。 */
export function isSafeStorageKey(storageKey: string): boolean {
  return Boolean(storageKey) && storageKey !== '.' && storageKey !== '..' && !/[\\/:*?"<>|\0-\x1f\x7f]/.test(storageKey);
}

/** 读取附件文件并编码为 data URL；未水合（无 storage_key）、路径非法或文件缺失返回 null（该图片被跳过）。 */
export function chatImageDataUrl(ref: ChatImageRef): string | null {
  const storageKey = ref.storage_key;
  if (!storageKey || !isSafeStorageKey(storageKey)) return null;
  const cached = dataUrlCache.get(ref.id);
  if (cached) return cached;
  const file = join(AI_ATTACH_DIR, storageKey);
  if (!existsSync(file)) return null;
  try {
    const mime = CHAT_IMAGE_MIME_RE.test(ref.mime || '') ? ref.mime! : 'image/png';
    const dataUrl = `data:${mime};base64,${readFileSync(file).toString('base64')}`;
    if (dataUrlCache.size >= DATA_URL_CACHE_LIMIT) dataUrlCache.clear();
    dataUrlCache.set(ref.id, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}

/** 附件被删除后清掉缓存，避免后续请求继续内联已删图片。 */
export function forgetChatImage(id: number): void {
  dataUrlCache.delete(id);
}

/**
 * 路由层水合：把客户端传来的图片 ID 校验为该用户自己的附件，并补齐 storage_key/mime。
 * 未命中归属的 ID 直接丢弃（不报错），避免枚举他人附件。
 */
export async function hydrateChatImages(
  messages: ChatMessage[],
  ownerUserId?: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ messages: ChatMessage[]; imageCount: number }> {
  let imageCount = 0;
  if (!messages.some((m) => m.images?.length)) return { messages, imageCount };
  const ids = new Set<number>();
  for (const m of messages) {
    for (const ref of m.images || []) {
      if (Number.isInteger(ref?.id) && ref.id > 0) ids.add(ref.id);
    }
  }
  const owned = new Map<number, any>();
  if (ids.size && ownerUserId) {
    const rows = await findAiAttachmentsOwnedByIds(ownerUserId, [...ids], database);
    rows.forEach((row) => owned.set(Number(row.id), row));
  }
  const next = messages.map((m) => {
    const refs = (m.images || [])
      .map((ref) => owned.get(Number(ref?.id)))
      .filter(Boolean)
      .slice(0, MAX_IMAGES_PER_MESSAGE)
      .map((row: any) => ({
        id: Number(row.id),
        storage_key: row.storage_key,
        mime: row.mime,
        name: row.original_name,
        size: row.size,
      }));
    if (!refs.length && !m.images?.length) return m;
    imageCount += refs.length;
    return { ...m, images: refs.length ? refs : undefined };
  });
  return { messages: next, imageCount };
}

/**
 * 发送前转换：把带图消息的 content 由字符串改为多模态数组，其余消息保持字符串。
 * 只有最近 MAX_IMAGE_MESSAGES_IN_CONTEXT 条带图消息内联图片，更早的转为文字占位。
 */
export async function normalizeMessagesForAPI(messages: ChatMessage[]): Promise<{ messages: WireMessage[]; hasImages: boolean }> {
  const imageIndexes: number[] = [];
  messages.forEach((m, index) => {
    if (m.role === 'user' && m.images?.length) imageIndexes.push(index);
  });
  const included = new Set(imageIndexes.slice(-MAX_IMAGE_MESSAGES_IN_CONTEXT));
  let hasImages = false;
  const out = messages.map((m, index) => {
    const wire: WireMessage = {
      role: m.role,
      content: m.content ?? null,
      tool_calls: m.tool_calls,
      tool_call_id: m.tool_call_id,
    };
    if (!m.images?.length) return wire;
    if (!included.has(index)) {
      wire.content = `${m.content || ''}${m.content ? '\n\n' : ''}[用户此前随消息发送了 ${m.images.length} 张图片，为节省上下文已省略]`;
      return wire;
    }
    const parts: WireContentPart[] = [];
    if (m.content) parts.push({ type: 'text', text: m.content });
    for (const ref of m.images) {
      const dataUrl = chatImageDataUrl(ref);
      if (dataUrl) parts.push({ type: 'image_url', image_url: { url: dataUrl } });
    }
    if (!parts.some((part) => part.type === 'image_url')) {
      wire.content = `${m.content || ''}${m.content ? '\n\n' : ''}[图片附件读取失败或已删除，请让用户重新发送]`;
      return wire;
    }
    hasImages = true;
    wire.content = parts;
    return wire;
  });
  return { messages: out, hasImages };
}
