/**
 * 用例评审工作流服务（对标 MeterSphere「用例评审」）。
 * - 状态机纯函数校验器（defectWorkflow.ts 范式）：pending→finished/cancelled 仅发起人可操作。
 * - 结论落库与 cases 状态联动同一事务：通过项仅 draft→reviewed 单向联动（不拉回 active/retired）。
 * - 留痕复用 logCaseAction（协作抽屉动态），索引失效对齐 caseUpdate.ts 惯例。
 * - 首参收 database 参数（测试可注入隔离库）；SQL 在 repositories/caseReview.ts。
 */
import { asyncDb, now } from '../db.js';
import type { AsyncQueryable, AsyncDatabase } from '../db/async.js';
import { scheduleProjectIndex } from '../ai/rag.js';
import { createNotifications } from '../modules/notifications/public.js';
import { logCaseAction } from '../modules/cases/index.js';
import {
  cancelCaseReviewIfPending,
  countActiveCasesInProject,
  countActiveUsersByIds,
  countPendingReviewItems,
  findCaseBrief,
  findCaseReviewById,
  findCaseReviewItem,
  findCaseStatusAndProject,
  finishCaseReviewIfPending,
  insertCaseReview,
  insertCaseReviewers,
  insertCaseReviewItems,
  isCaseReviewer,
  updateCaseReviewItemConclusion,
  updateCaseStatusToReviewedIfDraft,
} from '../repositories/caseReview.js';
import type { CaseReviewConclusion, CaseReviewItemRow, CaseReviewRow, CaseReviewStatus } from '../repositories/caseReview.js';

export type { CaseReviewConclusion, CaseReviewItemRow, CaseReviewRow, CaseReviewStatus } from '../repositories/caseReview.js';

export class CaseReviewError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** 状态机校验（纯函数，defectWorkflow 范式）：仅 pending 评审可完成/取消。 */
export function validateReviewTransition(current: CaseReviewStatus, action: 'finish' | 'cancel'): string | null {
  if (current === 'pending') return null;
  if (current === 'finished') return `评审已完成，不能再${action === 'finish' ? '完成' : '取消'}`;
  return `评审已取消，不能再${action === 'finish' ? '完成' : '取消'}`;
}

/** 结论全部落定（无「待评审」剩余）时自动完成评审并通知发起人。孤儿项（用例已删，case_id 为 NULL）按无法评审处理，不阻塞完成。 */
async function maybeAutoFinish(review: CaseReviewRow, database: AsyncQueryable): Promise<void> {
  const pending = await countPendingReviewItems(review.id, database);
  if (pending > 0) return;
  const at = now();
  await finishCaseReviewIfPending(review.id, at, database);
  if (review.created_by_user_id) {
    try {
      // 通知写入口仍在批次 4 的迁移范围内，这里通过过渡舱复用同一连接。
      await createNotifications([review.created_by_user_id], {
        type: 'case_review_conclusion',
        title: `评审已全部完成：${review.name}`,
        content: '全部评审项已给出结论，点击查看评审结果。',
        projectId: review.project_id,
        reviewId: review.id,
      }, database);
    } catch (error) {
      console.error('[caseReview] 完成通知发送失败', error);
    }
  }
}

/**
 * 发起评审：创建评审单 + 评审项 + 评审人名单，并通知各评审人。
 * case_ids 必须全部属于同一项目；reviewer_ids 必须至少一人。
 */
export async function createCaseReview(input: {
  projectId: number;
  name: string;
  caseIds: number[];
  reviewerIds: number[];
  createdByUserId: number | null;
}, database: AsyncDatabase = asyncDb): Promise<CaseReviewRow> {
  const { projectId, name, caseIds, reviewerIds, createdByUserId } = input;
  if (!name.trim()) throw new CaseReviewError(400, 'invalid_body', '评审名称必填');
  if (!caseIds.length) throw new CaseReviewError(400, 'invalid_body', '请选择要评审的用例');
  if (!reviewerIds.length) throw new CaseReviewError(400, 'invalid_body', '请至少选择一位评审人');
  const uniqueCaseIds = [...new Set(caseIds)];
  const uniqueReviewerIds = [...new Set(reviewerIds)];
  // reviewer 存在性校验：外键约束异常在事务内抛出会 500，必须前置挡为 400
  const activeReviewers = await countActiveUsersByIds(uniqueReviewerIds, database);
  if (activeReviewers !== uniqueReviewerIds.length) throw new CaseReviewError(400, 'reviewer_not_found', '存在无效或已禁用的评审人账户');
  const owned = await countActiveCasesInProject(projectId, uniqueCaseIds, database);
  if (owned !== uniqueCaseIds.length) throw new CaseReviewError(400, 'case_out_of_project', '存在不属于该项目或已删除的用例');

  const reviewId = await database.tx(async (tx) => {
    const id = await insertCaseReview(projectId, name.trim(), createdByUserId, tx);
    await insertCaseReviewers(id, uniqueReviewerIds, tx);
    await insertCaseReviewItems(id, uniqueCaseIds, tx);
    return id;
  });

  const review = (await findCaseReviewById(reviewId, database))!;
  const firstCase = await findCaseBrief(uniqueCaseIds[0], database);
  if (reviewerIds.length) {
    try {
      await createNotifications(reviewerIds, {
        type: 'case_review',
        title: `收到评审邀请：${review.name}`,
        content: firstCase ? `共 ${uniqueCaseIds.length} 条用例待评审（含「${firstCase.title}」等），点击查看。` : `共 ${uniqueCaseIds.length} 条用例待评审，点击查看。`,
        projectId,
        reviewId,
        caseId: firstCase?.id ?? null,
      }, database);
    } catch (error) {
      console.error('[caseReview] 评审邀请通知发送失败', error);
    }
  }
  return review;
}

