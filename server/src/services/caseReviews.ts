/**
 * 用例评审域应用服务：承接权限判定、参数校验、审计与领域异常映射，
 * 数据访问下沉到 repositories/caseReviews.ts，工作流规则复用 services/caseReview.ts。
 */
import { ApiError } from '../errors.js';
import { hasPermissionAsync } from '../rbac.js';
import type { AuthedUser } from '../auth.js';
import { logAudit } from '../modules/platform/public.js';
import {
  CaseReviewError, cancelCaseReview, createCaseReview, finishCaseReview, setReviewConclusion,
  type CaseReviewConclusion,
} from './caseReview.js';
import * as caseReviewRepository from '../repositories/caseReview.js';

export type CaseReviewActor = Pick<AuthedUser, 'id' | 'username' | 'display_name'>;

function actorName(actor: CaseReviewActor): string {
  return actor.display_name || actor.username || 'unknown';
}

function reviewNotFound(): never {
  throw new ApiError(404, '评审不存在或无权访问', {
    error: 'review_not_found',
    message: '评审不存在或无权访问',
  });
}

/** 领域状态机异常保持原有状态码与错误码，交给全局错误出口序列化。 */
async function withReviewError<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof CaseReviewError) {
      throw new ApiError(error.status, error.message, { error: error.code, message: error.message });
    }
    throw error;
  }
}

export async function listReviews(
  actorId: number,
  projectIdRaw: unknown,
): Promise<{ reviews: caseReviewRepository.CaseReviewDetailRow[] }> {
  const projectId = Number(projectIdRaw);
  if (!projectId || !await hasPermissionAsync(actorId, 'case.read', projectId)) reviewNotFound();
  return { reviews: await caseReviewRepository.listCaseReviewDetails(projectId) };
}

export async function createReview(
  actor: CaseReviewActor,
  body: Record<string, unknown> | undefined,
): Promise<{ review: caseReviewRepository.CaseReviewDetailRow | undefined }> {
  const projectId = Number(body?.project_id);
  if (!await hasPermissionAsync(actor.id, 'case.write', projectId)) reviewNotFound();
  const caseIds = (Array.isArray(body?.case_ids) ? body.case_ids : [])
    .map(Number)
    .filter((id: number) => Number.isInteger(id) && id > 0);
  const reviewerIds = (Array.isArray(body?.reviewer_ids) ? body.reviewer_ids : [])
    .map(Number)
    .filter((id: number) => Number.isInteger(id) && id > 0);

  const review = await withReviewError(() => createCaseReview({
    projectId,
    name: String(body?.name || ''),
    caseIds,
    reviewerIds,
    createdByUserId: actor.id,
  }));
  logAudit(
    actorName(actor),
    'case_review_create',
    `case_review:${review.id}`,
    `发起评审「${review.name}」，${caseIds.length} 条用例 / ${reviewerIds.length} 位评审人`,
  );
  return { review: await caseReviewRepository.findCaseReviewDetail(review.id) };
}

export async function getReview(
  actor: CaseReviewActor,
  reviewIdRaw: unknown,
): Promise<{
  review: caseReviewRepository.CaseReviewDetailRow | undefined;
  items: caseReviewRepository.CaseReviewItemDetailRow[];
  reviewers: caseReviewRepository.CaseReviewerRow[];
  is_creator: boolean;
  is_reviewer: boolean;
}> {
  const review = await caseReviewRepository.findCaseReviewById(Number(reviewIdRaw));
  if (!review || !await hasPermissionAsync(actor.id, 'case.read', review.pid)) reviewNotFound();
  const [items, reviewers, detail, isReviewer] = await Promise.all([
    caseReviewRepository.listCaseReviewItems(review.id),
    caseReviewRepository.listCaseReviewers(review.id),
    caseReviewRepository.findCaseReviewDetail(review.id),
    caseReviewRepository.isCaseReviewer(review.id, actor.id),
  ]);
  return {
    review: detail,
    items,
    reviewers,
    is_creator: review.created_by_user_id === actor.id,
    is_reviewer: isReviewer,
  };
}

export async function finishReview(actor: CaseReviewActor, reviewIdRaw: unknown): Promise<{ ok: true }> {
  const review = await caseReviewRepository.findCaseReviewRef(Number(reviewIdRaw));
  if (!review || !await hasPermissionAsync(actor.id, 'case.write', review.project_id)) reviewNotFound();
  const finished = await withReviewError(() => finishCaseReview(review.id, actor.id));
  logAudit(actorName(actor), 'case_review_finish', `case_review:${review.id}`, `完成评审「${finished.name}」`);
  return { ok: true };
}

export async function cancelReview(actor: CaseReviewActor, reviewIdRaw: unknown): Promise<{ ok: true }> {
  const review = await caseReviewRepository.findCaseReviewRef(Number(reviewIdRaw));
  if (!review || !await hasPermissionAsync(actor.id, 'case.write', review.project_id)) reviewNotFound();
  const canceled = await withReviewError(() => cancelCaseReview(review.id, actor.id));
  logAudit(actorName(actor), 'case_review_cancel', `case_review:${review.id}`, `取消评审「${canceled.name}」`);
  return { ok: true };
}

export async function concludeItem(
  actor: CaseReviewActor,
  reviewIdRaw: unknown,
  caseIdRaw: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ item: Awaited<ReturnType<typeof setReviewConclusion>> }> {
  const review = await caseReviewRepository.findCaseReviewRef(Number(reviewIdRaw));
  const caseId = Number(caseIdRaw);
  if (!review || !Number.isInteger(caseId) || caseId <= 0 || !await hasPermissionAsync(actor.id, 'case.read', review.project_id)) {
    reviewNotFound();
  }
  const conclusion = String(body?.conclusion || '');
  if (!['通过', '不通过'].includes(conclusion)) {
    throw new ApiError(400, '结论仅支持「通过」或「不通过」', {
      error: 'invalid_conclusion',
      message: '结论仅支持「通过」或「不通过」',
    });
  }
  const item = await withReviewError(() => setReviewConclusion({
    reviewId: review.id,
    caseId,
    conclusion: conclusion as CaseReviewConclusion,
    comment: String(body?.comment || ''),
    reviewerUserId: actor.id,
    reviewerName: actorName(actor),
  }));
  return { item };
}
