/** 缺陷生命周期用例：单条/批量流转、合并、关注、附件与软删除。 */
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ATTACH_DIR, asyncDb, now } from '../../../db.js';
import { decodeUploadName, safeAttachmentName } from '../../../http/attachmentUpload.js';
import { hasPermissionAsync } from '../../../rbac.js';
import * as defectsRepo from '../repositories/index.js';
import * as executionAccessRepo from '../../execution/public.js';
import { logAudit } from '../../platform/public.js';
import { notifyFailureHandler } from '../../notifications/public.js';
import {
  OPEN_DEFECT_STATUSES, isOpenDefect, resolveVerifierId,
  validateDefectTransition, validateNodeInput,
} from '../domain/workflow.js';
import { statusLabel } from '../domain/labels.js';
import { getDefectDetail } from './detail.js';
import { notifyRegressionRelatedUsers } from './regression.js';
import {
  DEFECT_CHANGE_FIELDS, fail, rethrowApiError, errorMessage, parseJson, labels, sanitizeMarkdown,
  recordEvent, recordFieldChanges, notifyUser, notifyWatchers, sanitizeCustomFields,
  requireBug, requireDefect, requireDefectProject,
  transitionPermission, pausedStatus, elapsedSeconds, type DefectActor, type DefectInput,
} from './shared.js';

/* ---------------- 单条与批量 ---------------- */

export async function getDefectForActor(actor: DefectActor, defectId: number): Promise<any> {
  await requireDefect(actor, 'bug.read', defectId);
  const detail = await getDefectDetail(defectId);
  if (!detail) fail(404, '缺陷不存在');
  return detail;
}

/** 队列相邻缺陷：详情页顶部「上一条 / 下一条」导航；权限口径与详情读取一致。 */
export async function getDefectNeighbors(actor: DefectActor, defectId: number): Promise<any> {
  const defect = await requireDefect(actor, 'bug.read', defectId);
  return defectsRepo.findDefectNeighbors(Number(defect.project_id), defectId);
}

export async function patchDefect(actor: DefectActor, defectId: number, body: Record<string, any>): Promise<any> {
  try {
    const input = { ...(body || {}) };
    const current = await defectsRepo.findDefectById(defectId);
    if (!current) fail(404, 'defect_not_found');
    const permission = input.status && input.status !== current.status ? transitionPermission(String(input.status)) : 'bug.assign';
    await requireBug(actor, permission, current.project_id);
    if (input.status === 'resolved' && Number(current.assignee_user_id) !== Number(actor?.id) && !await hasPermissionAsync(actor!.id, 'bug.assign', current.project_id)) {
      fail(403, 'permission_denied', { permission: 'bug.resolve' });
    }
    if (input.status && input.status !== current.status) {
      return await transitionDefect(defectId, input, actor);
    }
    return await transitionDefect(defectId, { ...input, status: current.status }, actor);
  } catch (error: unknown) {
    rethrowApiError(error, 400, '缺陷更新失败');
  }
}

export async function transitionDefectRoute(actor: DefectActor, defectId: number, body: Record<string, any>): Promise<any> {
  if (!body?.status) fail(400, '目标状态必填');
  const current = await requireDefect(actor, transitionPermission(String(body.status)), defectId);
  const nodeOwner = ['resolved', 'pending_verification'].includes(current.status) ? current.verifier_user_id : current.assignee_user_id;
  if (nodeOwner && Number(nodeOwner) !== Number(actor?.id)) {
    if (actor?.role !== 'admin') fail(403, 'permission_denied', { permission: 'bug.transition' });
  }
  if (body.status === 'resolved' && Number(current.assignee_user_id) !== Number(actor?.id) && !await hasPermissionAsync(actor!.id, 'bug.assign', current.project_id)) {
    fail(403, 'permission_denied', { permission: 'bug.resolve' });
  }
  try {
    return await transitionDefect(defectId, { ...body, status: body.status }, actor);
  } catch (error: unknown) {
    rethrowApiError(error, 400, '状态变更失败');
  }
}

