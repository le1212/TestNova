/** 用例 AI 改进稿：生成草稿与应用。 */
import { asyncDb, now } from '../../../db.js';
import { ApiError } from '../../../errors.js';
import { logAudit } from '../../platform/public.js';
import { buildCapabilityContext } from '../../ai/index.js';
import { splitSteps } from './caseImport.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { runCapability, CapabilityError } from '../../../ai/capabilities/index.js';
import type { CapabilityContext } from '../../../ai/capabilities/index.js';
import * as casesRepo from '../repositories/index.js';
import {
  assertPermission, canEditCaseUser, describeCaseValue, fail, logCaseAction, stepsText,
  type CaseActor, type CaseFieldChange, CASE_NOT_FOUND,
} from './shared.js';

function capabilityFailure(error: unknown): never {
  if (error instanceof CapabilityError) {
    throw new ApiError(error.status, error.message, { error: error.message, code: error.code });
  }
  console.error('[ai-capability] unexpected failure', error);
  throw new ApiError(500, 'AI 能力执行失败，请稍后重试', { error: 'AI 能力执行失败，请稍后重试' });
}

function capabilityContext(actor: CaseActor, payload: Record<string, unknown>): CapabilityContext {
  return buildCapabilityContext(actor, payload as Record<string, unknown>);
}

export async function draftCaseImprovement(
  actor: CaseActor,
  rawCaseId: string,
  codes: unknown,
) {
  try {
    const result = await runCapability(
      'case-improve-draft',
      { case_id: Number(rawCaseId), codes },
      capabilityContext(actor, { case_id: Number(rawCaseId), codes }),
    );
    return result.data;
  } catch (error) {
    capabilityFailure(error);
  }
}

export async function draftExecutionImprovement(
  actor: CaseActor,
  rawCaseId: string,
  rawRecordId: unknown,
) {
  const caseId = Number(rawCaseId);
  const recordId = Number(rawRecordId);
  if (!Number.isInteger(caseId) || caseId <= 0) fail(400, '用例 ID 非法');
  if (!Number.isInteger(recordId) || recordId <= 0) fail(400, '缺少执行记录 ID');
  try {
    const result = await runCapability(
      'execution-improve-draft',
      { case_id: caseId, record_id: recordId },
      capabilityContext(actor, { case_id: caseId, record_id: recordId }),
    );
    return result.data;
  } catch (error) {
    capabilityFailure(error);
  }
}

export async function applyCaseImprovement(
  actor: CaseActor,
  rawCaseId: string,
  body: Record<string, any> | undefined,
) {
  const caseId = Number(rawCaseId);
  const row = await casesRepo.findActiveCaseById(caseId);
  if (!row) fail(404, CASE_NOT_FOUND);
  await assertPermission(actor, 'case.write', Number(row.project_id));
  if (!(await canEditCaseUser(actor, row.author as string | null))) {
    fail(403, '仅用例负责人或管理员可应用改进稿，可通过留言反馈问题');
  }
  const suggestionId = Number(body?.suggestion_id);
  const suggestion = await casesRepo.findCaseSuggestion(suggestionId, caseId);
  if (!suggestion) fail(404, '改进稿不存在或已被应用，请刷新后重试');
  let draft: Record<string, any> = {};
  try { draft = JSON.parse(suggestion.output_json || '{}') || {}; } catch { draft = {}; }
  const fields = body?.fields && typeof body.fields === 'object' ? body.fields as Record<string, any> : {};
  const draftFields = new Set(
    (['precondition', 'steps', 'expected'] as const).filter((key) => (
      key === 'steps'
        ? Array.isArray(draft.steps) && draft.steps.length > 0
        : typeof draft[key] === 'string' && draft[key].trim() !== ''
    )),
  );
  const outsideDraft = Object.keys(fields).filter((key) => !draftFields.has(key as 'precondition' | 'steps' | 'expected'));
  if (outsideDraft.length) fail(400, '所选字段不在该改进稿中，请刷新后重新生成');
  const nextPrecondition = fields.precondition !== undefined ? String(fields.precondition || '').trim() : String(row.precondition || '');
  const nextSteps = Array.isArray(fields.steps)
    ? JSON.stringify(splitSteps(fields.steps))
    : String(row.steps || '[]');
  const nextExpected = fields.expected !== undefined ? String(fields.expected || '').trim() : String(row.expected || '');
  if (!nextPrecondition && fields.precondition !== undefined) {
    fail(400, '前置条件不能清空，可保留原值或填写内容');
  }
  const changes: CaseFieldChange[] = [];
  const compare = (field: string, label: string, oldValue: string, newValue: string) => {
    const oldText = describeCaseValue(oldValue);
    const newText = describeCaseValue(newValue);
    if (oldText !== newText) changes.push({ field, label, old: oldText, new: newText });
  };
  compare('precondition', '前置条件', String(row.precondition || ''), nextPrecondition);
  compare('steps', '测试步骤', stepsText(row.steps), stepsText(nextSteps));
  compare('expected', '预期结果', String(row.expected || ''), nextExpected);
  if (!changes.length) fail(409, '所选字段与当前用例内容一致，无需应用');
  await asyncDb.tx(async (tx) => {
    await casesRepo.updateCaseImprovement(caseId, {
      precondition: nextPrecondition,
      steps: nextSteps,
      expected: nextExpected,
      updatedAt: now(),
    }, tx);
    await casesRepo.markCaseSuggestionApplied(suggestionId, actor.id || null, now(), tx);
    await logCaseAction(caseId, actor, 'ai_applied', `应用 AI 改进稿（${changes.map((item) => item.label).join('、')}）`, changes, tx);
  });
  logAudit(actor.display_name || actor.username, 'ai_case_improve_apply', `case:${caseId}`, `应用改进稿：${changes.map((item) => item.label).join('、')}`);
  scheduleProjectIndex(Number(row.project_id));
  return { ok: true, changes };
}
