/**
 * AI 工具审批：高风险工具（删除/合并、本地命令、文件写入）在执行前等待人工确认。
 *
 * 设计约束：
 * - 等待方在进程内（Promise），审批结果同时落库，便于审计与重启后失效；
 * - 超时、请求取消、服务重启都按「未批准」处理，绝不能让对话无限挂起；
 * - 无人值守入口（后台任务、IM 机器人）没有审批通道，由控制平面直接拒绝，不进入这里。
 */
import { randomUUID } from 'node:crypto';
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

import type { AgentToolRisk, JsonObject } from './types.js';
import { expireApproval, expireStaleApprovals as expireStaleApprovalsRepo, findApproval, findSettingValue, insertApproval, settleApproval } from '../modules/ai/index.js';

const DEFAULT_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 600_000;
/** 审批参数只用于展示与审计，超长参数截断避免把大对象写进库。 */
const MAX_INPUT_CHARS = 20_000;

export interface ApprovalRequestInput {
  projectId?: number;
  ownerUserId?: number;
  ownerName?: string;
  taskId?: number;
  toolName: string;
  toolInput: JsonObject;
  risk: AgentToolRisk;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ApprovalOutcome {
  approved: boolean;
  reason: string;
}

export interface ApprovalTicket {
  id: string;
  /** 本地时间字符串，用于前端倒计时展示。 */
  expiresAt: string;
  outcome: Promise<ApprovalOutcome>;
}

export interface ApprovalRow {
  id: string;
  project_id: number | null;
  task_id: number | null;
  owner_user_id: number | null;
  owner_name: string;
  tool_name: string;
  tool_input: string;
  risk: string;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled';
  reason: string;
  decided_by_user_id: number | null;
  decided_by_name: string;
  created_at: string;
  decided_at: string | null;
}

interface Waiter {
  resolve: (outcome: ApprovalOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

const waiters = new Map<string, Waiter>();
const sweptDatabases = new WeakSet<object>();

function localNow(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toLocaleString('sv-SE');
}

/** 审批等待时长：允许按部署调整，但限制在 15 秒到 10 分钟之间，避免挂死或误点。 */
function resolveTimeoutMs(value: number | undefined): number {
  const configured = Number(findSettingValue('ai.approval_timeout_ms'));
  const candidate = Number.isFinite(value) ? Number(value) : Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(candidate)));
}

function truncateInput(input: JsonObject): string {
  try {
    const text = JSON.stringify(input ?? {});
    return text.length > MAX_INPUT_CHARS ? `${text.slice(0, MAX_INPUT_CHARS)}…（已截断）` : text;
  } catch {
    return '{}';
  }
}

/** 服务重启后进程内等待者已不存在：把残留 pending 统一置为 expired，避免前端看到永远待审批的卡片。 */
export async function expireStaleApprovals(database: AsyncQueryable = asyncDb): Promise<number> {
  return expireStaleApprovalsRepo(database);
}

async function settle(
  id: string,
  outcome: ApprovalOutcome,
  status: ApprovalRow['status'],
  decidedByUserId: number | null,
  decidedByName: string,
  database: AsyncQueryable,
): Promise<boolean> {
  const waiter = waiters.get(id);
  if (!waiter) return false;
  waiters.delete(id);
  clearTimeout(waiter.timer);
  if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort);
  let changed = 0;
  let dbFailed = false;
  try {
    changed = await settleApproval(id, { status, reason: outcome.reason, decidedByUserId, decidedByName }, database);
  } catch (error) {
    // 落库失败也必须释放等待方，否则对话会永久挂起一个永不 resolve 的 Promise
    dbFailed = true;
    console.error(`[ai-approval] 审批状态落库失败 ${id}: ${error instanceof Error ? error.message : error}`);
  } finally {
    waiter.resolve(outcome);
  }
  // 进程内结论已送达：即使落库失败也不能让调用方误判为「未处理」
  return changed > 0 || dbFailed;
}

