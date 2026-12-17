/**
 * 用例评审工作流测试：状态机纯函数、结论事务联动（draft→reviewed 单向、active 不回拉）、
 * 权限双轨（非评审人 403）、通知深链落库、自动完成。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）+ 服务函数直调。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-review-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { caseReview } = await import('../src/db/migrations/123-case-review.js');
const { default: Database } = await import('better-sqlite3');
const {
  cancelCaseReview, createCaseReview, finishCaseReview, setReviewConclusion,
  validateReviewTransition, CaseReviewError,
} = await import('../src/services/caseReview.js');
import { initializeSchema } from '../src/db/schema.js';

// 迁移幂等：:memory: 双 up
{
  const memoryDb = new Database(':memory:');
  initializeSchema(memoryDb);
  caseReview.up(memoryDb);
  caseReview.up(memoryDb);
  const tables = new Set((memoryDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((r) => r.name));
  assert.ok(tables.has('case_reviews') && tables.has('case_review_items') && tables.has('case_reviewers'), '评审表未创建');
  const columns = (memoryDb.prepare(`PRAGMA table_info(notifications)`).all() as Array<{ name: string }>).map((r) => r.name);
  const reviewIdCount = columns.filter((name) => name === 'review_id').length;
  assert.equal(reviewIdCount, 1, '重复 up 导致 notifications.review_id 重复加列');
}

// 种子：创建者/评审人/旁观者 + 项目 + 用例（draft 与 active 各一）
const insertUser = db.prepare(`INSERT INTO users(username, password_hash, display_name, role, status) VALUES (?, 'x', ?, 'member', 'active')`);
const creatorId = Number(insertUser.run('creator', '发起人').lastInsertRowid);
const reviewerId = Number(insertUser.run('reviewer1', '评审人甲').lastInsertRowid);
const outsiderId = Number(insertUser.run('outsider', '旁观者').lastInsertRowid);
const projectRow = db.prepare(`INSERT INTO projects(name, code) VALUES ('评审项目', 'REVIEW-TEST')`).run() as any;
const projectId = Number(projectRow.lastInsertRowid);
const insertCase = db.prepare(`INSERT INTO cases(project_id, title, status, author) VALUES (?, ?, ?, '发起人')`);
const draftCaseA = Number(insertCase.run(projectId, '草稿用例A', 'draft').lastInsertRowid);
const draftCaseB = Number(insertCase.run(projectId, '草稿用例B', 'draft').lastInsertRowid);
const activeCase = Number(insertCase.run(projectId, '生效用例', 'active').lastInsertRowid);

test('状态机：仅 pending 可完成/取消', async () => {
  assert.equal(validateReviewTransition('pending', 'finish'), null);
  assert.equal(validateReviewTransition('pending', 'cancel'), null);
  assert.ok(validateReviewTransition('finished', 'finish'));
  assert.ok(validateReviewTransition('cancelled', 'cancel'));
});

test('发起评审：评审项/评审人/通知落库', async () => {
  const review = await createCaseReview({ projectId, name: '第一轮评审', caseIds: [draftCaseA, draftCaseB], reviewerIds: [reviewerId], createdByUserId: creatorId });
  assert.equal(review.status, 'pending');
  const itemCount = db.prepare(`SELECT COUNT(*) AS n FROM case_review_items WHERE review_id = ?`).get(review.id) as { n: number };
  assert.equal(itemCount.n, 2);
  const notified = db.prepare(`SELECT * FROM notifications WHERE review_id = ? AND type = 'case_review'`).get(review.id) as any;
  assert.ok(notified, '评审邀请通知未落库');
  assert.equal(notified.review_id, review.id);
  assert.equal(notified.user_id, reviewerId);
  // 跨项目用例拒绝
  const otherProject = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('别的项目', 'OTHER')`).run().lastInsertRowid);
  const otherCase = Number(insertCase.run(otherProject, '他项目用例', 'draft').lastInsertRowid);
  await assert.rejects(
    () => createCaseReview({ projectId, name: '越权评审', caseIds: [otherCase], reviewerIds: [reviewerId], createdByUserId: creatorId }),
    (error: unknown) => error instanceof CaseReviewError && error.code === 'case_out_of_project',
  );
});

test('写结论：非评审人 403；评审人通过联动 draft→reviewed 单向', async () => {
  const review = db.prepare(`SELECT * FROM case_reviews WHERE name = '第一轮评审'`).get() as any;
  // 非评审人（发起人本人也不直接写结论路径校验——这里是旁观者）
  await assert.rejects(
    () => setReviewConclusion({ reviewId: review.id, caseId: draftCaseA, conclusion: '通过', comment: '', reviewerUserId: outsiderId, reviewerName: '旁观者' }),
    (error: unknown) => error instanceof CaseReviewError && error.status === 403 && error.code === 'not_reviewer',
  );
  // 评审人给 draft 用例通过 → 联动 reviewed
  const item = await setReviewConclusion({ reviewId: review.id, caseId: draftCaseA, conclusion: '通过', comment: '写得清楚', reviewerUserId: reviewerId, reviewerName: '评审人甲' });
  assert.equal(item.conclusion, '通过');
  const caseStatus = db.prepare(`SELECT status FROM cases WHERE id = ?`).get(draftCaseA) as { status: string };
  assert.equal(caseStatus.status, 'reviewed', 'draft 未联动 reviewed');
  // 留痕进协作动态
  const action = db.prepare(`SELECT COUNT(*) AS n FROM case_action_logs WHERE case_id = ? AND action = 'review_conclude'`).get(draftCaseA) as { n: number };
  assert.ok(action.n >= 1, '评审结论未留痕');
  // active 用例「通过」不回拉
  const review2 = await createCaseReview({ projectId, name: '第二轮', caseIds: [activeCase], reviewerIds: [reviewerId], createdByUserId: creatorId });
  await setReviewConclusion({ reviewId: review2.id, caseId: activeCase, conclusion: '通过', comment: '', reviewerUserId: reviewerId, reviewerName: '评审人甲' });
  const activeStatus = db.prepare(`SELECT status FROM cases WHERE id = ?`).get(activeCase) as { status: string };
  assert.equal(activeStatus.status, 'active', 'active 用例被回拉为 reviewed');
});

test('自动完成：全部结论落定 → finished + 通知发起人', async () => {
  const review = db.prepare(`SELECT * FROM case_reviews WHERE name = '第一轮评审'`).get() as any;
  await setReviewConclusion({ reviewId: review.id, caseId: draftCaseB, conclusion: '不通过', comment: '预期不明确', reviewerUserId: reviewerId, reviewerName: '评审人甲' });
  const finished = db.prepare(`SELECT * FROM case_reviews WHERE id = ?`).get(review.id) as any;
  assert.equal(finished.status, 'finished', '结论落定后未自动完成');
  assert.ok(finished.finished_at, 'finished_at 未写入');
  const notified = db.prepare(`SELECT * FROM notifications WHERE review_id = ? AND type = 'case_review_conclusion'`).get(review.id) as any;
  assert.ok(notified, '完成通知未落库');
  assert.equal(notified.user_id, creatorId);
  // 不通过用例状态不动
  const status = db.prepare(`SELECT status FROM cases WHERE id = ?`).get(draftCaseB) as { status: string };
  assert.equal(status.status, 'draft', '不通过结论不该改动用例状态');
});

test('手动完成/取消：发起人校验 + 待评审项拦截', async () => {
  // 两条用例：给完一条后仍有待评审项，手动完成被拦截；全部落定后手动完成成功
  const review = await createCaseReview({ projectId, name: '第三轮', caseIds: [draftCaseA, draftCaseB], reviewerIds: [reviewerId], createdByUserId: creatorId });
  // 非发起人不能完成
  await assert.rejects(
    () => finishCaseReview(review.id, reviewerId),
    (error: unknown) => error instanceof CaseReviewError && error.status === 403,
  );
  // 有待评审项时不能完成
  await assert.rejects(
    () => finishCaseReview(review.id, creatorId),
    (error: unknown) => error instanceof CaseReviewError && error.code === 'pending_items',
  );
  // 给完第一条结论（尚不自动完成）
  await setReviewConclusion({ reviewId: review.id, caseId: draftCaseA, conclusion: '通过', comment: '', reviewerUserId: reviewerId, reviewerName: '评审人甲' });
  const stillPending = db.prepare(`SELECT status FROM case_reviews WHERE id = ?`).get(review.id) as { status: string };
  assert.equal(stillPending.status, 'pending', '仅一条结论不应自动完成');
  // 全部落定后自动完成，手动完成转而报「已完成」（状态机拦截语义正确）
  await setReviewConclusion({ reviewId: review.id, caseId: draftCaseB, conclusion: '通过', comment: '', reviewerUserId: reviewerId, reviewerName: '评审人甲' });
  await assert.rejects(
    () => finishCaseReview(review.id, creatorId),
    (error: unknown) => error instanceof CaseReviewError && error.code === 'invalid_transition',
  );
  // 已完成不能再取消
  await assert.rejects(
    () => cancelCaseReview(review.id, creatorId),
    (error: unknown) => error instanceof CaseReviewError && error.code === 'invalid_transition',
  );
});
