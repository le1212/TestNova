/** 后台抽取任务运行时：内存取消句柄、跑步心跳、终态收敛、完成通知与幂等键回查。 */
import { now } from '../../../db.js';
import * as extractionRepo from '../repositories/extractionTasks.js';
import { findRequirementName } from '../../requirements/public.js';
import { createNotification, notifyFailureHandler, type NotificationType } from '../../notifications/public.js';
import { AiError } from '../../../ai/client.js';

type ExtractionTaskRow = extractionRepo.ExtractionTaskRow;
type ExtractionTaskStatus = extractionRepo.ExtractionTaskStatus;
type ExtractionTaskKind = extractionRepo.ExtractionTaskKind;

export const aborts = new Map<number, AbortController>();

/** 运行中任务的心跳兜底：updated_at 超过该时长仍为 running（如服务重启丢内存句柄）按失败收敛 */
const STALE_RUNNING_MS = 30 * 60_000;

export async function rowOf(id: number): Promise<ExtractionTaskRow | undefined> {
  return await extractionRepo.findExtractionTaskById(id);
}

/** 仅 running 行可被终态更新，避免取消与完成竞争覆盖 */
export async function finishRow(id: number, status: ExtractionTaskStatus, patch: { resultJson?: string; failuresJson?: string | null; error?: string }): Promise<boolean> {
  const at = now();
  return await extractionRepo.finishRunningExtractionTask(id, status, { ...patch, updatedAt: at, finishedAt: at });
}

/**
 * 启动后台执行：登记取消句柄、刷新心跳（供 stale 兜底判断）、终态收敛与内存句柄清理。
 * executor 只负责业务执行与成功落库；抛错统一按取消/失败收敛，避免各任务各写一套。
 */
export function launchExtractionTask(row: ExtractionTaskRow, executor: (ctrl: AbortController) => Promise<void>): void {
  const ctrl = new AbortController();
  aborts.set(row.id, ctrl);
  const heartbeat = setInterval(() => {
    void extractionRepo.touchExtractionTask(row.id, now());
  }, 60_000);
  executor(ctrl)
    .catch(async (error: unknown) => {
      if (ctrl.signal.aborted) {
        await finishRow(row.id, 'canceled', { error: '用户取消' });
        return;
      }
      const message = error instanceof AiError || error instanceof Error ? error.message : String(error);
      if (await finishRow(row.id, 'failed', { error: message })) void await notifyTaskFinished(row, false, message);
    })
    .finally(() => {
      clearInterval(heartbeat);
      aborts.delete(row.id);
    });
}