export async function transitionDefect(id: number, body: DefectInput, actor: DefectActor): Promise<any> {
  try {
    const current = await defectsRepo.findDefectById(id);
    if (!current) fail(404, '缺陷不存在');
    const b = body || {};
    const input = { ...(b.input || {}), transition_note: b.transition_note, verification_note: b.verification_note };
    const nodeOwner = ['resolved', 'pending_verification'].includes(current.status)
      ? (current.verifier_user_id || (current.status === 'pending_verification' ? current.reporter_user_id : null))
      : current.assignee_user_id;
    if (current.status !== b.status && nodeOwner && Number(nodeOwner) !== Number(actor?.id)) {
      if (actor?.role !== 'admin') fail(403, '当前节点负责人才能执行流转');
    }
    if (b.expected_updated_at && String(b.expected_updated_at) !== String(current.updated_at)) {
      fail(409, '缺陷已被其他人更新，请刷新后重试');
    }
    const next = {
      title: b.title === undefined ? current.title : String(b.title).trim(),
      description: b.description === undefined ? current.description : String(b.description),
      severity: b.severity || current.severity,
      priority: b.priority || current.priority,
      status: b.status || current.status,
      defect_type: b.defect_type || current.defect_type,
      environment: b.environment === undefined ? current.environment : b.environment,
      assignee_user_id: b.assignee_user_id === undefined ? current.assignee_user_id : (b.assignee_user_id || null),
      verifier_user_id: b.verifier_user_id === undefined
        ? (['resolved', 'pending_verification'].includes(String(b.status || current.status))
          ? (resolveVerifierId(current.verifier_user_id, current.reporter_user_id, current.resolver_user_id) ?? (b.assignee_user_id || null))
          : current.verifier_user_id)
        : (b.verifier_user_id || null),
      resolution: b.resolution === undefined ? current.resolution : b.resolution,
      resolution_type: b.resolution_type === undefined ? current.resolution_type : b.resolution_type,
      found_in_version_id: b.found_in_version_id === undefined ? current.found_in_version_id : (b.found_in_version_id || null),
      fixed_in_version_id: b.fixed_in_version_id === undefined ? current.fixed_in_version_id : (b.fixed_in_version_id || null),
      target_fix_date: b.target_fix_date === undefined ? current.target_fix_date : (b.target_fix_date || null),
      duplicate_of_defect_id: b.duplicate_of_defect_id === undefined ? current.duplicate_of_defect_id : (b.duplicate_of_defect_id || null),
      labels: b.labels === undefined ? labels(parseJson(current.labels, [])) : labels(b.labels),
      snapshot: b.snapshot === undefined ? parseJson(current.snapshot, {}) : b.snapshot,
      custom_fields: b.custom_fields === undefined ? parseJson(current.custom_fields, {}) : sanitizeCustomFields(b.custom_fields),
    };
    if (!next.title) fail(400, '缺陷标题不能为空');
    if (next.duplicate_of_defect_id === id) fail(400, '不能关联自身为重复缺陷');
    if (next.duplicate_of_defect_id) {
      const master = await defectsRepo.findDefectInProject(Number(next.duplicate_of_defect_id), current.project_id);
      if (!master) fail(400, '重复缺陷必须关联同项目的有效主缺陷');
    }
    const versionCount = await defectsRepo.countProjectVersions(current.project_id);
    const transitionError = validateDefectTransition({
      currentStatus: current.status,
      nextStatus: next.status,
      actorId: actor?.id,
      resolverId: current.resolver_user_id,
      verifierId: next.verifier_user_id,
      reporterId: current.reporter_user_id,
      resolutionType: next.resolution_type,
      duplicateOfDefectId: next.duplicate_of_defect_id,
      fixedVersionId: next.fixed_in_version_id,
      targetFixDate: next.target_fix_date,
      hasProjectVersions: versionCount > 0,
      note: b.transition_note,
      verificationNote: b.verification_note,
    });
    if (transitionError) fail(409, transitionError);
    if (current.status !== next.status) {
      const nodeInputError = validateNodeInput(next.status, input, current.status);
      if (nodeInputError) fail(409, nodeInputError);
    }
    if (current.status !== next.status) {
      const needsAssignee = next.status !== 'closed';
      const assignedTo = ['resolved', 'pending_verification'].includes(next.status) ? next.verifier_user_id : next.assignee_user_id;
      if (needsAssignee && !assignedTo) fail(409, '进入下一节点前必须选择负责人');
    }
    const becomesResolved = next.status === 'resolved' && current.status !== 'resolved';
    const becomesClosed = next.status === 'closed' && current.status !== 'closed';
    if (becomesResolved && next.verifier_user_id === actor?.id) fail(409, '解决者不能指定自己为验证人');
    if (becomesResolved && !next.resolution) next.resolution = next.resolution_type;
    const timestamp = now();
    const wasPaused = pausedStatus(current.status);
    const willPause = pausedStatus(next.status);
    const pauseSeconds = !willPause && wasPaused ? elapsedSeconds(current.sla_paused_at, timestamp) : 0;
    const nextPausedAt = willPause && !wasPaused ? timestamp : (willPause ? current.sla_paused_at : null);
    const cycle = becomesResolved ? Number(current.verification_cycle || 0) + 1 : Number(current.verification_cycle || 0);
    const firstResponseAt = current.first_response_at || (current.status === 'new' && next.status !== 'new' ? timestamp : null);
    const inProgressAt = current.in_progress_at || (next.status === 'in_progress' && current.status !== 'in_progress' ? timestamp : null);
    const reopenedAt = next.status === 'reopened' && current.status !== 'reopened' ? timestamp : current.reopened_at;
    const reopenReason = next.status === 'reopened' && current.status !== 'reopened' ? String(b.transition_note || '').trim() : current.reopen_reason;
    const reopened = next.status === 'reopened' && current.status !== 'reopened';
    const verificationNote = becomesClosed ? String(b.verification_note || '').trim() : reopened ? null : current.verification_note;
    if (reopened) {
      next.resolution = null;
      next.resolution_type = null;
      next.duplicate_of_defect_id = null;
      next.fixed_in_version_id = null;
    }
    await defectsRepo.updateDefectTransition({
      id,
      title: next.title,
      description: sanitizeMarkdown(next.description),
      severity: next.severity,
      priority: next.priority,
      status: next.status,
      defectType: next.defect_type,
      environment: next.environment || null,
      assigneeUserId: next.assignee_user_id || null,
      verifierUserId: next.verifier_user_id || null,
      resolution: next.resolution || null,
      resolutionType: next.resolution_type || null,
      foundInVersionId: next.found_in_version_id || null,
      fixedInVersionId: next.fixed_in_version_id || null,
      targetFixDate: next.target_fix_date || null,
      duplicateOfDefectId: next.duplicate_of_defect_id || null,
      labels: JSON.stringify(next.labels),
      snapshot: JSON.stringify(next.snapshot),
      customFields: JSON.stringify(next.custom_fields ?? {}),
      resolverUserId: becomesResolved ? (actor?.id || null) : (current.resolver_user_id || null),
      resolvedAt: becomesResolved ? timestamp : (current.resolved_at || null),
      verificationNote: verificationNote || null,
      verifiedAt: becomesClosed ? timestamp : (current.verified_at || null),
      firstResponseAt: firstResponseAt || null,
      inProgressAt: inProgressAt || null,
      verificationCycle: cycle,
      reopenedAt: reopenedAt || null,
      reopenReason: reopenReason || null,
      slaPausedSeconds: Number(current.sla_paused_seconds || 0) + pauseSeconds,
      slaPausedAt: nextPausedAt || null,
      updatedAt: timestamp,
    });
    if (current.status !== next.status) {
      const assignedTo = next.status === 'closed' ? null : (['resolved', 'pending_verification'].includes(next.status) ? next.verifier_user_id : next.assignee_user_id);
      const previous = await defectsRepo.findOpenNodeAssignment(id);
      if (previous?.id) {
        await defectsRepo.completeNodeAssignment(
          previous.id,
          timestamp,
          JSON.stringify({ transition_note: b.transition_note || null, verification_note: b.verification_note || null }),
        );
      }
      await defectsRepo.insertDefectNodeAssignment({
        defectId: id,
        fromStatus: current.status,
        toStatus: next.status,
        assignedByUserId: actor?.id || null,
        assignedToUserId: assignedTo || null,
        inputJson: JSON.stringify(b.input || { transition_note: b.transition_note || null, verification_note: b.verification_note || null }),
        enteredAt: timestamp,
      });
    }
    const action = current.status !== next.status ? 'status_changed' : 'updated';
    await recordFieldChanges(id, actor?.id, action, current, next, DEFECT_CHANGE_FIELDS);
    if (current.assignee_user_id !== next.assignee_user_id && next.assignee_user_id !== actor?.id) {
      await notifyUser(next.assignee_user_id, current.project_id, id, 'assignment', '你被指派为缺陷负责人', next.title);
    }
    if (current.verifier_user_id !== next.verifier_user_id && next.verifier_user_id !== actor?.id) {
      await notifyUser(next.verifier_user_id, current.project_id, id, 'verification', '你被指定为缺陷验证人', next.title);
    }
    if (current.status !== next.status) {
      await notifyWatchers(id, current.project_id, actor?.id, 'status_changed', `缺陷状态变更为${statusLabel(next.status)}`, next.title);
    }
    if (['resolved', 'pending_verification'].includes(next.status) && !['resolved', 'pending_verification'].includes(current.status)) {
      try {
        await notifyRegressionRelatedUsers(id, current.project_id, actor?.id, next.title, next.status);
      } catch (notifyError) {
        console.error('[defects] 回归联动通知失败', notifyError);
      }
    }
    logAudit(actor?.display_name || actor?.username, 'defect_update', `defect:${id}`, `${statusLabel(current.status)} -> ${statusLabel(next.status)}`);
    return await getDefectDetail(id);
  } catch (error: unknown) {
    rethrowApiError(error, 400, '状态流转失败');
  }
}

