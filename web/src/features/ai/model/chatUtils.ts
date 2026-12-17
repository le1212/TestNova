import type { KeyboardEvent } from 'react';
import type { ChatImageRef } from '../lib/chatImages';

export interface ToolCallInfo {
  id?: string;
  name: string;
  input?: any;
  output?: string;
  is_error?: boolean;
  status: 'running' | 'done' | 'error';
}

/** 高风险工具的审批卡片状态：submitting 为本地提交中，其余与服务端判定一致。 */
export interface ToolApproval {
  id: string;
  toolCallId: string;
  name: string;
  input?: any;
  risk: string;
  status: 'pending' | 'submitting' | 'approved' | 'denied' | 'expired' | 'cancelled';
  reason?: string;
  expiresAt?: string;
}

export interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
  /** 用户消息随附的图片（仅保存附件 ID 与展示元信息） */
  images?: ChatImageRef[];
  toolCalls?: ToolCallInfo[];
  /** 本轮对话中出现的高风险操作审批（仅内存态，不参与会话落库） */
  approvals?: ToolApproval[];
  createdAt: string;
}

export type WorkMode = 'copilot' | 'test_design' | 'case_generation' | 'failure_analysis' | 'report';

export interface WorkTask {
  id: number;
  title: string;
  mode: WorkMode;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  createdAt: string;
  updatedAt?: string;
  finishedAt?: string;
  artifactData?: any;
}

