/** AI 工作任务用例：列表、创建、详情、保存、删除、会话分支。 */
import { asyncDb } from '../../../db.js';
import { toWallClock } from '../../../db/time.js';
import { addMemory } from '../../../ai/agentTools.js';
import { startProjectIndex, syncMemoryKnowledge } from '../../../ai/rag.js';
import { logAudit } from '../../platform/public.js';
import {
  attachAiImagesToWorkTask,
  deleteAiWorkMessages,
  deleteAiWorkTaskRow,
  findAiWorkTaskById,
  findOwnedAiWorkTask,
  findOwnedAiWorkTaskBrief,
  insertAiWorkMessage,
  insertAiWorkTask,
  insertForkedAiWorkTask,
  listAiWorkMessages,
  listAiWorkTaskRows,
  updateAiWorkTaskMemorySummary,
  updateAiWorkTaskState,
} from '../repositories/aiWorkTasks.js';
import { cloneAiAttachmentsForTask, deleteAiAttachmentsForTask } from './aiAttachments.js';

function parseWorkTask(row: any) {
  return {
    ...row,
    artifact_data: (() => { try { return JSON.parse(String(row.artifact_data || '{}')); } catch { return {}; } })(),
  };
}

/** 会话分支：把消息里的附件 ID 换成副本 ID；副本缺失的条目直接丢弃，避免新会话指向已删除的附件。 */
function remapAttachments(raw: string, mapping: Map<number, number>): string {
  if (!raw) return '[]';
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return raw;
    return JSON.stringify(
      list
        .map((item: any) => ({ ...item, id: mapping.get(Number(item?.id)) }))
        .filter((item) => Number.isInteger(item.id) && item.id > 0)
    );
  } catch {
    return raw;
  }
}

export async function listAiWorkTasks(projectId: number, ownerUserId: number) {
  const rows = await listAiWorkTaskRows(projectId, ownerUserId);
  return rows.map(parseWorkTask);
}

/** 对话入口的会话归属校验：只接受当前用户、当前项目下的任务。 */
export async function isOwnedAiWorkTask(id: number, ownerUserId: number, projectId: number): Promise<boolean> {
  return Boolean(await findOwnedAiWorkTaskBrief(id, ownerUserId, projectId));
}

export async function createAiWorkTask(input: {
  projectId: number;
  ownerUserId: number;
  createdBy: string;
  title: string;
  mode: string;
}) {
  const id = await insertAiWorkTask(input);
  const task = await findAiWorkTaskById(id);
  return parseWorkTask(task || {});
}

export async function getAiWorkTaskDetail(id: number, ownerUserId: number) {
  const task = await findOwnedAiWorkTask(id, ownerUserId);
  if (!task) return null;
  const messages = await listAiWorkMessages(task.id);
  return {
    task: parseWorkTask(task),
    messages: messages.map((message) => ({
      role: message.role,
      content: message.content,
      toolCalls: (() => { try { return JSON.parse(message.tool_calls || '[]'); } catch { return []; } })(),
      images: (() => { try { return JSON.parse(message.attachments || '[]'); } catch { return []; } })(),
      createdAt: message.created_at,
    })),
  };
}

export async function removeAiWorkTask(id: number, ownerUserId: number): Promise<boolean> {
  const task = await findOwnedAiWorkTask(id, ownerUserId);
  if (!task) return false;
  await asyncDb.tx(async (tx) => {
    await deleteAiAttachmentsForTask(id, tx);
    await deleteAiWorkMessages(id, tx);
    await deleteAiWorkTaskRow(id, tx);
  });
  return true;
}

