/**
 * AI 工作台会话引擎（模块级单例）。
 * 消息、流式 SSE、中止与任务落库都挂在模块作用域：路由切换（组件卸载）不中断进行中的会话，
 * 回到工作台时组件通过 useSyncExternalStore 订阅恢复快照并继续接收增量。
 * 产物（测试点/用例草稿等）仍归组件所有：会话落库时 artifact 字段传 null，
 * 服务端 COALESCE 保留既有产物，卸载期间产物不会丢失。
 */
import { createWorkTask, updateWorkTask } from '../../../entities/ai';
import {
  chatStream,
  extractExecutionCaseUpdate,
  extractOpenPageTarget,
  extractSkillMentions,
  notifyExecutionCaseUpdated,
  openPageInNewTab,
  serializeMsgs,
  submitToolApproval,
} from './chatUtils';
import { createTextReveal } from './textReveal';
import type { ChatImageRef } from '../lib/chatImages';
import type { AiChatMode, ChatMsg, ToolApproval, WorkTask } from './chatUtils';
import type { WorkbenchChatHost, WorkbenchChatSnapshot } from './workbenchChatTypes';
import { closePendingApprovals } from './approvalUtils';
export type { WorkbenchChatHost, WorkbenchChatSnapshot } from './workbenchChatTypes';
export { mapWorkChatMessages } from './messageMapping';

/** 对话模式类型定义在 chatUtils：两个入口与引擎共用同一份 union，不各写一份。 */
export type { AiChatMode } from './chatUtils';

let messages: ChatMsg[] = [];
let chatLoading = false;
let activeTaskId: number | null = null;
let sessionProjectId: number | undefined;
let chatMode: AiChatMode = 'build';
/** 本轮服务端已返回的完整文本（用于 done 事件只补后缀，避免历史重排）。 */
let receivedText = '';
let stoppedTaskId: number | null = null;
let abortCtrl: AbortController | null = null;
let host: WorkbenchChatHost | null = null;
const deletedTaskIds = new Set<number>();
const listeners = new Set<() => void>();
let snapshot: WorkbenchChatSnapshot = { messages, chatLoading, activeTaskId, sessionProjectId, mode: chatMode };

function emit() {
  snapshot = { messages: [...messages], chatLoading, activeTaskId, sessionProjectId, mode: chatMode };
  listeners.forEach((listener) => listener());
}

function updateMessages(updater: (prev: ChatMsg[]) => ChatMsg[]) {
  messages = updater(messages);
  emit();
}

/** 定位并更新审批卡片；审批只属于当前回合的助手消息，跨消息查找是为了容忍流式消息位置变化。 */
function updateApproval(approvalId: string, updater: (approval: ToolApproval) => ToolApproval) {
  updateMessages((prev) => {
    let changed = false;
    const next = prev.map((message) => {
      if (!message.approvals?.some((approval) => approval.id === approvalId)) return message;
      changed = true;
      return { ...message, approvals: message.approvals.map((approval) => approval.id === approvalId ? updater(approval) : approval) };
    });
    return changed ? next : prev;
  });
}

/* ---------- 打字机式增量揭示 ---------- */

const textReveal = createTextReveal((delta) => {
  updateMessages((prev) => {
    const next = [...prev];
    const last = next[next.length - 1];
    if (last?.role === 'assistant') next[next.length - 1] = { ...last, content: last.content + delta };
    return next;
  });
});

/* ---------- 任务持久化（带删除拦截与串行队列） ---------- */

let persistenceQueue: Promise<unknown> = Promise.resolve();

function persistTask(taskId: number, status?: WorkTask['status'], includeMemory = false) {
  const persist = async () => {
    // 任务已删除时跳过持久化，避免对已删任务 PUT 触发 404
    if (deletedTaskIds.has(taskId)) return;
    const taskMessages = messages.map((m) => ({ ...m, toolCalls: m.toolCalls?.map((call) => ({ ...call })) }));
    const assistantText = [...taskMessages].reverse().find((item) => item.role === 'assistant' && item.content.trim())?.content.trim() || '';
    const memory = includeMemory
      ? [host?.getArtifactSummary?.() || '', assistantText.slice(0, 3000)].filter(Boolean).join('\n\n')
      : undefined;
    try {
      const { data } = await updateWorkTask(taskId, {
        status,
        messages: serializeMsgs(taskMessages),
        artifact_data: null,
        artifact_summary: null,
        memory_summary: memory,
      });
      host?.onTaskUpdated(taskId, { status: data.status, updatedAt: data.updated_at });
    } catch {
      // 持久化失败不中断会话；组件挂载时的防抖持久化会兜底
    }
  };
  persistenceQueue = persistenceQueue.then(persist, persist).catch(() => undefined);
  return persistenceQueue;
}

/* ---------- 单轮流式回合 ---------- */