function parseStoredDate(value?: string) {
  if (!value) return null;
  const parsed = new Date(value.includes('T') ? value : value.replace(' ', 'T'));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

// 与 c-code 的会话列表一致：列表显示最近活动，消息自身保留独立时间戳。
export function formatActivityTime(value?: string, now = Date.now()) {
  const date = parseStoredDate(value);
  if (!date) return '—';
  const diff = now - date.getTime();
  if (diff >= 0 && diff < 60_000) return '刚刚';
  if (diff >= 60_000 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff >= 3_600_000 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff >= 0 && diff < 7 * 86_400_000) return `${date.toLocaleDateString('zh-CN', { weekday: 'long' })} ${date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
  return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

export function formatExactMessageTime(value?: string) {
  const date = parseStoredDate(value);
  return date ? date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '—';
}

type ToolRunGroup = {
  key: string;
  name: string;
  calls: ToolCallInfo[];
  status: ToolCallInfo['status'];
  isError: boolean;
  output?: string;
};

export function isEmptyToolOutput(output?: string) {
  if (!output) return true;
  const value = output.trim();
  return !value || value === '[]' || value === '{}' || value === 'null';
}

export function summarizeToolOutput(output?: string, isError?: boolean) {
  if (isError) return '执行失败';
  if (isEmptyToolOutput(output)) return '未返回匹配数据';
  try {
    const value = JSON.parse(output || '');
    if (Array.isArray(value)) return `返回 ${value.length} 条数据`;
    if (value && typeof value === 'object') return '已返回结果';
  } catch {}
  return '已返回结果';
}

/** 原始结果展示格式：JSON 解析成功时缩进美化，便于阅读；非 JSON 文本原样展示 */
export function formatToolOutput(output?: string) {
  if (!output) return '';
  try {
    return JSON.stringify(JSON.parse(output), null, 2);
  } catch {}
  return output;
}

export interface OpenPageTarget {
  url: string;
  label?: string;
}

/** open_page 工具结果解析：返回要在新标签页打开的站内地址；非该工具或格式不符时返回 null。 */
export function extractOpenPageTarget(output?: string): OpenPageTarget | null {
  if (!output) return null;
  try {
    const record = JSON.parse(output) as { url?: unknown; label?: unknown } | null;
    if (record && typeof record === 'object' && !Array.isArray(record)
      && typeof record.url === 'string' && record.url.startsWith('/')) {
      return { url: record.url, label: typeof record.label === 'string' && record.label ? record.label : undefined };
    }
  } catch {}
  return null;
}

/** 在浏览器新标签页打开页面，返回是否被弹出拦截（SSE 回调不属于用户手势时可能发生）。 */
export function openPageInNewTab(target: OpenPageTarget): boolean {
  return !window.open(target.url, '_blank');
}

/** maintain_execution_case 成功结果的最小契约：执行页凭轮次与用例 ID 定向刷新本轮内容。 */
export interface ExecutionCaseUpdatePayload {
  round_id: number;
  case_id: number;
  snapshot_synced: boolean;
}

/** maintain_execution_case 工具结果解析：非该工具或格式不符时返回 null。 */
export function extractExecutionCaseUpdate(output?: string): ExecutionCaseUpdatePayload | null {
  if (!output) return null;
  try {
    const record = JSON.parse(output) as any;
    const roundId = Number(record?.round_id);
    const caseId = Number(record?.case_id);
    if (!Number.isInteger(roundId) || roundId <= 0) return null;
    if (!Number.isInteger(caseId) || caseId <= 0) return null;
    return { round_id: roundId, case_id: caseId, snapshot_synced: Boolean(record.snapshot_synced) };
  } catch {
    return null;
  }
}

/** 执行中维护用例成功后的跨组件广播：执行页据此定向刷新，避免整页重取丢失滚动与备注草稿。 */
export const EXECUTION_CASE_UPDATED_EVENT = 'tcm:execution-case-updated';

export function notifyExecutionCaseUpdated(payload: ExecutionCaseUpdatePayload): void {
  window.dispatchEvent(new CustomEvent<ExecutionCaseUpdatePayload>(EXECUTION_CASE_UPDATED_EVENT, { detail: payload }));
}

/** 工具轨迹的结果摘要：open_page 展示打开目标，其余沿用通用汇总。 */
export function toolResultSummary(name: string, output?: string, isError?: boolean) {
  if (name === 'open_page' && !isError) {
    const target = extractOpenPageTarget(output);
    if (target) return target.label ? `已打开「${target.label}」` : `已打开 ${target.url}`;
    return '已请求打开页面';
  }
  return summarizeToolOutput(output, isError);
}

export function groupToolRuns(calls: ToolCallInfo[]): ToolRunGroup[] {
  const groups = new Map<string, ToolRunGroup>();
  calls.forEach((call) => {
    const key = `${call.name}:${JSON.stringify(call.input || {})}`;
    const current = groups.get(key);
    if (current) {
      current.calls.push(call);
      current.isError = current.isError || Boolean(call.is_error);
      if (call.output !== undefined) current.output = call.output;
      return;
    }
    groups.set(key, {
      key,
      name: call.name,
      calls: [call],
      status: call.status,
      isError: Boolean(call.is_error),
      output: call.output,
    });
  });
  return [...groups.values()].map((group) => ({
    ...group,
    status: group.calls.some((call) => call.status === 'running')
      ? 'running'
      : group.calls.some((call) => call.status === 'error' || call.is_error)
        ? 'error'
        : 'done',
  }));
}

/**
* 部分模型在流式输出时会把 GFM 表格压成一行。
* 先根据表头列数恢复表格行，再交给 remark-gfm 解析。
 */
export function normalizeMarkdownTables(markdown: string) {
  return markdown.split('\n').map((line) => {
    if (!line.includes('|') || !/\|\s*:?-{3,}:?\s*\|/.test(line)) return line;
    const cells = line.split('|').map((cell) => cell.trim());
    if (!cells[0]) cells.shift();
    if (!cells[cells.length - 1]) cells.pop();
    const dividerStart = cells.findIndex((cell) => /^:?-{3,}:?$/.test(cell));
    if (dividerStart < 2) return line;
    const columns = dividerStart;
    const dividerCells = cells.slice(dividerStart, dividerStart + columns);
    if (dividerCells.length !== columns || !dividerCells.every((cell) => /^:?-{3,}:?$/.test(cell))) return line;
    const bodyCells = cells.slice(dividerStart + columns);
    if (bodyCells.length <= columns) return line;
    const formatRow = (row: string[]) => `| ${row.join(' | ')} |`;
    const rows: string[] = [formatRow(cells.slice(0, columns)), formatRow(dividerCells)];
    for (let index = 0; index < bodyCells.length; index += columns) {
      const row = bodyCells.slice(index, index + columns);
      if (row.length === columns) rows.push(formatRow(row));
    }
    return rows.join('\n');
  }).join('\n');
}

/** 回车发送、Shift+Enter 换行；中文输入法组词中的回车是选词，不发送。 */
export function enterToSend(onSend: () => void) {
  return (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    onSend();
  };
}

/** 提取输入中的 / 技能引用令牌（/ 后紧跟名称字符，允许中英文/数字/连字符） */
export function extractSkillMentions(text: string): string[] {
  const names = [...text.matchAll(/(^|\s)\/([\w\u4e00-\u9fa5-]{1,80})/g)].map((m) => m[2]);
  return [...new Set(names)];
}

/** SSE 流式对话（fetch + ReadableStream 解析，参考 c-code 的流式事件协议）。
 *  链路看门狗：服务端每 15 秒发送 SSE 心跳注释；连续 60 秒未收到任何字节即判定连接死亡，
 *  主动中断并抛出可读错误，避免 reader.read() 永久挂起让输入框卡在「流式中」。 */
export async function chatStream(opts: {
  // 增量解析 SSE，让工具执行进度先于最终答复显示出来。
  project_id?: number;
  /** 会话任务 ID：服务端据此保存上下文压缩状态与审批归属。 */
  task_id?: number;
  /** 对话模式：plan=只读规划、build=标准执行。 */
  mode?: 'plan' | 'build' | 'yolo';
  /** 审批通道：none=当前入口没有审批卡片（高危工具直接拒绝，不能绕过审批）。 */
  approval_client?: 'sse' | 'none';
  messages: { role: string; content: string; images?: { id: number }[] }[];
  /** 当前页面上下文（页面类型 + 表单快照），服务端注入系统提示，让 Agent 感知所在页面。 */
  page_context?: Record<string, unknown>;
  /** 输入中通过 / 引用的技能名，服务端注入系统提示并优先加载。 */
  skills?: string[];
  signal?: AbortSignal;
  onEvent: (e: any) => void;
}) {
  const STALL_TIMEOUT_MS = 60_000;
  const STALL_ERROR_MSG = 'AI 服务连接超时：超过 60 秒没有任何响应，已自动中断，请稍后重试';
  const ctrl = new AbortController();
  const onOuterAbort = () => ctrl.abort();
  if (opts.signal?.aborted) ctrl.abort();
  opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let stalled = false;
  const armStallWatchdog = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stalled = true;
      ctrl.abort();
    }, STALL_TIMEOUT_MS);
  };
  try {
    const res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${localStorage.getItem('tcm_token') || ''}`,
      },
      body: JSON.stringify({
        project_id: opts.project_id,
        task_id: opts.task_id,
        mode: opts.mode,
        approval_client: opts.approval_client,
        messages: opts.messages,
        page_context: opts.page_context,
        skills: opts.skills,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      let msg = '请求失败';
      try {
        msg = (await res.json()).error || msg;
      } catch {}
      throw new Error(msg);
    }
    if (!res.body) throw new Error('无响应流');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    armStallWatchdog();
    for (;;) {
      const { done, value } = await reader.read();
      if (stalled) throw new Error(STALL_ERROR_MSG);
      if (done) break;
      // 心跳注释行也计入链路存活；读到即重置看门狗
      armStallWatchdog();
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        let evt: any;
        try {
          evt = JSON.parse(data);
        } catch {
          continue;
        }
        opts.onEvent(evt);
      }
    }
  } catch (err: any) {
    // 用户主动中止保持 AbortError 语义；看门狗中止翻译为可读的超时错误
    if (stalled) throw new Error(STALL_ERROR_MSG);
    throw err;
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
    opts.signal?.removeEventListener('abort', onOuterAbort);
  }
}