export async function saveAiWorkTask(
  id: number,
  ownerUserId: number,
  body: Record<string, any>,
) {
  const task = await findOwnedAiWorkTask(id, ownerUserId);
  if (!task) return null;
  const status = ['running', 'completed', 'failed', 'stopped'].includes(body.status) ? body.status : task.status;
  // 对话是需要持久化的完整记录。保存长期任务时不能静默丢弃早期轮次；
  // Agent 可以在调用模型前裁剪上下文，但数据库必须保留完整历史。
  const messages = Array.isArray(body.messages) ? body.messages : null;
  const artifactData = body.artifact_data && typeof body.artifact_data === 'object' ? body.artifact_data : null;
  const artifactSummary = body.artifact_summary ? String(body.artifact_summary).slice(0, 2000) : null;
  const memorySummary = body.memory_summary ? String(body.memory_summary).trim().slice(0, 4000) : '';
  await asyncDb.tx(async (tx) => {
    await updateAiWorkTaskState({
      id: task.id,
      status,
      artifactSummary,
      artifactData: artifactData ? JSON.stringify(artifactData) : null,
    }, tx);
    if (messages) {
      await deleteAiWorkMessages(task.id, tx);
      const imageIds = new Set<number>();
      for (const message of messages) {
        const role = message?.role === 'assistant' ? 'assistant' : 'user';
        const content = String(message?.content || '').slice(0, 120000);
        const toolCalls = Array.isArray(message?.toolCalls) ? message.toolCalls.map((call: any) => ({
          ...call,
          output: String(call?.output || '').slice(0, 8000),
        })).slice(0, 30) : [];
        const attachments = Array.isArray(message?.images)
          ? message.images
            .map((image: any) => ({ id: Number(image?.id), name: String(image?.name || ''), size: Number(image?.size) || 0, mime: String(image?.mime || '') }))
            .filter((image: any) => Number.isInteger(image.id) && image.id > 0)
            .slice(0, 4)
          : [];
        attachments.forEach((image: any) => imageIds.add(image.id));
        // 前端消息时间可能是 ISO（2026-12-10T05:16:56.660Z）：MySQL DATETIME 只接受本地墙钟格式
        const createdAt = toWallClock(message?.createdAt);
        await insertAiWorkMessage({
          taskId: task.id,
          role,
          content,
          toolCalls: JSON.stringify(toolCalls),
          attachments: JSON.stringify(attachments),
          createdAt,
        }, tx);
      }
      // 图片在首条消息发送前就已上传，落库时补挂会话归属（会话删除时据此清理文件）
      if (imageIds.size) {
        await attachAiImagesToWorkTask(task.id, ownerUserId, [...imageIds], tx);
      }
    }
  });
  if (memorySummary && status === 'completed' && !task.memory_summary) {
    await addMemory(task.project_id, `[AI 工作任务] ${task.title}\n${memorySummary}`, ownerUserId);
    await syncMemoryKnowledge(task.project_id);
    // 落块分批异步执行，不阻塞本次响应；失败仅影响记忆检索的新鲜度，记日志即可
    startProjectIndex(task.project_id).catch((error) => console.error('[rag] failed to index work task memory', error));
    await updateAiWorkTaskMemorySummary(task.id, memorySummary);
  }
  const updated = await findAiWorkTaskById(task.id);
  return parseWorkTask(updated || {});
}

/**
 * 会话分支：以当前会话为起点复制一份新会话（消息、产物、上下文压缩状态一并继承）。
 * 用途：在同一段上下文上尝试另一套方案，而不污染原会话；副本按已完成会话保存。
 */
export async function forkAiWorkTask(
  id: number,
  ownerUserId: number,
  actorName: string,
) {
  const source = await findOwnedAiWorkTask(id, ownerUserId);
  if (!source) return null;
  const forkedId = await asyncDb.tx(async (tx) => {
    const nextId = await insertForkedAiWorkTask({
      source,
      ownerUserId,
      createdBy: actorName,
      title: `${String(source.title || '未命名会话').slice(0, 290)}（副本）`,
    }, tx);
    // 附件记录必须复制一份并改写消息引用：沿用源 ID 时，删除或覆盖任一会话都会带走另一份的图片
    const attachmentIdMap = await cloneAiAttachmentsForTask(Number(source.id), nextId, tx);
    const sourceMessages = await listAiWorkMessages(Number(source.id), tx);
    for (const message of sourceMessages) {
      await insertAiWorkMessage({
        taskId: nextId,
        role: message.role,
        content: message.content,
        toolCalls: message.tool_calls,
        attachments: remapAttachments(message.attachments, attachmentIdMap),
        createdAt: message.created_at,
      }, tx);
    }
    return nextId;
  });
  logAudit(actorName, 'ai_work_task_fork', `task:${id}`, `创建会话副本 #${forkedId}`);
  const forked = await findAiWorkTaskById(forkedId);
  return parseWorkTask(forked || {});
}