export async function batchUpdateDefects(actor: DefectActor, body: Record<string, any>): Promise<any> {
  const ids = Array.isArray(body?.ids) ? body.ids.map(Number).filter(Number.isInteger).slice(0, 100) : [];
  if (!ids.length) fail(400, '请选择缺陷');
  const fields = body?.fields || {};
  const allowed = ['assignee_user_id', 'verifier_user_id', 'target_fix_date', 'priority', 'labels', 'labels_add'];
  const changed = allowed.filter((key) => fields[key] !== undefined);
  if (!changed.length) fail(400, '未提供可批量更新的字段');
  const projectId = body?.project_id ? Number(body.project_id) : null;
  const rows = await defectsRepo.listDefectsByIds(ids);
  for (const row of rows) await requireBug(actor, 'bug.assign', row.project_id);
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  const succeeded: number[] = [];
  const failed: { id: number; error: string }[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) { failed.push({ id, error: '缺陷不存在' }); continue; }
    if (projectId && Number(row.project_id) !== projectId) { failed.push({ id, error: '缺陷不属于当前项目' }); continue; }
    try {
      const next = {
        ...row,
        ...fields,
        labels: fields.labels_add !== undefined
          ? labels([...parseJson(row.labels, []), ...labels(fields.labels_add)])
          : (fields.labels === undefined ? parseJson(row.labels, []) : labels(fields.labels)),
      };
      await defectsRepo.updateDefectBatchFields({
        id: Number(row.id),
        assigneeUserId: next.assignee_user_id || null,
        verifierUserId: next.verifier_user_id || null,
        targetFixDate: next.target_fix_date || null,
        priority: next.priority || row.priority,
        labels: JSON.stringify(next.labels),
        updatedAt: now(),
      });
      await recordFieldChanges(row.id, actor?.id, 'batch_updated', row, next, changed);
      if (row.assignee_user_id !== next.assignee_user_id && next.assignee_user_id !== actor?.id) {
        void notifyUser(next.assignee_user_id, row.project_id, row.id, 'assignment', '你被指派为缺陷负责人', next.title).catch(notifyFailureHandler('批量指派通知'));
      }
      if (row.verifier_user_id !== next.verifier_user_id && next.verifier_user_id !== actor?.id) {
        void notifyUser(next.verifier_user_id, row.project_id, row.id, 'verification', '你被指定为缺陷验证人', next.title).catch(notifyFailureHandler('批量验证人通知'));
      }
      succeeded.push(id);
    } catch (error: unknown) {
      failed.push({ id, error: errorMessage(error, '更新失败') });
    }
  }
  return { ok: failed.length === 0, count: succeeded.length, succeeded, failed };
}

