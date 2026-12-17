/** 用例评论与操作留痕用例。 */
import { logAudit } from '../../platform/public.js';
import { createNotifications, notifyFailureHandler } from '../../notifications/public.js';
import * as casesRepo from '../repositories/index.js';
import { assertPermission, fail, type CaseActor, CASE_NOT_FOUND } from './shared.js';

/* ---------- 评论 / 留痕 ---------- */

async function requireCase(actor: CaseActor | undefined, permission: string, caseId: number): Promise<{ project_id: number }> {
  const row = await casesRepo.findCaseProjectId(caseId);
  if (!row) fail(404, CASE_NOT_FOUND);
  await assertPermission(actor, permission, row.project_id);
  return row;
}

export async function listCaseComments(actor: CaseActor | undefined, rawCaseId: string) {
  const caseId = Number(rawCaseId);
  await requireCase(actor, 'case.read', caseId);
  return casesRepo.listCaseComments(rawCaseId);
}

/** 留言通知：用例负责人（按显示名匹配）与全部系统管理员，排除留言者本人。 */
async function notifyCaseComment(caseId: number, projectId: number, actor: CaseActor, content: string): Promise<void> {
  const targetIds = new Set<number>();
  for (const row of await casesRepo.listAdminUserIds()) targetIds.add(row.id);
  for (const row of await casesRepo.listSystemAdminUserIds()) targetIds.add(row.id);
  const caseRow = await casesRepo.findCaseAuthor(caseId);
  const owner = String(caseRow?.author || '').trim();
  if (owner) {
    for (const row of await casesRepo.listUserIdsByDisplayName(owner)) targetIds.add(row.id);
  }
  if (actor.id) targetIds.delete(actor.id);
  if (!targetIds.size) return;
  const preview = content.length > 160 ? `${content.slice(0, 160)}…` : content;
  await createNotifications([...targetIds], {
    projectId,
    caseId,
    type: 'case_comment',
    title: '用例有新留言',
    content: `${actor.display_name || actor.username}：${preview}`,
  });
}

export async function addCaseComment(actor: CaseActor | undefined, rawCaseId: string, body: Record<string, any> | undefined) {
  const caseId = Number(rawCaseId);
  const row = await requireCase(actor, 'case.read', caseId);
  const content = String(body?.content || '').trim();
  if (!content) fail(400, '留言内容不能为空');
  await casesRepo.insertCaseComment({
    caseId: rawCaseId,
    userId: actor?.id ?? null,
    userName: actor?.display_name || actor?.username || '',
    content: content.slice(0, 2000),
  });
  void notifyCaseComment(caseId, Number(row.project_id), actor as CaseActor, content).catch(notifyFailureHandler('用例留言通知'));
  logAudit(actor?.display_name || actor?.username, 'case_comment', `case:${rawCaseId}`, content.slice(0, 80));
  return { ok: true };
}

export async function listCaseActionLogs(actor: CaseActor | undefined, rawCaseId: string) {
  const caseId = Number(rawCaseId);
  await requireCase(actor, 'case.read', caseId);
  return casesRepo.listCaseActionLogs(rawCaseId);
}
