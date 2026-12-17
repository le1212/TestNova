/**
 * Agent 能力工具
 * - 项目记忆：remember_note / recall_notes（持久化 ai_memory）
 * - 任务清单：update_todo_list（持久化 ai_todos，system prompt 注入）
 * - 后台任务：task_create / task_list / task_get / task_stop / task_output
 */
import { asyncDb } from '../db.js';

import { logAudit } from '../modules/platform/public.js';
import { shellToolsEnabled, shellDisabledMsg } from './tools.js';
import { onlyReadOnlyTools } from './controlPlane.js';
import type { AgentTool, ToolResult, ToolContext } from './types.js';
import { countAiMemory, countRunningAgentTasks, deleteAiTodoByAi, deleteOldestAiMemory, findAiTask, findOpenAiTodoByContent, insertAiMemory, insertAiTask, insertAiTodo, listAiMemories, listAiTasks, listAiTodoRows, nextAiTodoSort, stopAiTask, updateAiTask, updateAiTodoStatusByAi } from '../modules/ai/index.js';

/* ---------- 后台任务存储（SQLite 持久化 + 进程内中止控制） ---------- */

export interface AiTask {
  id: number;
  name: string;
  type: 'agent' | 'shell';
  /** 子任务能力档位：general=通用（受限写），explore=只读分析（工具白名单只有查询类）。 */
  profile: 'general' | 'explore';
  status: 'running' | 'completed' | 'failed' | 'stopped';
  output: string;
  error?: string;
  meta: { tool_calls?: number; duration_ms?: number; compacted?: boolean };
  createdAt: string;
  finishedAt?: string;
  projectId?: number;
  createdBy?: string;
  ownerUserId?: number;
}

const taskAborts = new Map<number, AbortController>();
/** 同一用户同时运行的后台 AI 任务上限：防止一次对话扇出过多子任务拖垮服务。 */
const MAX_RUNNING_AGENT_TASKS = 3;