export async function batchTransitionDefects(actor: DefectActor, body: Record<string, any>): Promise<any> {
  const ids = Array.isArray(body?.ids) ? body.ids.map(Number).filter(Number.isInteger).slice(0, 100) : [];
  const status = String(body?.status || '');
  if (!ids.length || !status) fail(400, '请选择缺陷和目标状态');
  const rows = await defectsRepo.listDefectBatchStates(ids);
  const permission = transitionPermission(status);
  for (const row of rows) await requireBug(actor, permission, row.project_id);
  if (status === 'resolved') {
    for (const row of rows) {
      if (Number(row.assignee_user_id) !== Number(actor?.id) && !(await hasPermissionAsync(actor!.id, 'bug.assign', row.project_id))) {
        fail(403, 'permission_denied', { permission: 'bug.resolve' });
      }
    }
  }
  const succeeded: number[] = [];
  const failed: { id: number; error: string }[] = [];
  for (const id of ids) {
    try {
      await transitionDefect(id, { ...(body || {}), status }, actor);
      succeeded.push(id);
    } catch (error: unknown) {
      failed.push({ id, error: errorMessage(error, '状态流转失败') });
    }
  }
  return { ok: failed.length === 0, count: succeeded.length, succeeded, failed };
}

export async function mergeDefects(actor: DefectActor, sourceId: number, body: Record<string, any>): Promise<any> {
  const targetId = Number(body?.target_id);
  if (!targetId || sourceId === targetId) fail(400, '请选择有效的主缺陷');
  const source = await defectsRepo.findDefectById(sourceId);
  const target = await defectsRepo.findDefectById(targetId);
  if (!source || !target || source.project_id !== target.project_id) fail(400, '主缺陷必须属于同一项目');
  await requireBug(actor, 'bug.resolve', source.project_id);
  try {
    await asyncDb.tx(async (tx) => {
      await defectsRepo.mergeDefectLinks(sourceId, targetId, tx);
    });
    await transitionDefect(sourceId, {
      status: 'resolved',
      resolution_type: 'duplicate',
      duplicate_of_defect_id: targetId,
      transition_note: String(body?.note || `合并至 ${target.defect_no}`),
      verifier_user_id: source.verifier_user_id || actor?.id,
    }, actor);
    await recordEvent(targetId, actor?.id, 'merge_received', null, { source_id: sourceId, source_no: source.defect_no });
    return await getDefectDetail(sourceId);
  } catch (error: unknown) {
    rethrowApiError(error, 400, '合并缺陷失败');
  }
}