export async function notifyTaskFinished(row: ExtractionTaskRow, succeeded: boolean, detail: string): Promise<void> {
  if (!row.created_by_user_id) return;
  const doc = await findRequirementName(row.requirement_id);
  let title: string;
  let subject: string;
  let content: string;
  let type: NotificationType;
  let notificationRequirementId: number | null;
  if (row.kind === 'case_generation') {
    const scope = safeParse(row.scope_json) as any;
    const origin = row.origin || scope?.origin || 'ai_panel';
    const isBatch = origin === 'requirements_batch';
    title = succeeded ? '用例生成完成' : '用例生成失败';
    if (isBatch) {
      subject = `需求管理批量生成（${scope?.requirement_ids?.length || 1} 个需求文档 / ${scope?.points?.length || 0} 个测试点）`;
    } else {
      subject = row.requirement_id ? `《${doc?.name || '需求文档'}》` : 'AI 工作台';
    }
    content = `${subject}的用例生成任务 #${row.id} ${succeeded ? `完成：${detail}，请回到生成入口核对并导入` : `失败：${detail}，可重新发起`}`;
    type = isBatch ? 'case_generation_batch' : 'case_generation_task';
    notificationRequirementId = isBatch ? null : row.requirement_id || null;
  } else if (row.kind === 'scenario_e2e_generation') {
    title = succeeded ? '场景 E2E 批量生成完成' : '场景 E2E 批量生成失败';
    subject = `《${doc?.name || '需求文档'}》`;
    content = `${subject}的 E2E 批量生成任务 #${row.id} ${succeeded ? `完成：${detail}，请回到业务场景工作台核对并导入` : `失败：${detail}，可重新发起`}`;
    type = 'scenario_e2e_batch';
    notificationRequirementId = row.requirement_id;
  } else if (row.kind === 'scenario_extraction') {
    title = succeeded ? '业务场景提取完成' : '业务场景提取失败';
    subject = `《${doc?.name || '需求文档'}》`;
    content = `${subject}的 AI 场景提取任务 #${row.id} ${succeeded ? `完成：${detail}，请回到业务场景工作台确认并采纳` : `失败：${detail}，可重新发起`}`;
    type = 'scenario_extraction';
    notificationRequirementId = row.requirement_id;
  } else if (row.kind === 'proto_doc') {
    title = succeeded ? '需求草稿生成完成' : '需求草稿生成失败';
    subject = String((safeParse(row.scope_json)?.name as string) || '原型需求草稿');
    content = `${subject}的需求草稿生成任务 #${row.id} ${succeeded ? `完成：${detail}，请打开原型库确认并落库` : `失败：${detail}，可重新发起`}`;
    type = 'proto_doc_task';
    notificationRequirementId = null;
  } else if (row.kind === 'import_structure') {
    title = succeeded ? '需求 AI 结构化完成' : '需求 AI 结构化失败';
    subject = String((safeParse(row.preview_json)?.name as string) || '导入需求');
    content = `${subject}的后台结构化任务 #${row.id} ${succeeded ? `完成：${detail}，点击回到导入确认` : `失败：${detail}，可重新发起`}`;
    type = 'import_structure';
    notificationRequirementId = null;
  } else {
    title = succeeded ? '测试点提取完成' : '测试点提取失败';
    subject = `《${doc?.name || '需求文档'}》`;
    content = `${subject}后台提取任务 #${row.id} ${succeeded ? `完成：${detail}` : `失败：${detail}`}`;
    type = 'extraction_task';
    notificationRequirementId = row.requirement_id;
  }
  // 任务完成通知是用户可见反馈，不属于审计留痕：异步旁路发送，失败只告警不拖垮任务收尾
  void createNotification({
    userId: row.created_by_user_id,
    projectId: row.project_id,
    requirementId: notificationRequirementId,
    type,
    title,
    content,
    caseTaskId: row.kind === 'case_generation' ? row.id : null,
  }).catch(notifyFailureHandler('任务完成通知'));
}

export function safeParse(json: string | null): any | null {
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/** 读取任务行；running 超过心跳兜底时长（如服务重启）收敛为失败 */
export async function getExtractionTask(id: number): Promise<ExtractionTaskRow | null> {
  const row = await rowOf(id);
  if (!row) return null;
  if (row.status === 'running' && Date.now() - Date.parse(row.updated_at) > STALE_RUNNING_MS) {
    if (await finishRow(row.id, 'failed', { error: '服务重启导致任务中断，请重新发起' })) {
      await notifyTaskFinished(row, false, '服务重启导致任务中断，请重新发起');
      return await getExtractionTask(id);
    }
  }
  return row;
}

/** 幂等键并发提交：两个请求同时通过「查重 → 插入」时，后插入者会撞 request_key 唯一索引。 */
export function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && (error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE';
}


/** 按 id 读取指定 kind 的任务；跨类型返回 null，避免读到其他任务的结果。 */
export async function getTaskOfKind(id: number, kind: ExtractionTaskKind): Promise<ExtractionTaskRow | null> {
  const row = await getExtractionTask(id);
  return row && row.kind === kind ? row : null;
}

/** 当前用户在某需求文档下可恢复的任务：运行中优先，其次最近一次未消费的成功结果。 */
export async function getLatestOpenTaskOfKind(
  kind: ExtractionTaskKind,
  projectId: number,
  userId: number | null,
  requirementId: number
): Promise<ExtractionTaskRow | null> {
  if (!userId) return null;
  const row = await extractionRepo.findLatestOpenTaskOfKind(kind, projectId, userId, requirementId);
  return row ? await getExtractionTask(row.id) : null;
}


/** 按幂等键回查既有任务并校验归属；被其他类型/项目/用户占用时按业务错误拒绝。 */
export async function findByRequestKey(
  requestKey: string,
  kind: ExtractionTaskKind,
  projectId: number,
  userId: number | null,
): Promise<ExtractionTaskRow | null> {
  const row = await extractionRepo.findExtractionTaskByRequestKey(requestKey);
  if (!row) return null;
  if (row.kind !== kind || row.project_id !== projectId || (row.created_by_user_id ?? 0) !== (userId ?? 0)) {
    throw new AiError('请求标识已被其他任务占用，请重新发起');
  }
  return await getExtractionTask(row.id) || row;
}