function parseTaskMeta(value: unknown): AiTask['meta'] {
  if (typeof value !== 'string' || !value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function mapTask(row: any): AiTask {
  return {
    id: Number(row.id),
    name: String(row.name || ''),
    type: row.type === 'shell' ? 'shell' : 'agent',
    profile: row.profile === 'explore' ? 'explore' : 'general',
    status: ['running', 'completed', 'failed', 'stopped'].includes(row.status) ? row.status : 'failed',
    output: String(row.output || ''),
    error: row.error ? String(row.error) : undefined,
    meta: parseTaskMeta(row.meta_json),
    createdAt: String(row.created_at || ''),
    finishedAt: row.finished_at ? String(row.finished_at) : undefined,
    projectId: row.project_id == null ? undefined : Number(row.project_id),
    createdBy: row.created_by ? String(row.created_by) : undefined,
    ownerUserId: row.owner_user_id == null ? undefined : Number(row.owner_user_id),
  };
}

export async function getTasks(projectId?: number, ownerUserId?: number): Promise<AiTask[]> {
  if (!ownerUserId) return [];
  return (await listAiTasks(projectId, ownerUserId)).map(mapTask);
}

export async function getTask(id: number, projectId?: number, ownerUserId?: number): Promise<AiTask | undefined> {
  if (!ownerUserId) return undefined;
  const row = await findAiTask(id, projectId, ownerUserId);
  return row ? mapTask(row) : undefined;
}

export async function stopTask(id: number, projectId?: number, ownerUserId?: number): Promise<boolean> {
  if (!ownerUserId) return false;
  const owned = await getTask(id, projectId, ownerUserId);
  if (!owned || owned.status !== 'running') return false;
  const ab = taskAborts.get(id);
  if (ab) {
    ab.abort();
    await stopAiTask(id, projectId, ownerUserId);
    return true;
  }
  return false;
}

async function registerTask(
  name: string,
  type: AiTask['type'],
  projectId?: number,
  createdBy?: string,
  ownerUserId?: number,
  profile: AiTask['profile'] = 'general',
): Promise<AiTask> {
  if (!ownerUserId) throw new Error('Missing task owner');
  const id = await insertAiTask({
    projectId,
    ownerUserId,
    createdBy,
    name,
    type,
    profile,
  });
  return (await getTask(id, projectId, ownerUserId)) as AiTask;
}

async function updateTask(id: number, patch: { status?: AiTask['status']; output?: string; error?: string | null; metaJson?: string; finishedAt?: boolean }): Promise<void> {
  await updateAiTask(id, patch);
}

/* ---------- 记忆（复刻 c-code SessionMemory：项目维度持久化） ---------- */

export const MAX_MEMORY_NOTES = 50;

export async function addMemory(projectId: number, content: string, ownerUserId?: number): Promise<void> {
  if (!ownerUserId) return;
  if (await countAiMemory(projectId, ownerUserId) >= MAX_MEMORY_NOTES) {
    await deleteOldestAiMemory(projectId, ownerUserId);
  }
  await insertAiMemory(projectId, ownerUserId, content);
}

export async function getMemories(projectId: number, limit = 10, ownerUserId?: number): Promise<{ content: string; created_at: string }[]> {
  if (!ownerUserId) return [];
  return await listAiMemories(projectId, ownerUserId, limit);
}

/* ---------- 任务清单（复刻 c-code TodoWriteTool） ---------- */

export interface AiTodo {
  id: number;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
  kind?: 'step' | 'action';
  ref?: string | null;
}

type TodoChange = { content?: string; kind?: string; ref?: string; status?: string; id?: number };

const TODO_KINDS = ['step', 'action'];
const TODO_STATUSES = ['pending', 'in_progress', 'completed', 'cancelled'];
const TODO_REFS = ['test_points', 'gen_cases', 'analysis', 'report'];

/**
 * 增量维护待办：add 按内容去重（未完成的同内容不重复添加），update/remove 按 id。
 * 身份稳定：不整表重写，用户的手动勾选不会被 AI 重新规划覆盖。
 */
async function applyTodoUpdates(projectId: number, ownerUserId: number | undefined, payload: { add?: Array<{ content?: string; kind?: string; ref?: string | null; status?: string }>; update?: Array<{ id?: number; status?: string }>; remove?: Array<number> }): Promise<{ added: number; updated: number; removed: number }> {
  if (!ownerUserId) return { added: 0, updated: 0, removed: 0 };
  let added = 0;
  let updated = 0;
  let removed = 0;
  await asyncDb.tx(async (tx) => {
    for (const item of payload.add || []) {
      const content = String(item?.content ?? '').trim();
      if (!content) continue;
      const kind = TODO_KINDS.includes(String(item?.kind)) ? String(item.kind) : 'step';
      const ref = TODO_REFS.includes(String(item?.ref)) ? String(item.ref) : null;
      const duplicate = await findOpenAiTodoByContent(projectId, ownerUserId, content, tx);
      if (duplicate) continue;
      await insertAiTodo({
        projectId,
        ownerUserId,
        content,
        status: 'pending',
        kind,
        ref,
        sort: await nextAiTodoSort(projectId, ownerUserId, tx),
      }, tx);
      added++;
    }
    for (const item of payload.update || []) {
      const status = String(item?.status ?? '');
      if (!TODO_STATUSES.includes(status) || !Number(item?.id)) continue;
      updated += await updateAiTodoStatusByAi(Number(item.id), projectId, ownerUserId, status, tx);
    }
    for (const id of payload.remove || []) {
      if (!Number(id)) continue;
      removed += await deleteAiTodoByAi(Number(id), projectId, ownerUserId, tx);
    }
  });
  return { added, updated, removed };
}

async function getUserTodos(projectId: number, ownerUserId?: number): Promise<AiTodo[]> {
  if (!ownerUserId) return [];
  return await listAiTodoRows(projectId, ownerUserId) as AiTodo[];
}

/* ---------- 后台任务执行 ---------- */

type AgentUserContext = Pick<ToolContext, 'userId' | 'userKey' | 'userRole'>;

export function agentUserContext(ctx: ToolContext): AgentUserContext {
  return { userId: ctx.userId, userKey: ctx.userKey, userRole: ctx.userRole };
}

async function runAgentTask(
  task: AiTask,
  projectId: number,
  history: { role: string; content: string }[],
  user: AgentUserContext,
  signal?: AbortSignal,
) {
  const startedAt = Date.now();
  let toolCalls = 0;
  try {
    const { runChat } = await import('./agent.js');
    const result = await runChat({
      projectId,
      history: history.filter((m) => m && (m.role === 'user' || m.role === 'assistant')).map((m) => ({ role: m.role as any, content: m.content })),
      ...user,
      signal,
      // 子任务没有交互审批客户端：高危工具直接拒绝，不允许静默执行或无限等待
      approvalClient: 'none',
      mode: 'build',
      maxTurns: task.profile === 'explore' ? 6 : 12,
      // 只读分析档位：工具白名单只保留查询类，避免子任务越权写入项目数据
      toolFilter: task.profile === 'explore' ? onlyReadOnlyTools : undefined,
      onEvent: (event) => {
        if (event.type === 'tool_start') toolCalls += 1;
      },
    });
    const text = result
      .filter((m) => m.role === 'assistant')
      .map((m) => String(m.content || ''))
      .join('\n')
      .trim();
    await updateTask(task.id, {
      output: text || '（任务完成，无文本输出）',
      status: signal?.aborted ? 'stopped' : 'completed',
      metaJson: JSON.stringify({ profile: task.profile, tool_calls: toolCalls, duration_ms: Date.now() - startedAt }),
      finishedAt: true,
    });
  } catch (e: any) {
    const stopped = taskAborts.get(task.id)?.signal.aborted;
    await updateTask(task.id, {
      status: stopped ? 'stopped' : 'failed',
      error: e?.message || String(e),
      metaJson: JSON.stringify({ profile: task.profile, tool_calls: toolCalls, duration_ms: Date.now() - startedAt }),
      finishedAt: true,
    });
  }
  task.finishedAt = new Date().toISOString();
  taskAborts.delete(task.id);
}

async function runShellTask(task: AiTask, command: string, timeoutMs: number, signal?: AbortSignal) {
  const { runBackgroundCommand } = await import('./tools.js');
  try {
    const r = await runBackgroundCommand(command, timeoutMs, signal);
    const data = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data as Record<string, unknown> : undefined;
    const output = data ? `${String(data['标准输出'] || '')}${data['错误输出'] ? `\n[错误输出]\n${String(data['错误输出'])}` : ''}`.trim() : r.error || '';
    const stopped = signal?.aborted || taskAborts.get(task.id)?.signal.aborted;
    await updateTask(task.id, { output, status: stopped ? 'stopped' : r.success ? 'completed' : 'failed', error: !r.success && !output && !stopped ? r.error : null, finishedAt: true });
  } catch (e: any) {
    const stopped = taskAborts.get(task.id)?.signal.aborted;
    await updateTask(task.id, { status: stopped ? 'stopped' : 'failed', error: e?.message || String(e), finishedAt: true });
  }
  task.finishedAt = new Date().toISOString();
  taskAborts.delete(task.id);
}

/* ---------- 工具定义 ---------- */

const rememberTool: AgentTool = {
  name: 'remember_note',
  description:
    '记住一条对当前项目重要的信息（长期记忆，跨对话保留，最多 50 条）。' +
    '适合记住：项目约定、环境情况、排查结论、用户偏好等，后续对话会自动引用。',
  inputSchema: {
    type: 'object',
    properties: {
      内容: { type: 'string', description: '要记住的内容（简洁、具体）' },
    },
    required: ['内容'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    if (!ctx.projectId) return { success: false, error: '缺少项目上下文' };
    const content = String(input['内容'] || '').trim();
    if (!content) return { success: false, error: '记忆内容不能为空' };
    await addMemory(ctx.projectId, content, ctx.userKey);
    logAudit(ctx.userId || 'ai-agent', 'ai_memory_add', `project:${ctx.projectId}`, content.slice(0, 200));
    const notes = await getMemories(ctx.projectId, 5, ctx.userKey);
    return { success: true, data: { 已添加: true, 最近记忆: notes.map((n) => n.content) } };
  },
};

const recallTool: AgentTool = {
  name: 'recall_notes',
  description: '回顾当前项目已记住的长期记忆。当用户提到"之前说过/上次结论/我记得"等时使用。',
  inputSchema: { type: 'object', properties: { 条数上限: { type: 'integer', description: '条数上限（默认 10）' } } },
  isReadOnly: () => true,
  async call(_input: any, ctx: ToolContext): Promise<ToolResult> {
    if (!ctx.projectId) return { success: false, error: '缺少项目上下文' };
    const notes = await getMemories(ctx.projectId, Math.min(50, Number(_input['条数上限']) || 10), ctx.userKey);
    return { success: true, data: { 条数: notes.length, 记忆: notes } };
  },
};

const todoTool: AgentTool = {
  name: 'update_todo_list',
  description:
    '增量维护待办清单（只提交变化，不要全量重写）。多步骤任务开始时用 新增 逐条创建；' +
    '自己执行中的步骤及时 更新状态；需要用户确认或操作的事项（如「输出草稿供用户确认」）新增时 类型 用 用户事项 并通过 产物 指向对应类型——用户写入产物后会自动完成该待办。' +
    '相同内容且未完成的待办不会重复添加。',
  inputSchema: {
    type: 'object',
    properties: {
      新增: {
        type: 'array',
        description: '要新增的待办',
        items: {
          type: 'object',
          properties: {
            内容: { type: 'string', description: '待办内容' },
            类型: { type: 'string', enum: ['步骤', '用户事项'], description: '步骤=AI 自己的执行过程；用户事项=需要用户确认或操作' },
            产物: { type: 'string', enum: ['test_points', 'gen_cases', 'analysis', 'report'], description: '类型为用户事项时指向的产物类型' },
            状态: { type: 'string', enum: ['待办', '进行中', '已完成', '已取消'], description: '默认 待办' },
          },
          required: ['内容'],
        },
      },
      更新: {
        type: 'array',
        description: '按编号更新状态',
        items: {
          type: 'object',
          properties: {
            编号: { type: 'integer', description: '待办编号（见任务清单注入）' },
            状态: { type: 'string', enum: ['待办', '进行中', '已完成', '已取消'], description: '状态' },
          },
          required: ['编号', '状态'],
        },
      },
      移除: { type: 'array', items: { type: 'integer' }, description: '要移除的待办编号' },
    },
  },
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    if (!ctx.projectId) return { success: false, error: '缺少项目上下文' };
    const KIND_MAP: Record<string, string> = { 步骤: 'step', 用户事项: 'action' };
    const REF_MAP: Record<string, string> = { 测试点: 'test_points', 用例草稿: 'gen_cases', 失败分析: 'analysis', 报告: 'report' };
    const STATUS_MAP: Record<string, string> = { 待办: 'pending', 进行中: 'in_progress', 已完成: 'completed', 已取消: 'cancelled' };
    const add = (Array.isArray(input['新增']) ? input['新增'] : []).map((item: any) => ({
      content: String(item?.['内容'] || ''),
      kind: KIND_MAP[String(item?.['类型'] || '步骤')] || 'step',
      ref: REF_MAP[String(item?.['产物'] || '')] || null,
      status: STATUS_MAP[String(item?.['状态'] || '待办')] || 'pending',
    }));
    const update = (Array.isArray(input['更新']) ? input['更新'] : []).map((item: any) => ({
      id: Number(item?.['编号'] || 0),
      status: STATUS_MAP[String(item?.['状态'] || '')] || 'pending',
    }));
    const remove = (Array.isArray(input['移除']) ? input['移除'] : []).map((id: any) => Number(id));
    const result = await applyTodoUpdates(ctx.projectId, ctx.userKey, { add, update, remove });
    logAudit(ctx.userId || 'ai-agent', 'ai_todos_update', `project:${ctx.projectId}`, `add=${result.added} update=${result.updated} remove=${result.removed}`);
    const rows = await getUserTodos(ctx.projectId, ctx.userKey);
    return {
      success: true,
      data: {
        结果: `新增 ${result.added}，更新 ${result.updated}，移除 ${result.removed}`,
        任务清单: rows.map((t) => ({ 编号: t.id, 内容: t.content, 状态: t.status, 类型: t.kind === 'action' ? '用户事项' : '步骤' })),
      },
    };
  },
};

const taskCreateTool: AgentTool = {
  name: 'task_create',
  description:
    '创建一个后台任务并立即执行，不阻塞当前对话。' +
    '- 任务指令：让一个独立 AI 代理后台执行任务（自动调用工具，完成后可查询结果）；' +
    '- 命令：在后台运行一条 shell 命令。' +
    '模式选“只读分析”时该子代理只能用查询类工具，适合批量检查、统计与核对；' +
    '子代理没有人工审批通道，删除/合并等高危操作会被直接拒绝。' +
    '创建后可用 task_get / task_output 查询状态与结果。适合耗时任务（如批量分析、长时间命令）。',
  inputSchema: {
    type: 'object',
    properties: {
      任务名称: { type: 'string', description: '任务名称' },
      任务指令: { type: 'string', description: '后台 AI 任务指令（与 命令 二选一）' },
      命令: { type: 'string', description: '后台 shell 命令（与 任务指令 二选一，需开启本地能力）' },
      模式: { type: 'string', enum: ['通用', '只读分析'], description: '只读分析=子代理只能用查询工具（默认 通用）' },
      超时毫秒: { type: 'integer', description: 'shell 任务超时毫秒，默认 120000' },
    },
    required: ['任务名称'],
  },
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const name = String(input['任务名称'] || '').trim() || '未命名任务';
    const prompt = String(input['任务指令'] || '').trim();
    const command = String(input['命令'] || '').trim();
    if (!prompt && !command) return { success: false, error: '任务指令 与 命令 至少提供一个' };
    if (command && ctx.userRole !== 'admin') return { success: false, error: '仅管理员可以执行后台命令' };
    const profile: AiTask['profile'] = String(input['模式'] || '通用') === '只读分析' ? 'explore' : 'general';
    if (prompt) {
      const running = await countRunningAgentTasks(ctx.userKey!);
      if (running >= MAX_RUNNING_AGENT_TASKS) {
        return {
          success: false,
          error: `同时运行的后台 AI 任务已达上限（${MAX_RUNNING_AGENT_TASKS} 个）。请先用 task_get 等待已有任务结束，或把需求合并成更少的任务。`,
        };
      }
    }
    const task = await registerTask(name, prompt ? 'agent' : 'shell', ctx.projectId, ctx.userId, ctx.userKey, profile);
    logAudit(ctx.userId || 'ai-agent', 'ai_task_create', `task:${task.id}`, `${name} (${task.type}/${task.profile})`);
    if (prompt) {
      const ctrl = new AbortController();
      taskAborts.set(task.id, ctrl);
      runAgentTask(task, ctx.projectId ?? 0, [{ role: 'user', content: prompt }], agentUserContext(ctx), ctrl.signal);
    } else {
      if (!shellToolsEnabled()) {
        const error = shellDisabledMsg();
        await updateTask(task.id, { status: 'failed', error, finishedAt: true });
        return { success: false, error, data: { 任务: { 任务ID: task.id, 名称: name, 类型: task.type, 模式: '通用', 状态: 'failed' } } };
      }
      const timeout = Math.min(300_000, Number(input['超时毫秒']) || 120_000);
      const ctrl = new AbortController();
      taskAborts.set(task.id, ctrl);
      runShellTask(task, command, timeout, ctrl.signal);
    }
    return {
      success: true,
      data: {
        任务: {
          任务ID: task.id,
          名称: name,
          类型: task.type,
          模式: task.profile === 'explore' ? '只读分析' : '通用',
          状态: task.status,
        },
      },
    };
  },
};

const taskListTool: AgentTool = {
  name: 'task_list',
  description: '列出当前会话创建的后台任务及其状态（运行中 / 已完成 / 失败 / 已停止）。',
  inputSchema: { type: 'object', properties: {} },
  isReadOnly: () => true,
  async call(_input: any, ctx: ToolContext): Promise<ToolResult> {
    const tasks = await getTasks(ctx.projectId, ctx.userKey);
    return {
      success: true,
      data: {
        任务: tasks.map((t) => ({
          任务ID: t.id,
          名称: t.name,
          类型: t.type,
          模式: t.profile === 'explore' ? '只读分析' : '通用',
          状态: t.status,
          创建时间: t.createdAt,
        })),
      },
    };
  },
};

const taskGetTool: AgentTool = {
  name: 'task_get',
  description: '查询单个后台任务的状态与结果摘要。',
  inputSchema: {
    type: 'object',
    properties: { 任务ID: { type: 'integer', description: '任务 ID' } },
    required: ['任务ID'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const t = await getTask(Number(input['任务ID']), ctx.projectId, ctx.userKey);
    if (!t) return { success: false, error: `任务 #${input['任务ID']} 不存在` };
    return {
      success: true,
      data: {
        任务ID: t.id,
        名称: t.name,
        类型: t.type,
        模式: t.profile === 'explore' ? '只读分析' : '通用',
        状态: t.status,
        创建时间: t.createdAt,
        完成时间: t.finishedAt,
        工具调用次数: t.meta.tool_calls,
        耗时毫秒: t.meta.duration_ms,
        输出: t.output.slice(0, 3000),
        错误: t.error,
      },
    };
  },
};

const taskStopTool: AgentTool = {
  name: 'task_stop',
  description: '停止一个运行中的后台任务。',
  inputSchema: {
    type: 'object',
    properties: { 任务ID: { type: 'integer', description: '任务 ID' } },
    required: ['任务ID'],
  },
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const ok = await stopTask(Number(input['任务ID']), ctx.projectId, ctx.userKey);
    return ok ? { success: true, data: { 已停止: true } } : { success: false, error: `任务 #${input['任务ID']} 不存在或已结束` };
  },
};

const taskOutputTool: AgentTool = {
  name: 'task_output',
  description: '获取后台任务的完整输出文本（AI 任务返回最终回答，shell 任务返回命令输出）。',
  inputSchema: {
    type: 'object',
    properties: { 任务ID: { type: 'integer', description: '任务 ID' } },
    required: ['任务ID'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const t = await getTask(Number(input['任务ID']), ctx.projectId, ctx.userKey);
    if (!t) return { success: false, error: `任务 #${input['任务ID']} 不存在` };
    return { success: true, data: { 任务ID: t.id, 状态: t.status, 输出: t.output.slice(0, 30_000), 错误: t.error } };
  },
};

/** Agent 能力工具注册表（记忆 / 清单 / 任务） */
export function getAgentCapabilityTools(): AgentTool[] {
  return [rememberTool, recallTool, todoTool, taskCreateTool, taskListTool, taskGetTool, taskStopTool, taskOutputTool];
}

/** 系统提示注入：当前项目记忆与任务清单（参考 c-code SessionMemory 注入） */
export async function memorySystemContext(projectId: number, ownerUserId?: number): Promise<string> {
  const parts: string[] = [];
  const memories = await getMemories(projectId, 10, ownerUserId);
  if (memories.length) {
    parts.push(
      '以下是与当前项目相关的长期记忆（用户让记住的内容），回答时应优先考虑：\n' +
        memories.map((m) => `- ${m.content}`).join('\n')
    );
  }
  const todos = await getUserTodos(projectId, ownerUserId);
  if (todos.length) {
    const statusIcon: Record<string, string> = { pending: '[待办]', in_progress: '[进行中]', completed: '[已完成]', cancelled: '[已取消]' };
    const kindLabel: Record<string, string> = { step: '步骤', action: '用户事项' };
    parts.push(
      '当前待办清单（用 update_todo_list 增量维护：只提交变化，不要重复添加已有内容；需要用户确认的事项标记为 用户事项 并指向 产物）：\n' +
        todos.map((t) => `- #${t.id} ${statusIcon[t.status] || '[待办]'} ${t.content}（${kindLabel[t.kind || 'step'] || '步骤'}）`).join('\n')
    );
  }
  return parts.join('\n\n');
}