export async function addDefectSubscribers(actor: DefectActor, defectId: number, body: Record<string, any>): Promise<any> {
  const projectId = await defectsRepo.findDefectProjectId(defectId);
  if (!projectId) fail(404, '缺陷不存在');
  await requireBug(actor, 'bug.read', projectId);
  const ids = Array.isArray(body?.user_ids)
    ? body.user_ids.map(Number).filter(Number.isInteger).slice(0, 50)
    : [Number(body?.user_id || actor?.id)];
  await asyncDb.tx(async (tx) => {
    for (const userId of ids) await defectsRepo.insertWatcherIfEligible(defectId, userId, tx);
  });
  return await getDefectDetail(defectId);
}

/* ---------------- 详情附属 ---------------- */

export async function getDefectLinkOptions(actor: DefectActor, defectId: number): Promise<any> {
  const projectId = await defectsRepo.findDefectProjectId(defectId);
  if (!projectId) fail(404, '缺陷不存在');
  await requireBug(actor, 'bug.read', projectId);
  return defectsRepo.listDefectLinkOptions(projectId);
}

export async function getDefectSla(actor: DefectActor, defectId: number): Promise<any> {
  const defect = await defectsRepo.findDefectSlaRow(defectId);
  if (!defect) fail(404, '缺陷不存在');
  const projectId = await defectsRepo.findDefectProjectId(defectId);
  await requireBug(actor, 'bug.read', projectId);
  const toMs = (value: unknown) => value ? Date.parse(String(value).replace(' ', 'T')) : Date.now();
  const seconds = (from: unknown, to: unknown) => Math.max(0, Math.floor((toMs(to) - toMs(from)) / 1000));
  const response = defect.first_response_at ? seconds(defect.created_at, defect.first_response_at) : null;
  const resolution = defect.resolved_at ? Math.max(0, seconds(defect.created_at, defect.resolved_at) - Number(defect.sla_paused_seconds || 0)) : null;
  const verification = defect.verified_at && defect.resolved_at ? seconds(defect.resolved_at, defect.verified_at) : null;
  const overdue = Boolean(defect.target_fix_date && isOpenDefect(defect.status) && Date.parse(`${defect.target_fix_date}T23:59:59`) < Date.now());
  return { response_seconds: response, resolution_seconds: resolution, verification_seconds: verification, overdue, target_fix_date: defect.target_fix_date };
}