/** 提交审批结论：走独立接口，不阻塞正在进行的 SSE 流；失败把可读原因抛给审批卡片。 */
export async function submitToolApproval(approvalId: string, approved: boolean): Promise<void> {
  const res = await fetch(`/api/ai/approvals/${encodeURIComponent(approvalId)}/decision`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${localStorage.getItem('tcm_token') || ''}`,
    },
    body: JSON.stringify({ approved }),
  });
  if (res.ok) return;
  let message = '审批提交失败，请重试';
  let body: any = null;
  try {
    body = await res.json();
    message = body?.error || message;
  } catch {}
  const error = new Error(message) as Error & { approvalClosed?: boolean; approvalStatus?: ToolApproval['status'] };
  // 409 = 已超时/已处理：卡片要落到终态，不能回到可再次点击的待确认状态
  error.approvalClosed = res.status === 409;
  if (error.approvalClosed) {
    // 服务端会带回真实终态（可能已被其他标签页审批为 approved/denied），前端不能一律显示「已超时」
    const status = body?.status;
    error.approvalStatus = status === 'approved' || status === 'denied' || status === 'cancelled' || status === 'expired'
      ? status
      : 'expired';
  }
  throw error;
}

export function serializeMsgs(msgs: ChatMsg[]): ChatMsg[] {
  return msgs.map(({ approvals: _approvals, ...m }) => ({
    ...m,
    toolCalls: m.toolCalls?.map((tc) => ({
      ...tc,
      output: tc.output && tc.output.length > 600 ? tc.output.slice(0, 600) + '…' : tc.output,
    })),
  }));
}

export type AiChatMode = 'plan' | 'build' | 'yolo';

export function agentModeOptions(canTrust: boolean): Array<{ label: string; value: AiChatMode }> {
  return canTrust
    ? [{ label: '执行', value: 'build' }, { label: '只读', value: 'plan' }, { label: '信任', value: 'yolo' }]
    : [{ label: '执行', value: 'build' }, { label: '只读', value: 'plan' }];
}

export function agentModeHint(mode: AiChatMode): string {
  if (mode === 'plan') return '只读规划：只查询分析，不修改项目数据';
  if (mode === 'yolo') return '完全信任：删除/合并等高危操作不再逐项确认，请仅在明确授权时使用';
  return '标准执行：删除、合并等高危操作会先请求确认';
}
