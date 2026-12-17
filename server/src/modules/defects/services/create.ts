/** 缺陷创建用例：手工建单、执行记录带入与预览。 */
import { randomBytes } from 'node:crypto';
import { ApiError } from '../../../errors.js';
import { asyncDb, now } from '../../../db.js';
import * as defectsRepo from '../repositories/index.js';
import { logAudit } from '../../platform/public.js';
import { getDefectDetail } from './detail.js';
import { buildDefectSnapshot, type DefectSnapshotInput } from '../domain/snapshot.js';
import {
  fail, rethrowApiError, parseJson, labels, sanitizeCustomFields, buildDefectNo,
  recordEvent, notifyUser, requireBug, type DefectActor, type DefectInput,
} from './shared.js';

/* ---------------- 创建 ---------------- */

export async function createDefect(input: DefectInput, user: DefectActor, source = 'manual'): Promise<any> {
  try {
    const projectId = Number(input.project_id);
    const title = String(input.title || '').trim();
    const defectSource = source === 'manual' && input.source ? String(input.source) : source;
    if (!projectId || !title) fail(400, '项目和缺陷标题必填');
    if (defectSource === 'execution' && !input.assignee_user_id) fail(400, '执行来源缺陷必须选择负责人');
    const snapshot = input.snapshot && typeof input.snapshot === 'object' && 'precondition' in input.snapshot
      ? input.snapshot
      : buildDefectSnapshot(input as unknown as DefectSnapshotInput);

    const id = await asyncDb.tx(async (tx) => {
      const createdId = await defectsRepo.insertDefect({
        projectId,
        defectNo: `TEMP-${Date.now()}-${randomBytes(4).toString('hex')}`,
        title,
        description: String(input.description || ''),
        severity: String(input.severity || 'medium'),
        priority: String(input.priority || 'P2'),
        defectType: String(input.defect_type || 'functional'),
        environment: input.environment ? String(input.environment) : null,
        reporterUserId: user?.id || null,
        assigneeUserId: input.assignee_user_id ? Number(input.assignee_user_id) : null,
        verifierUserId: input.verifier_user_id ? Number(input.verifier_user_id) : null,
        source: defectSource,
        snapshot: JSON.stringify(snapshot),
        foundInVersionId: input.found_in_version_id ? Number(input.found_in_version_id) : null,
        targetFixDate: input.target_fix_date ? String(input.target_fix_date) : null,
        labels: JSON.stringify(labels(input.labels)),
        customFields: JSON.stringify(sanitizeCustomFields(input.custom_fields)),
      }, tx);
      await defectsRepo.updateDefectNumber(createdId, await buildDefectNo(projectId, createdId, tx), now(), tx);

      const snapshotAttachments = (snapshot as Record<string, unknown>).attachments;
      const createAttachments = Array.isArray(input.attachments)
        ? input.attachments
        : Array.isArray(snapshotAttachments) ? snapshotAttachments : [];
      for (const rawItem of createAttachments) {
        const item = rawItem as Record<string, any> | null;
        if (!item?.stored_name) continue;
        await defectsRepo.insertDefectAttachmentIgnore({
          defectId: createdId,
          storageKey: String(item.stored_name),
          filename: String(item.name || item.stored_name),
          mime: item.mime || null,
          size: item.size ?? null,
          uploadedByUserId: user?.id || null,
          createdAt: now(),
        }, tx);
      }
      for (const caseId of Array.isArray(input.case_ids) ? input.case_ids : []) {
        if (!(await defectsRepo.caseExistsInProject(Number(caseId), projectId, tx))) {
          throw new Error('关联用例不属于当前项目');
        }
        await defectsRepo.insertDefectCase(createdId, Number(caseId), String(input.relation_type || 'found_by'), tx);
      }
      for (const execId of Array.isArray(input.exec_record_ids) ? input.exec_record_ids : []) {
        if (!(await defectsRepo.execRecordExistsInProject(Number(execId), projectId, tx))) {
          throw new Error('关联执行记录不属于当前项目');
        }
        await defectsRepo.insertDefectExecRecord(createdId, Number(execId), tx);
        await defectsRepo.linkExecRecordToDefect(createdId, Number(execId), `/defects?open=${createdId}`, tx);
      }
      for (const versionId of Array.isArray(input.version_ids) ? input.version_ids : []) {
        if (!(await defectsRepo.versionExistsInProject(Number(versionId), projectId, tx))) {
          throw new Error('关联版本不属于当前项目');
        }
        await defectsRepo.insertDefectVersion(createdId, Number(versionId), tx);
      }
      if (input.requirement_id || input.requirement_point_id) {
        const belongs = input.requirement_point_id
          ? await defectsRepo.requirementPointExistsInProject(Number(input.requirement_point_id), projectId, tx)
          : await defectsRepo.requirementExistsInProject(Number(input.requirement_id), projectId, tx);
        if (!belongs) throw new Error('关联需求不属于当前项目');
        await defectsRepo.insertDefectRequirement(
          createdId,
          input.requirement_id ? Number(input.requirement_id) : null,
          input.requirement_point_id ? Number(input.requirement_point_id) : null,
          tx,
        );
      }
      await defectsRepo.insertDefectNodeAssignment({
        defectId: createdId,
        fromStatus: null,
        toStatus: 'new',
        assignedByUserId: user?.id || null,
        assignedToUserId: input.assignee_user_id ? Number(input.assignee_user_id) : (user?.id || null),
        inputJson: JSON.stringify(snapshot),
      }, tx);
      return createdId;
    });

    // 审计事件放在事务提交后写：事件流属旁路留痕，失败只告警，不反噬缺陷创建。
    await recordEvent(id, user?.id, 'created', null, { title, source: defectSource, assignee_user_id: input.assignee_user_id || null });
    const created = await defectsRepo.findDefectAssignment(id);
    if (created?.assignee_user_id && created.assignee_user_id !== user?.id) {
      await notifyUser(created.assignee_user_id, created.project_id, id, 'assignment', '你被指派为新缺陷负责人', title);
    }
    if (created?.verifier_user_id && created.verifier_user_id !== user?.id) {
      await notifyUser(created.verifier_user_id, created.project_id, id, 'verification', '你被指定为新缺陷验证人', title);
    }
    logAudit(user?.display_name || user?.username, 'defect_create', `defect:${id}`, title);
    return await getDefectDetail(id);
  } catch (error: unknown) {
    rethrowApiError(error, 400, '创建缺陷失败');
  }
}

