/**
 * 执行主域分层回归：路由只做 HTTP 适配，业务在 modules/execution/services，SQL 在 modules/execution/repositories。
 * 覆盖创建轮次 → 读取轮次详情 → 草稿保存/读取 → 提交执行记录 → 删除记录的主链路。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-execution-'));
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { executionRouter } = await import('../src/modules/execution/routes.js');
const { signToken } = await import('../src/auth.js');
const { startTestServer } = await import('./helpers/testServer.js');

const admin = db.prepare(`SELECT id, username, display_name, role, session_version FROM users WHERE username = 'admin'`).get() as any;
assert.ok(admin, '种子数据必须包含 admin');
const token = signToken({
  id: admin.id,
  username: admin.username,
  display_name: admin.display_name,
  role: admin.role,
  session_version: admin.session_version || 1,
});

const project = db.prepare(`SELECT id FROM projects ORDER BY id LIMIT 1`).get() as { id: number } | undefined;
assert.ok(project, '种子数据必须包含演示项目');
const cases = db.prepare(`SELECT id FROM cases WHERE project_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 2`).all(project.id) as Array<{ id: number }>;
assert.equal(cases.length, 2, '演示项目至少需要 2 条用例');

const version = db.prepare(`INSERT INTO versions (project_id, name, code) VALUES (?, '分层执行回归版本', 'layered-execution')`).run(project.id);
const versionId = Number(version.lastInsertRowid);
const addVersionCase = db.prepare(`INSERT INTO version_cases (version_id, case_id) VALUES (?, ?)`);
for (const caseRow of cases) addVersionCase.run(versionId, caseRow.id);

const { baseUrl, close } = await startTestServer([executionRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/execution${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

test('执行路由错误契约：业务异常经统一错误出口保持原状态与文案', async () => {
  const missingVersion = await request('/rounds', { method: 'POST', body: '{}' });
  assert.equal(missingVersion.status, 400);
  assert.deepEqual(await missingVersion.json(), { error: '缺少版本 ID' });

  const missingRound = await request('/rounds/999999');
  assert.equal(missingRound.status, 404);
  assert.deepEqual(await missingRound.json(), { error: '轮次不存在' });
});

test('执行主链路：创建轮次、读取详情、草稿读写、提交与删除记录', async () => {
  // 创建轮次
  const created = await request('/rounds', {
    method: 'POST',
    body: JSON.stringify({ version_id: versionId, name: '分层回归轮次' }),
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(typeof createdBody.id, 'number');
  assert.equal(createdBody.case_count, 2);
  const roundId = createdBody.id;

  // 读取轮次详情：两个用例各展开一个不分端实例
  const detail = await request(`/rounds/${roundId}`);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json() as any;
  assert.equal(detailBody.round.id, roundId);
  assert.equal(detailBody.version.id, versionId);
  assert.equal(detailBody.cases.length, 2);
  assert.equal(detailBody.states.length, 2);
  assert.ok(detailBody.cases.every((item: any) => item.endpoint_id === null));
  const caseId = detailBody.cases[0].id as number;

  // 草稿保存与读取
  const savedDraft = await request(`/rounds/${roundId}/drafts/${caseId}`, {
    method: 'PUT',
    body: JSON.stringify({ note: '草稿备注', actual_result: '实际表现' }),
  });
  assert.equal(savedDraft.status, 200);
  const savedDraftBody = await savedDraft.json() as any;
  assert.equal(savedDraftBody.note, '草稿备注');
  assert.equal(savedDraftBody.actual_result, '实际表现');
  assert.deepEqual(savedDraftBody.attachments, []);

  const draft = await request(`/rounds/${roundId}/drafts/${caseId}`);
  assert.equal(draft.status, 200);
  const draftBody = await draft.json() as any;
  assert.equal(draftBody.id, savedDraftBody.id);
  assert.equal(draftBody.note, '草稿备注');

  // 提交执行记录：状态机同步推进
  const recorded = await request('/records', {
    method: 'POST',
    body: JSON.stringify({ round_id: roundId, case_id: caseId, result: 'passed', note: '分层回归通过' }),
  });
  assert.equal(recorded.status, 200);
  const recordedBody = await recorded.json() as any;
  assert.equal(typeof recordedBody.id, 'number');
  assert.equal(recordedBody.current_state.result, 'passed');
  assert.equal(recordedBody.record.id, recordedBody.id);

  const latest = await request(`/rounds/${roundId}/records/${caseId}`);
  assert.equal(latest.status, 200);
  const latestBody = await latest.json() as any;
  assert.equal(latestBody.id, recordedBody.id);
  assert.equal(latestBody.result, 'passed');
  assert.equal(latestBody.current_state.result, 'passed');

  const summary = await request(`/rounds/${roundId}/summary`);
  assert.equal(summary.status, 200);
  const summaryBody = await summary.json() as any;
  assert.equal(Number(summaryBody.summary.total), 2);
  assert.equal(Number(summaryBody.summary.passed), 1);

  // 删除记录：回退实例状态并留删除事件
  const removed = await request(`/records/${recordedBody.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const removedBody = await removed.json() as any;
  assert.deepEqual(removedBody, { ok: true, case_id: caseId, round_id: roundId, removed_files: 0 });
  const state = db.prepare(`SELECT result FROM round_case_execution WHERE round_id = ? AND case_id = ? AND endpoint_id IS NULL`).get(roundId, caseId) as any;
  assert.equal(state.result, 'unexecuted');
  const event = db.prepare(`SELECT event_type, before_json, after_json FROM execution_events WHERE round_id = ? AND case_id = ? AND event_type = 'delete' ORDER BY id DESC LIMIT 1`).get(roundId, caseId) as any;
  assert.ok(event, '删除记录必须写入 execution_events');
  assert.equal(JSON.parse(event.after_json).result, 'unexecuted');
});