export async function getDefectAudit(actor: DefectActor, defectId: number): Promise<any[]> {
  await requireDefectProject(actor, defectId);
  const rows = await defectsRepo.listDefectEvents(defectId);
  return rows.map((row) => ({ ...row, before: parseJson(row.before_json, null), after: parseJson(row.after_json, null) }));
}

export async function getDefectFlow(actor: DefectActor, defectId: number): Promise<any[]> {
  await requireDefectProject(actor, defectId);
  const rows = await defectsRepo.listDefectFlow(defectId);
  return rows.map((row) => ({ ...row, input: parseJson(row.input_json, {}), completion: parseJson(row.completion_json, {}) }));
}

export async function getQualityGate(actor: DefectActor, rawProjectId: unknown): Promise<any> {
  const projectId = Number(rawProjectId);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireBug(actor, 'bug.read', projectId);
  const counts = await defectsRepo.getQualityGateCounts(projectId, OPEN_DEFECT_STATUSES);
  return {
    pass: counts.p0p1 === 0 && counts.overdue === 0 && counts.pendingVerification === 0,
    blockers: { p0p1: counts.p0p1, overdue: counts.overdue, pending_verification: counts.pendingVerification },
  };
}

export async function getDefectWatchers(actor: DefectActor, defectId: number): Promise<any[]> {
  await requireDefectProject(actor, defectId);
  return defectsRepo.listDefectWatchers(defectId);
}

export async function addDefectWatcher(actor: DefectActor, defectId: number, body: Record<string, any>): Promise<any> {
  const userId = Number(body?.user_id || actor?.id);
  const projectId = await defectsRepo.findDefectProjectId(defectId);
  if (!projectId) fail(404, '缺陷不存在');
  await requireBug(actor, userId === actor?.id ? 'bug.read' : 'bug.assign', projectId);
  const user = await defectsRepo.findActiveUser(userId);
  if (!user) fail(400, '关注人不存在');
  await defectsRepo.insertWatcher(defectId, userId);
  if (userId !== actor?.id) {
    void notifyUser(userId, projectId, defectId, 'watcher', '你开始关注一个缺陷', `缺陷 #${defectId}`).catch(notifyFailureHandler('关注通知'));
  }
  return await getDefectDetail(defectId);
}

export async function removeDefectWatcher(actor: DefectActor, defectId: number, userId: number): Promise<any> {
  const projectId = await defectsRepo.findDefectProjectId(defectId);
  if (!projectId) fail(404, '缺陷不存在');
  await requireBug(actor, userId === actor?.id ? 'bug.read' : 'bug.assign', projectId);
  await defectsRepo.deleteWatcher(defectId, userId);
  return await getDefectDetail(defectId);
}

/* ---------------- 删除 / 恢复 ---------------- */