/**
 * 评审人写结论（事务内联动用例状态）：
 * - 通过 + 用例当前为 draft → 联动 reviewed 并留痕；
 * - 结论落定后若全部完成 → 自动 finish + 通知发起人。
 */
export async function setReviewConclusion(input: {
  reviewId: number;
  caseId: number;
  conclusion: CaseReviewConclusion;
  comment: string;
  reviewerUserId: number;
  reviewerName: string;
}, database: AsyncDatabase = asyncDb): Promise<CaseReviewItemRow> {
  const { reviewId, caseId, conclusion, comment, reviewerUserId, reviewerName } = input;
  const review = await findCaseReviewById(reviewId, database);
  if (!review) throw new CaseReviewError(404, 'review_not_found', '评审不存在');
  if (review.status !== 'pending') throw new CaseReviewError(400, 'review_not_pending', '评审已结束，不能再给结论');
  if (!(await isCaseReviewer(reviewId, reviewerUserId, database))) throw new CaseReviewError(403, 'not_reviewer', '仅评审人可给出结论');
  const item = await findCaseReviewItem(reviewId, caseId, database);
  if (!item) throw new CaseReviewError(404, 'item_not_found', '该用例不在本次评审范围内');
  if (!item.case_id) throw new CaseReviewError(400, 'case_deleted', '该用例已被删除，无法评审');

  await database.tx(async (tx) => {
    const at = now();
    await updateCaseReviewItemConclusion(item.id, conclusion, comment, reviewerUserId, at, tx);
    // 状态联动：仅 draft → reviewed 单向；active/retired 不回拉
    if (conclusion === '通过') {
      const caseRow = await findCaseStatusAndProject(caseId, tx);
      if (caseRow && caseRow.status === 'draft') {
        await updateCaseStatusToReviewedIfDraft(caseId, at, tx);
        await logCaseAction(caseId, { id: reviewerUserId, display_name: reviewerName, username: reviewerName } as any, 'review_conclude', '评审通过，状态联动为已评审', [], tx);
        scheduleProjectIndex(caseRow.project_id);
      }
    }
    await logCaseAction(caseId, { id: reviewerUserId, display_name: reviewerName, username: reviewerName } as any, 'review_conclude',
      `评审结论：${conclusion}${comment ? `（${comment}）` : ''}`, [], tx);
  });

  const freshReview = (await findCaseReviewById(reviewId, database))!;
  if (freshReview.status === 'pending') await maybeAutoFinish(freshReview, database);
  return (await findCaseReviewItem(reviewId, caseId, database))!;
}

/** 完成评审（发起人）：状态机校验 + 通知发起人汇总。 */
export async function finishCaseReview(reviewId: number, operatorUserId: number, database: AsyncQueryable = asyncDb): Promise<CaseReviewRow> {
  const review = await findCaseReviewById(reviewId, database);
  if (!review) throw new CaseReviewError(404, 'review_not_found', '评审不存在');
  if (review.created_by_user_id !== operatorUserId) throw new CaseReviewError(403, 'not_creator', '仅发起人可完成评审');
  const transitionError = validateReviewTransition(review.status, 'finish');
  if (transitionError) throw new CaseReviewError(400, 'invalid_transition', transitionError);
  const pending = await countPendingReviewItems(reviewId, database);
  if (pending > 0) throw new CaseReviewError(400, 'pending_items', `仍有 ${pending} 条用例未给出结论，无法完成`);
  await finishCaseReviewIfPending(reviewId, now(), database);
  return (await findCaseReviewById(reviewId, database))!;
}

/** 取消评审（发起人）：已给出结论的用例状态不回滚（留痕在动态里，符合审计语义）。 */
export async function cancelCaseReview(reviewId: number, operatorUserId: number, database: AsyncQueryable = asyncDb): Promise<CaseReviewRow> {
  const review = await findCaseReviewById(reviewId, database);
  if (!review) throw new CaseReviewError(404, 'review_not_found', '评审不存在');
  if (review.created_by_user_id !== operatorUserId) throw new CaseReviewError(403, 'not_creator', '仅发起人可取消评审');
  const transitionError = validateReviewTransition(review.status, 'cancel');
  if (transitionError) throw new CaseReviewError(400, 'invalid_transition', transitionError);
  await cancelCaseReviewIfPending(reviewId, now(), database);
  return (await findCaseReviewById(reviewId, database))!;
}