async function streamTurn(pid: number, content: string, history: ChatMsg[], pageContext?: Record<string, unknown>) {
  textReveal.clear();
  receivedText = '';
  messages = [...history, { role: 'assistant', content: '', toolCalls: [], createdAt: new Date().toISOString() }];
  chatLoading = true;
  emit();
  const ctrl = new AbortController();
  abortCtrl = ctrl;
  try {
    await chatStream({
      project_id: pid,
      task_id: activeTaskId ?? undefined,
      mode: chatMode,
      // 图片只传附件 ID，服务端校验归属后再水合为多模态内容
      messages: history.map((m) => ({
        role: m.role,
        content: m.content,
        images: m.images?.length ? m.images.map((image) => ({ id: image.id })) : undefined,
      })),
      // 当前页面上下文（页面类型 + 业务锚点），服务端注入系统提示，让 Agent 感知所在页面
      page_context: pageContext,
      skills: extractSkillMentions(content),
      signal: ctrl.signal,
      onEvent: (e: any) => {
        if (e.type === 'text_delta') {
          const delta = e.delta || '';
          receivedText += delta;
          textReveal.push(delta);
          return;
        }
        if (e.type === 'done') {
          const finalAssistant = [...(e.messages || [])].reverse().find((m: any) => m?.role === 'assistant');
          const finalContent = finalAssistant?.content || '';
          // 服务端会返回用于持久化的完整历史，只展示尚未通过增量事件到达的后缀，避免替换历史造成跳动。
          if (finalContent.startsWith(receivedText)) {
            const suffix = finalContent.slice(receivedText.length);
            receivedText += suffix;
            textReveal.push(suffix);
          }
          return;
        }
        if (e.type === 'approval_request') {
          const approval: ToolApproval = {
            id: String(e.approval_id || ''),
            toolCallId: String(e.tool_call_id || ''),
            name: String(e.name || ''),
            input: e.input,
            risk: String(e.risk || 'write'),
            status: 'pending',
            expiresAt: typeof e.expires_at === 'string' ? e.expires_at : undefined,
          };
          if (!approval.id) return;
          updateMessages((prev) => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (!last || last.role !== 'assistant') return prev;
            next[next.length - 1] = { ...last, approvals: [...(last.approvals || []), approval] };
            return next;
          });
          return;
        }
        if (e.type === 'context_compacted') {
          // 压缩是服务端上下文治理，展示层无需变化；显式忽略，避免无意义的重渲染
          return;
        }
        if (e.type === 'approval_resolved') {
          const status: ToolApproval['status'] = e.approved
            ? 'approved'
            : e.reason === 'approval_timeout'
              ? 'expired'
              : e.reason === 'request_aborted'
                ? 'cancelled'
                : 'denied';
          updateApproval(String(e.approval_id || ''), (approval) => ({ ...approval, status, reason: String(e.reason || '') }));
          return;
        }
        if (e.type === 'tool_result' && !e.is_error) {
          if (e.name === 'open_page') {
            const target = extractOpenPageTarget(e.output);
            if (target && openPageInNewTab(target)) host?.onOpenBlocked?.(target);
          }
          if (e.name === 'maintain_execution_case') {
            const payload = extractExecutionCaseUpdate(e.output);
            if (payload) notifyExecutionCaseUpdated(payload);
          }
        }
        updateMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (!last || last.role !== 'assistant') return prev;
          if (e.type === 'error') {
            if (!last.content && !last.toolCalls?.length) next[next.length - 1] = { ...last, content: `⚠️ ${e.message}` };
            else next[next.length - 1] = { ...last, content: `${last.content}\n\n⚠️ ${e.message}` };
          } else if (e.type === 'tool_start') {
            next[next.length - 1] = {
              ...last,
              toolCalls: [...(last.toolCalls || []), { id: e.tool_call_id, name: e.name, input: e.input, status: 'running' }],
            };
          } else if (e.type === 'tool_result') {
            next[next.length - 1] = {
              ...last,
              toolCalls: (last.toolCalls || []).map((tc) =>
                tc.id === e.tool_call_id ? { ...tc, output: e.output, is_error: e.is_error, status: 'done' } : tc
              ),
            };
          }
          return next;
        });
      },
    });
    await textReveal.wait();
  } catch (err: any) {
    textReveal.clear();
    updateMessages((prev) => {
      const next = [...prev];
      const last = next[next.length - 1];
      if (err?.name === 'AbortError') {
        if (last?.role === 'assistant' && !last.content && !last.toolCalls?.length) next.pop();
        else if (last?.role === 'assistant') next[next.length - 1] = { ...last, content: `${last.content}\n\n（已中止）` };
      } else {
        if (last?.role === 'assistant' && !last.content && !last.toolCalls?.length) next.pop();
        next.push({ role: 'assistant', content: `⚠️ ${err.message}`, createdAt: new Date().toISOString() });
      }
      return next;
    });
  } finally {
    chatLoading = false;
    abortCtrl = null;
    updateMessages((prev) => closePendingApprovals(prev));
    emit();
  }
}

/* ---------- 对外 API ---------- */

