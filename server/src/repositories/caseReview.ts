/** 用例评审数据访问：评审单、评审人、评审项与用例状态联动。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

export type CaseReviewStatus = 'pending' | 'finished' | 'cancelled';
export type CaseReviewConclusion = '待评审' | '通过' | '不通过';

export interface CaseReviewRow {
  id: number;
  project_id: number;
  name: string;
  status: CaseReviewStatus;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface CaseReviewItemRow {
  id: number;
  review_id: number;
  case_id: number | null;
  conclusion: CaseReviewConclusion;
  reviewer_user_id: number | null;
  comment: string;
  reviewed_at: string | null;
}

export interface CaseReviewRefRow {
  id: number;
  project_id: number;
}

export interface CaseReviewDetailRow extends CaseReviewRow {
  item_count: number;
  concluded_count: number;
  reviewer_names: string | null;
}

/** 详情入口额外携带 pid，用于权限判定（与历史 SELECT r.*, r.project_id AS pid 对齐）。 */
export interface CaseReviewProjectRow extends CaseReviewRow {
  pid: number;
}

export interface CaseReviewItemDetailRow {
  id: number;
  review_id: number;
  case_id: number | null;
  conclusion: string;
  reviewer_user_id: number | null;
  comment: string;
  reviewed_at: string | null;
  title: string | null;
  priority: string | null;
  case_status: string | null;
  reviewer_name: string | null;
}

export interface CaseReviewerRow {
  id: number;
  display_name: string;
  username: string;
}

const REVIEW_COLUMNS = `r.id, r.project_id, r.name, r.status, r.created_by_user_id, r.created_at, r.updated_at, r.finished_at,
  (SELECT COUNT(*) FROM case_review_items i WHERE i.review_id = r.id) AS item_count,
  (SELECT COUNT(*) FROM case_review_items i WHERE i.review_id = r.id AND i.conclusion != '待评审') AS concluded_count,
  (SELECT GROUP_CONCAT(IFNULL(NULLIF(u.display_name, ''), u.username)) FROM case_reviewers cr JOIN users u ON u.id = cr.user_id WHERE cr.review_id = r.id) AS reviewer_names`;

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}

export async function listCaseReviewDetails(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseReviewDetailRow[]> {
  return database.all<CaseReviewDetailRow>(
    `SELECT ${REVIEW_COLUMNS} FROM case_reviews r WHERE r.project_id = ? ORDER BY r.updated_at DESC LIMIT 100`,
    [projectId],
  );
}

export async function findCaseReviewDetail(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseReviewDetailRow | undefined> {
  return database.get<CaseReviewDetailRow>(
    `SELECT ${REVIEW_COLUMNS} FROM case_reviews r WHERE r.id = ?`,
    [id],
  );
}

export async function findCaseReviewById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseReviewProjectRow | undefined> {
  return database.get<CaseReviewProjectRow>(`SELECT r.*, r.project_id AS pid FROM case_reviews r WHERE r.id = ?`, [id]);
}

export async function findCaseReviewRef(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseReviewRefRow | undefined> {
  return database.get<CaseReviewRefRow>(`SELECT id, project_id FROM case_reviews WHERE id = ?`, [id]);
}

export async function listCaseReviewItems(
  reviewId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseReviewItemDetailRow[]> {
  return database.all<CaseReviewItemDetailRow>(
    `SELECT i.*, c.title, c.priority, c.status AS case_status, IFNULL(NULLIF(u.display_name, ''), u.username) AS reviewer_name
     FROM case_review_items i
     LEFT JOIN cases c ON c.id = i.case_id
     LEFT JOIN users u ON u.id = i.reviewer_user_id
     WHERE i.review_id = ? ORDER BY i.id`,
    [reviewId],
  );
}

export async function listCaseReviewers(
  reviewId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseReviewerRow[]> {
  return database.all<CaseReviewerRow>(
    `SELECT u.id, u.display_name, u.username FROM case_reviewers cr JOIN users u ON u.id = cr.user_id WHERE cr.review_id = ?`,
    [reviewId],
  );
}

export async function isCaseReviewer(
  reviewId: number,
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM case_reviewers WHERE review_id = ? AND user_id = ?`, [reviewId, userId]));
}

export async function countPendingReviewItems(
  reviewId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM case_review_items WHERE review_id = ? AND conclusion = '待评审' AND case_id IS NOT NULL`,
    [reviewId],
  );
  return Number(row?.n || 0);
}

export async function finishCaseReviewIfPending(
  reviewId: number,
  finishedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE case_reviews SET status = 'finished', finished_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
    [finishedAt, finishedAt, reviewId],
  );
  return Number(result.changes);
}

export async function cancelCaseReviewIfPending(
  reviewId: number,
  finishedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE case_reviews SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
    [finishedAt, finishedAt, reviewId],
  );
  return Number(result.changes);
}

export async function countActiveUsersByIds(
  userIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!userIds.length) return 0;
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM users WHERE id IN (${placeholders(userIds)}) AND status = 'active'`,
    [...userIds],
  );
  return Number(row?.n || 0);
}

export async function countActiveCasesInProject(
  projectId: number,
  caseIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!caseIds.length) return 0;
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM cases WHERE project_id = ? AND id IN (${placeholders(caseIds)}) AND deleted_at IS NULL`,
    [projectId, ...caseIds],
  );
  return Number(row?.n || 0);
}

export async function insertCaseReview(
  projectId: number,
  name: string,
  createdByUserId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO case_reviews(project_id, name, created_by_user_id) VALUES (?, ?, ?)`,
    [projectId, name, createdByUserId],
  );
  return Number(result.lastInsertRowid);
}

export async function insertCaseReviewers(
  reviewId: number,
  reviewerIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  for (const reviewerId of reviewerIds) {
    await database.run(`INSERT OR IGNORE INTO case_reviewers(review_id, user_id) VALUES (?, ?)`, [reviewId, reviewerId]);
  }
}

export async function insertCaseReviewItems(
  reviewId: number,
  caseIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  for (const caseId of caseIds) {
    await database.run(`INSERT INTO case_review_items(review_id, case_id) VALUES (?, ?)`, [reviewId, caseId]);
  }
}

export async function findCaseBrief(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; title: string } | undefined> {
  return database.get<{ id: number; title: string }>(`SELECT id, title FROM cases WHERE id = ?`, [caseId]);
}

export async function findCaseReviewItem(
  reviewId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseReviewItemRow | undefined> {
  return database.get<CaseReviewItemRow>(
    `SELECT * FROM case_review_items WHERE review_id = ? AND case_id = ?`,
    [reviewId, caseId],
  );
}

export async function updateCaseReviewItemConclusion(
  itemId: number,
  conclusion: CaseReviewConclusion,
  comment: string,
  reviewerUserId: number,
  reviewedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE case_review_items SET conclusion = ?, comment = ?, reviewer_user_id = ?, reviewed_at = ? WHERE id = ?`,
    [conclusion, comment, reviewerUserId, reviewedAt, itemId],
  );
}

export async function findCaseStatusAndProject(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ status: string; project_id: number } | undefined> {
  return database.get<{ status: string; project_id: number }>(
    `SELECT status, project_id FROM cases WHERE id = ?`,
    [caseId],
  );
}

export async function updateCaseStatusToReviewedIfDraft(
  caseId: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE cases SET status = 'reviewed', updated_at = ? WHERE id = ? AND status = 'draft'`,
    [updatedAt, caseId],
  );
  return Number(result.changes);
}