/** 创建一次审批请求：先落库为 pending，再返回等待句柄。超时/取消都会解析为未批准。 */
export async function createApprovalRequest(input: ApprovalRequestInput, database: AsyncQueryable = asyncDb): Promise<ApprovalTicket> {
  if (!sweptDatabases.has(database)) {
    sweptDatabases.add(database);
    await expireStaleApprovalsRepo(database);
  }
  const id = randomUUID();
  const timeoutMs = resolveTimeoutMs(input.timeoutMs);
  const expiresAt = localNow(timeoutMs);
  await insertApproval({
    id,
    projectId: input.projectId,
    taskId: input.taskId,
    ownerUserId: input.ownerUserId,
    ownerName: input.ownerName || '',
    toolName: input.toolName,
    toolInput: truncateInput(input.toolInput),
    risk: input.risk,
  }, database);

  let resolveOutcome: (outcome: ApprovalOutcome) => void = () => undefined;
  const outcome = new Promise<ApprovalOutcome>((resolve) => {
    resolveOutcome = resolve;
  });
  const timer = setTimeout(() => {
    void settle(id, { approved: false, reason: 'approval_timeout' }, 'expired', null, 'system', database);
  }, timeoutMs);
  timer.unref?.();
  const waiter: Waiter = { resolve: resolveOutcome, timer };
  waiters.set(id, waiter);

  if (input.signal) {
    waiter.signal = input.signal;
    waiter.onAbort = () => {
      void settle(id, { approved: false, reason: 'request_aborted' }, 'cancelled', null, 'system', database);
    };
    if (input.signal.aborted) waiter.onAbort();
    else input.signal.addEventListener('abort', waiter.onAbort, { once: true });
  }
  return { id, expiresAt, outcome };
}

export interface ApprovalDecisionResult {
  ok: boolean;
  error?: 'not_found' | 'forbidden' | 'not_pending';
  status?: ApprovalRow['status'];
}

/** 处理用户审批：仅创建者可决定，且只能处理一次；已超时/已失效的请求返回 not_pending。 */
export async function decideApproval(
  id: string,
  ownerUserId: number | undefined,
  approved: boolean,
  reason: string,
  decidedByName: string,
  database: AsyncQueryable = asyncDb,
): Promise<ApprovalDecisionResult> {
  const row = await findApproval(id, database);
  if (!row) return { ok: false, error: 'not_found' };
  if (!ownerUserId || Number(row.owner_user_id) !== Number(ownerUserId)) return { ok: false, error: 'forbidden' };
  if (row.status !== 'pending') return { ok: false, error: 'not_pending', status: row.status };
  const settled = await settle(
    id,
    { approved, reason: reason.trim() || (approved ? 'user_approved' : 'user_denied') },
    approved ? 'approved' : 'denied',
    ownerUserId,
    decidedByName,
    database,
  );
  if (!settled) {
    // 进程内没有等待者（例如服务刚重启但清扫尚未执行）：按失效处理，避免前端以为审批成功。
    await expireApproval(id, '审批等待已失效', database);
    return { ok: false, error: 'not_pending', status: 'expired' };
  }
  return { ok: true, status: approved ? 'approved' : 'denied' };
}

/** 供路由查询审批状态（前端刷新后恢复卡片）。 */
export async function getApproval(id: string, ownerUserId: number | undefined, database: AsyncQueryable = asyncDb): Promise<ApprovalRow | undefined> {
  const row = await findApproval(id, database);
  if (!row) return undefined;
  if (!ownerUserId || Number(row.owner_user_id) !== Number(ownerUserId)) return undefined;
  return row;
}

/** 仅供测试清理进程内等待者，生产代码不要调用。 */
export function resetApprovalWaitersForTest(): void {
  for (const waiter of waiters.values()) clearTimeout(waiter.timer);
  waiters.clear();
}