export function subscribeWorkbenchChat(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWorkbenchChatSnapshot(): WorkbenchChatSnapshot {
  return snapshot;
}

export function registerWorkbenchChatHost(next: WorkbenchChatHost | null) {
  host = next;
}

export function isWorkbenchTaskDeleted(taskId: number) {
  return deletedTaskIds.has(taskId);
}

/** 切换对话模式（执行/只读）；进行中的回合不改变已发出的模式，下一轮生效。 */
export function setWorkbenchMode(next: AiChatMode) {
  if (chatMode === next) return;
  chatMode = next;
  emit();
}

/** 提交审批结论：成功由服务端继续执行；失败保留卡片并给出可读原因，允许用户重试。 */
export async function decideWorkbenchApproval(approvalId: string, approved: boolean): Promise<void> {
  // 快速双击时组件状态尚未刷新，先按模块级消息判重，避免同一审批提交两次
  const current = messages.flatMap((message) => message.approvals || []).find((approval) => approval.id === approvalId);
  if (!current || current.status !== 'pending') return;
  updateApproval(approvalId, (approval) => ({ ...approval, status: 'submitting', reason: '' }));
  try {
    await submitToolApproval(approvalId, approved);
    updateApproval(approvalId, (approval) => ({ ...approval, status: approved ? 'approved' : 'denied' }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const closed = Boolean((error as { approvalClosed?: boolean })?.approvalClosed);
    const closedStatus = (error as { approvalStatus?: ToolApproval['status'] })?.approvalStatus;
    updateApproval(approvalId, (approval) => {
      // SSE 可能已先一步把卡片推进到终态（工具实际已执行）：失败回写只允许发生在提交中状态
      if (approval.status !== 'submitting') return approval;
      return {
        ...approval,
        status: closed ? closedStatus ?? 'expired' : 'pending',
        reason: closed ? message : `提交失败：${message}`,
      };
    });
    throw error;
  }
}

/** 新建会话。会话进行中返回 false（由组件提示用户先停止）。 */
export function startNewWorkbenchChat(): boolean {
  if (chatLoading) return false;
  messages = [];
  activeTaskId = null;
  sessionProjectId = undefined;
  emit();
  return true;
}

export function stopWorkbenchChat() {
  textReveal.clear();
  if (activeTaskId) stoppedTaskId = activeTaskId;
  abortCtrl?.abort();
}

/** 删除任务后，持久化与打开请求统一在此拦截；删的是当前会话则清空消息。 */
export function markWorkbenchTaskDeleted(taskId: number) {
  deletedTaskIds.add(taskId);
  if (activeTaskId === taskId) {
    activeTaskId = null;
    messages = [];
    emit();
  }
}

/** 打开历史任务；会话进行中返回 false（由组件提示用户）。 */
export function attachWorkbenchTask(taskId: number, msgs: ChatMsg[]): boolean {
  if (chatLoading) return false;
  activeTaskId = taskId;
  messages = msgs;
  sessionProjectId = host?.getProjectId() ?? sessionProjectId;
  emit();
  return true;
}

/** 切换项目时重置：进行中的会话直接中止（跨项目继续没有意义）。 */
export function resetWorkbenchSession() {
  textReveal.clear();
  abortCtrl?.abort();
  abortCtrl = null;
  messages = [];
  activeTaskId = null;
  chatLoading = false;
  sessionProjectId = undefined;
  emit();
}

/** 发送一条消息：无任务时先创建会话任务，回合结束后立即落库。图片可单独成条（无文字）。
 *  pageContext 为当前页面上下文（页面类型 + 业务锚点），随本轮请求透传给服务端注入系统提示。 */
export async function sendWorkbenchMessage(
  text: string,
  images: ChatImageRef[] = [],
  pageContext?: Record<string, unknown>,
): Promise<void> {
  const content = text.trim();
  if ((!content && !images.length) || chatLoading || !host) return;
  const pid = host.getProjectId();
  if (!pid) return;
  sessionProjectId = pid;
  const userMsg: ChatMsg = {
    role: 'user',
    content,
    images: images.length ? images : undefined,
    createdAt: new Date().toISOString(),
  };
  const history = [...messages, userMsg];
  let taskId = activeTaskId;
  if (!taskId) {
    try {
      const { data } = await createWorkTask({
        project_id: pid,
        title: (content || `图片分析（${images.length} 张）`).slice(0, 300),
        mode: 'copilot',
      });
      taskId = Number(data.id);
      activeTaskId = taskId;
      host.onTaskCreated?.({
        id: data.id,
        title: data.title,
        mode: data.mode,
        status: data.status,
        createdAt: data.created_at,
        updatedAt: data.updated_at,
        finishedAt: data.finished_at,
        artifactData: data.artifact_data,
      });
    } catch {
      // 任务创建失败仍继续对话，只是本轮不入库
    }
  }
  await streamTurn(pid, content, history, pageContext);
  const status: WorkTask['status'] = stoppedTaskId === taskId ? 'stopped' : 'completed';
  stoppedTaskId = null;
  if (taskId) {
    host.onTaskUpdated(taskId, { status });
    await persistTask(taskId, status, status === 'completed');
  }
}
