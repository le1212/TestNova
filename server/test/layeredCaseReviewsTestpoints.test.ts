/**
 * 分层架构回归：caseReviews 与 testpoints 两个域经 routes → services → repositories
 * 走完整 HTTP 链路，覆盖各一个 GET 与写操作。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）+ startTestServer + admin token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-domains-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { caseReviewsRouter } = await import('../src/routes/caseReviews.js');
const { testpointsRouter } = await import('../src/routes/testpoints.js');
const { signToken } = await import('../src/auth.js');
const { testPointReviewSourceHash } = await import('../src/modules/requirements/index.js');
const { startTestServer } = await import('./helpers/testServer.js');

const admin = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = 'admin'`).get() as any;
assert.ok(admin, '种子数据必须包含 admin');
const adminToken = signToken({
  id: admin.id,
  username: admin.username,
  display_name: admin.display_name,
  role: admin.role,
  session_version: admin.session_version || 1,
});

const { baseUrl, close } = await startTestServer([caseReviewsRouter, testpointsRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}`, ...(init.headers || {}) },
  });
}

const suffix = Date.now().toString(36);
const projectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES (?, ?)`)
  .run('分层架构测试项目', `LAYERED-${suffix}`).lastInsertRowid);
const requirementId = Number(db.prepare(`INSERT INTO requirements(project_id, name) VALUES (?, ?)`)
  .run(projectId, '分层架构测试需求').lastInsertRowid);
const requirementPointId = Number(db.prepare(`INSERT INTO requirement_points(requirement_id, title) VALUES (?, ?)`)
  .run(requirementId, '需求点一').lastInsertRowid);
const caseId = Number(db.prepare(`INSERT INTO cases(project_id, title, status) VALUES (?, ?, ?)`)
  .run(projectId, '评审用例一', 'draft').lastInsertRowid);

test('用例评审：GET 列表与 POST 发起评审走分层链路', async () => {
  const missingProject = await request('/api/case-reviews');
  assert.equal(missingProject.status, 404);
  assert.equal((await missingProject.json() as any).error, 'review_not_found');

  const empty = await request(`/api/case-reviews?project_id=${projectId}`);
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json() as any).reviews, []);

  const created = await request('/api/case-reviews', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      name: '分层架构评审',
      case_ids: [caseId],
      reviewer_ids: [admin.id],
    }),
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(createdBody.review.name, '分层架构评审');
  assert.equal(createdBody.review.item_count, 1);
  assert.equal(createdBody.review.concluded_count, 0);
  const reviewId = Number(createdBody.review.id);

  const listed = await request(`/api/case-reviews?project_id=${projectId}`);
  assert.equal(listed.status, 200);
  const reviews = (await listed.json() as any).reviews;
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].id, reviewId);

  const detail = await request(`/api/case-reviews/${reviewId}`);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json() as any;
  assert.equal(detailBody.items.length, 1);
  assert.equal(detailBody.items[0].case_id, caseId);
  assert.equal(detailBody.reviewers.length, 1);
  assert.equal(detailBody.is_creator, true);
  assert.equal(detailBody.is_reviewer, true);

  const conclusion = await request(`/api/case-reviews/${reviewId}/items/${caseId}/conclusion`, {
    method: 'POST',
    body: JSON.stringify({ conclusion: '通过', comment: '分层验证' }),
  });
  assert.equal(conclusion.status, 200);
  assert.equal((await conclusion.json() as any).item.conclusion, '通过');

  const finished = await request(`/api/case-reviews/${reviewId}`);
  assert.equal((await finished.json() as any).review.status, 'finished');
});

test('测试点：GET 列表、批量保存与单条更新走分层链路', async () => {
  const missingProject = await request('/api/testpoints');
  assert.equal(missingProject.status, 400);
  assert.equal((await missingProject.json() as any).error, '缺少项目 ID');

  const empty = await request(`/api/testpoints?project_id=${projectId}&requirement_id=${requirementId}`);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), []);

  const saved = await request('/api/testpoints/replace', {
    method: 'PUT',
    body: JSON.stringify({
      project_id: projectId,
      requirement_id: requirementId,
      points: [{
        title: '登录校验',
        category: '功能',
        priority: 'P1',
        requirement_point_id: requirementPointId,
        source: 'user',
      }],
    }),
  });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json() as any;
  assert.equal(savedBody.ok, true);
  assert.equal(savedBody.count, 1);
  const testPointId = Number(savedBody.points[0].id);

  const listed = await request(`/api/testpoints?project_id=${projectId}&requirement_id=${requirementId}`);
  assert.equal(listed.status, 200);
  const points = await listed.json() as any[];
  assert.equal(points.length, 1);
  assert.equal(points[0].title, '登录校验');
  assert.equal(points[0].requirement_point_id, requirementPointId);
  assert.equal(points[0].requirement_point_title, '需求点一');

  const updated = await request(`/api/testpoints/${testPointId}`, {
    method: 'PUT',
    body: JSON.stringify({ title: '登录校验（已更新）' }),
  });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json() as any).ok, true);

  const emptyTitle = await request(`/api/testpoints/${testPointId}`, {
    method: 'PUT',
    body: JSON.stringify({ title: '   ' }),
  });
  assert.equal(emptyTitle.status, 400);
  assert.equal((await emptyTitle.json() as any).error, '测试点标题不能为空');

  const afterUpdate = await request(`/api/testpoints?project_id=${projectId}&requirement_id=${requirementId}`);
  const updatedPoints = await afterUpdate.json() as any[];
  assert.equal(updatedPoints[0].title, '登录校验（已更新）');
  assert.equal(updatedPoints[0].category, '功能');

  const currentPoints = db.prepare(
    `SELECT title, category, detail, requirement_point_id, priority, technique, precondition, method, test_data, expected, source_excerpt, source_ref
      FROM test_points WHERE requirement_id = ? ORDER BY id`,
  ).all(requirementId) as any[];
  const freshHash = await testPointReviewSourceHash(requirementId, currentPoints);
  db.prepare(`INSERT INTO test_point_reviews(requirement_id, content_json, source_hash) VALUES (?, ?, ?)`)
    .run(requirementId, JSON.stringify({ summary: '历史评审' }), freshHash);
  const review = await request(`/api/testpoints/review?requirement_id=${requirementId}`);
  assert.equal(review.status, 200);
  const reviewBody = await review.json() as any;
  assert.equal(reviewBody.review.summary, '历史评审');
  assert.equal(reviewBody.stale, false, '会话内计算的 freshness 必须与原口径一致');

  await request(`/api/testpoints/${testPointId}`, {
    method: 'PUT',
    body: JSON.stringify({ title: '登录校验（再次更新）' }),
  });
  const staleReview = await request(`/api/testpoints/review?requirement_id=${requirementId}`);
  assert.equal((await staleReview.json() as any).stale, true, '测试点变化后评审必须标记过期');
});
