/** 服务端会话消息行 → 前端 ChatMsg（恢复历史任务与工作台共用同一映射）。 */
import type { ChatMsg } from './chatUtils';

export function mapWorkChatMessages(rows: any[] | null | undefined): ChatMsg[] {
  return (rows || []).map((item: any) => ({
    role: item.role,
    content: item.content,
    images: Array.isArray(item.images) && item.images.length ? item.images : undefined,
    toolCalls: item.toolCalls || [],
    createdAt: item.createdAt,
  }));
}