export async function deleteDefect(actor: DefectActor, defectId: number): Promise<any> {
  if (actor?.role !== 'admin') fail(403, '只有管理员可以删除缺陷');
  const defect = await defectsRepo.findDefectDeleteState(defectId);
  if (!defect) fail(404, '缺陷不存在');
  if (defect.deleted_at) fail(409, '缺陷已删除');
  await defectsRepo.softDeleteDefect(defectId, now());
  await recordEvent(defectId, actor?.id, 'defect_deleted', { defect_no: defect.defect_no, title: defect.title }, null);
  logAudit(actor?.display_name || actor?.username, 'defect_delete', `defect:${defectId}`, `软删除缺陷 ${defect.defect_no}`);
  return { ok: true, id: defectId };
}

export async function restoreDefect(actor: DefectActor, defectId: number): Promise<any> {
  if (actor?.role !== 'admin') fail(403, '只有管理员可以恢复缺陷');
  const defect = await defectsRepo.findDefectDeleteState(defectId);
  if (!defect) fail(404, '缺陷不存在');
  if (!defect.deleted_at) fail(409, '缺陷未被删除');
  await defectsRepo.restoreDefect(defectId);
  await recordEvent(defectId, actor?.id, 'defect_restored', null, { defect_no: defect.defect_no });
  logAudit(actor?.display_name || actor?.username, 'defect_restore', `defect:${defectId}`, `恢复缺陷 ${defect.defect_no}`);
  return { ok: true, id: defectId };
}

/* ---------------- 附件 ---------------- */

function unlinkStoredFile(storageKey: string): void {
  if (!storageKey || storageKey === '.' || storageKey === '..' || /[\\/:*?"<>|\0-\x1f\x7f]/.test(storageKey)) return;
  const file = join(ATTACH_DIR, storageKey);
  if (existsSync(file)) {
    try { unlinkSync(file); } catch { /* 已被并发删除 */ }
  }
  try { unlinkSync(join(ATTACH_DIR, '..', 'attachments-thumbs', `${storageKey}.webp`)); } catch { /* 无缩略图 */ }
}

async function requireManageableDefect(actor: DefectActor, defectId: number): Promise<defectsRepo.DefectRow> {
  const defect = await defectsRepo.findDefectManageRow(defectId);
  if (!defect) fail(404, '缺陷不存在');
  if (!await hasPermissionAsync(actor!.id, 'bug.assign', defect.project_id) && Number(defect.reporter_user_id) !== Number(actor?.id)) {
    fail(403, 'permission_denied', { permission: 'bug.assign' });
  }
  return defect;
}

export async function uploadDefectAttachment(
  actor: DefectActor,
  defectId: number,
  file: { originalName: string; storageKey: string; mime: string | null; size: number | null },
): Promise<any> {
  await requireManageableDefect(actor, defectId);
  const filename = safeAttachmentName(decodeUploadName(file.originalName || ''));
  await defectsRepo.insertDefectAttachment({
    defectId,
    storageKey: file.storageKey,
    filename,
    mime: file.mime,
    size: file.size,
    uploadedByUserId: actor?.id || null,
    createdAt: now(),
  });
  await recordEvent(defectId, actor?.id, 'attachment_added', null, { filename, stored_name: file.storageKey });
  logAudit(actor?.display_name || actor?.username, 'attachment_upload', `defect:${defectId}`, `上传缺陷附件 ${filename}`);
  return await getDefectDetail(defectId);
}

export async function deleteDefectAttachment(actor: DefectActor, defectId: number, attachmentId: number): Promise<any> {
  await requireManageableDefect(actor, defectId);
  const row = await defectsRepo.findDefectAttachment(attachmentId, defectId);
  if (!row) fail(404, '附件不存在');
  await defectsRepo.deleteDefectAttachment(Number(row.id));
  await recordEvent(defectId, actor?.id, 'attachment_removed', { filename: row.filename }, null);
  logAudit(actor?.display_name || actor?.username, 'attachment_delete', `defect:${defectId}`, `删除缺陷附件 ${row.filename}`);
  if ((await executionAccessRepo.countAttachmentReferences(String(row.storage_key))) === 0) unlinkStoredFile(String(row.storage_key));
  return await getDefectDetail(defectId);
}