export async function getDefectFromExecutionPreview(actor: DefectActor, recordId: number): Promise<any> {
  const record = await defectsRepo.findExecRecordWithCase(recordId);
  if (!record) fail(404, '执行记录不存在');
  await requireBug(actor, 'bug.create', record.project_id);
  if (record.defect_id) {
    throw new ApiError(409, '该执行记录已关联缺陷', { error: '该执行记录已关联缺陷', defect_id: record.defect_id });
  }
  const custom = parseJson(record.custom, {});
  return {
    project_id: record.project_id,
    title: `${record.case_title}：执行结果异常`,
    description: String(record.note || '').trim(),
    severity: 'medium',
    priority: 'P2',
    defect_type: 'functional',
    source: 'execution',
    case_ids: [record.case_id],
    exec_record_ids: [record.id],
    version_ids: record.version_id ? [record.version_id] : [],
    found_in_version_id: record.version_id || null,
    requirement_point_id: record.requirement_point_id || null,
    snapshot: {
      case_title: record.case_title,
      external_id: record.external_id,
      precondition: record.precondition || '',
      test_data: custom.test_data || '',
      steps: parseJson(record.case_steps, []),
      expected: record.expected || '',
      actual: record.note || '',
      result: record.result,
      executor: record.executor,
      executed_at: record.executed_at,
      version_name: record.version_name || '',
      round_name: record.round_name || '',
      attachments: parseJson(record.attachments, []),
      environment: parseJson(record.snapshot, {}).environment || {},
    },
  };
}

export async function createDefectFromExecution(actor: DefectActor, body: Record<string, any>): Promise<any> {
  const recordId = Number(body?.exec_record_id);
  const record = await defectsRepo.findExecRecordWithCase(recordId);
  if (!record) fail(404, '执行记录不存在');
  await requireBug(actor, 'bug.create', record.project_id);
  try {
    const snapshot = {
      case_title: record.case_title,
      external_id: record.external_id,
      precondition: record.precondition || '',
      test_data: parseJson(record.custom, {}).test_data || '',
      steps: parseJson(record.case_steps, []),
      expected: record.expected || '',
      actual: record.note || '',
      result: record.result,
      executor: record.executor,
      executed_at: record.executed_at,
      version_name: record.version_name || '',
      round_name: record.round_name || '',
      attachments: parseJson(record.attachments, []),
    };
    const detail = await createDefect({
      project_id: record.project_id,
      title: String(body?.title || `${record.case_title}：执行结果异常`).trim(),
      description: String(body?.description || record.note || '').trim(),
      severity: body?.severity || 'medium',
      priority: body?.priority || 'P2',
      source: 'execution',
      snapshot,
      case_ids: [record.case_id],
      exec_record_ids: [record.id],
      version_ids: record.version_id ? [record.version_id] : [],
      found_in_version_id: record.version_id || null,
      requirement_point_id: record.requirement_point_id,
    }, actor, 'execution');
    await defectsRepo.linkExecRecordFromExecution(detail.id, record.id, `/defects?open=${detail.id}`);
    if (record.round_id) {
      await defectsRepo.updateRoundCaseExecutionDefect(record.round_id, record.case_id, record.id, detail.id);
      await defectsRepo.insertExecutionEvent({
        roundId: record.round_id,
        caseId: record.case_id,
        recordId: record.id,
        eventType: 'defect_linked',
        beforeJson: JSON.stringify({ defect_id: null }),
        afterJson: JSON.stringify({ defect_id: detail.id, defect_no: detail.defect_no }),
        actorUserId: actor?.id || null,
      });
    }
    return detail;
  } catch (error: unknown) {
    rethrowApiError(error, 400, '创建缺陷失败');
  }
}
