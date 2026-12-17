/** Agent 消息窗口与工具调用解析：上下文裁剪、孤儿 tool_use 修复、参数解析。 */
import type { AgentEvent, ChatMessage, JsonObject } from './types.js';

export const MAX_CONTEXT_MESSAGES = 40;
export const CONTEXT_HEAD_KEEP = 4;
export const MAX_CONTEXT_MESSAGES_COMPACTED = 80;

export function sanitizeMessageWindow(window: ChatMessage[]): ChatMessage[] {
  const safe: ChatMessage[] = [];
  for (let i = 0; i < window.length; i++) {
    const message = window[i];
    if (message.role === 'tool') continue;
    if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length) {
      const expected = new Set(message.tool_calls.map((call: any) => call.id));
      const results: ChatMessage[] = [];
      let j = i + 1;
      while (j < window.length && window[j].role === 'tool') {
        results.push(window[j]);
        if (window[j].tool_call_id) expected.delete(window[j].tool_call_id);
        j++;
      }
      if (expected.size) {
        i = j - 1;
        continue;
      }
      safe.push(message, ...results);
      i = j - 1;
      continue;
    }
    safe.push(message);
  }
  return safe;
}

export function applyContextBudget(messages: ChatMessage[], compactionActive = false): ChatMessage[] {
  const limit = compactionActive ? MAX_CONTEXT_MESSAGES_COMPACTED : MAX_CONTEXT_MESSAGES;
  if (messages.length <= limit) return sanitizeMessageWindow(messages);
  const head = messages.slice(0, CONTEXT_HEAD_KEEP);
  // 省略提示自身也占一条：tail 少取一条，最终窗口严格等于 limit
  const tail = messages.slice(-(limit - CONTEXT_HEAD_KEEP - 1));
  return [...head, { role: 'user', content: '…（较早的对话内容已省略，直接基于最近内容继续）…', isMeta: true }, ...tail];
}


export type PendingToolCall = { id: string; name: string; args: string };

export function normalizeToolCalls(rawCalls: any[] | undefined): PendingToolCall[] {
  return (rawCalls || []).map((call, index) => ({
    id: call.id || `call_${index}`,
    name: call.function?.name || '',
    args: call.function?.arguments || '',
  }));
}


/** 孤儿 tool_use 修复：为已产出但未执行的 tool_use 补发错误结果（参考 c-code yieldMissingToolResultBlocks） */
export function repairOrphanToolCalls(messages: ChatMessage[], onEvent?: (_e: AgentEvent) => void): void {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant' || !last.tool_calls?.length) return;
  const executed = new Set(
    messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)
  );
  for (const c of last.tool_calls as any[]) {
    if (executed.has(c.id)) continue;
    const output = '模型输出中断，该工具调用未能执行';
    messages.push({ role: 'tool', tool_call_id: c.id, content: output, is_error: true });
    onEvent?.({
      type: 'tool_result',
      tool_call_id: c.id,
      name: c.function?.name || 'unknown',
      is_error: true,
      output,
    });
  }
}


export function safeParseArgs(raw: unknown): { ok: boolean; input: JsonObject } {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { ok: true, input: raw as JsonObject };
  }

  const source = typeof raw === 'string' && raw ? raw : '{}';
  try {
    const value: unknown = JSON.parse(source);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return { ok: true, input: value as JsonObject };
    }
    return { ok: true, input: {} };
  } catch {
    return { ok: false, input: {} };
  }
}


