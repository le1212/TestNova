/**
 * 分层架构回归：prototypes 域经 routes → services → repositories 走完整 HTTP 链路。
 * 覆盖原型列表、在线链接登记、详情（含画板）与最小散图上传 + 画板图 token/ETag 304。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）+ startTestServer + admin token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-prototypes-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { prototypesRouter } = await import('../src/modules/prototypes/routes.js');
const { signToken } = await import('../src/auth.js');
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

const project = db.prepare(`SELECT id FROM projects ORDER BY id LIMIT 1`).get() as { id: number } | undefined;
assert.ok(project, '种子数据必须包含项目');
const projectId = Number(project.id);

const { baseUrl, close } = await startTestServer([prototypesRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}`, ...(init.headers || {}) },
  });
}

test('原型列表与在线链接登记走分层链路', async () => {
  const initial = await request(`/api/prototypes?project_id=${projectId}`);
  assert.equal(initial.status, 200);
  assert.deepEqual(await initial.json(), []);

  const created = await request('/api/prototypes/link', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      name: '分层原型-登录',
      link_url: 'https://example.com/prototype/login',
      note: '分层回归',
    }),
  });
  assert.equal(created.status, 200);
  const linkBody = await created.json() as any;
  assert.ok(Number(linkBody.id) > 0);
  assert.equal(linkBody.name, '分层原型-登录');
  assert.equal(linkBody.source_type, 'link');
  assert.equal(linkBody.link_url, 'https://example.com/prototype/login');
  assert.equal(linkBody.board_count, 0);
  assert.equal(linkBody.link_count, 0);
  assert.equal(linkBody.uploader_name, admin.display_name);

  const listed = await request(`/api/prototypes?project_id=${projectId}`);
  assert.equal(listed.status, 200);
  const rows = await listed.json() as any[];
  const row = rows.find((item) => item.id === Number(linkBody.id));
  assert.ok(row, '登记的原型必须出现在列表');
  assert.equal(row.name, '分层原型-登录');

  const invalid = await request('/api/prototypes/link', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, name: '坏链接', link_url: 'ftp://example.com' }),
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json() as any).error, '链接必须以 http(s):// 开头');
});

test('原型详情返回画板集', async () => {
  const created = await request('/api/prototypes/link', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, name: '分层原型-详情', link_url: 'https://example.com/detail' }),
  });
  const prototypeId = Number((await created.json() as any).id);

  const detail = await request(`/api/prototypes/${prototypeId}`);
  assert.equal(detail.status, 200);
  const body = await detail.json() as any;
  assert.equal(body.id, prototypeId);
  assert.equal(body.name, '分层原型-详情');
  assert.deepEqual(body.boards, []);

  const patched = await request(`/api/prototypes/${prototypeId}`, {
    method: 'PATCH',
    body: JSON.stringify({ name: '分层原型-详情（改）', note: '备注', version_label: 'v2' }),
  });
  assert.equal(patched.status, 200);
  const patchedBody = await patched.json() as any;
  assert.equal(patchedBody.name, '分层原型-详情（改）');
  assert.equal(patchedBody.note, '备注');
  assert.equal(patchedBody.version_label, 'v2');
  assert.equal(patchedBody.endpoint_propagation, null);

  const missing = await request('/api/prototypes/999999');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json() as any).error, '原型不存在');
});

test('最小散图上传、画板详情与图片 token/ETag 304 走分层链路', async () => {
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PzWvWQAAAABJRU5ErkJggg==',
    'base64',
  );
  const form = new FormData();
  form.set('project_id', String(projectId));
  form.set('name', '分层原型-散图');
  form.set('version_label', 'v1');
  form.append('images', new Blob([tinyPng], { type: 'image/png' }), 'home.png');
  const uploaded = await fetch(`${baseUrl}/api/prototypes/upload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${adminToken}` },
    body: form,
  });
  assert.equal(uploaded.status, 200);
  const uploadBody = await uploaded.json() as any;
  assert.ok(Number(uploadBody.prototype_id) > 0);
  assert.equal(uploadBody.source_type, 'images');
  assert.equal(uploadBody.board_count, 1);

  const detail = await request(`/api/prototypes/${uploadBody.prototype_id}`);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json() as any;
  assert.equal(detailBody.boards.length, 1);
  const board = detailBody.boards[0];
  assert.equal(board.name, 'home');
  assert.ok(board.image_path);

  const imageUrl = `${baseUrl}/api/prototypes/${uploadBody.prototype_id}/boards/${board.id}/image?token=${encodeURIComponent(adminToken)}`;
  const image = await fetch(imageUrl);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  const etag = image.headers.get('etag');
  assert.ok(etag);

  const cached = await fetch(imageUrl, { headers: { 'if-none-match': String(etag) } });
  assert.equal(cached.status, 304);
});

test('章节↔画板绑定的创建、查询、修复与删除走分层链路', async () => {
  const prototype = db.prepare(
    `INSERT INTO prototypes (project_id, name, source_type, storage_path) VALUES (?, '绑定原型', 'images', 'p-binding')`,
  ).run(projectId);
  const prototypeId = Number(prototype.lastInsertRowid);
  const board = db.prepare(
    `INSERT INTO prototype_boards (prototype_id, name, image_path) VALUES (?, '首页', 'boards/home.png')`,
  ).run(prototypeId);
  const boardId = Number(board.lastInsertRowid);
  const requirement = db.prepare(
    `INSERT INTO requirements (project_id, name) VALUES (?, '绑定需求')`,
  ).run(projectId);
  const requirementId = Number(requirement.lastInsertRowid);

  const created = await request('/api/prototypes/links', {
    method: 'POST',
    body: JSON.stringify({
      board_id: boardId,
      requirement_id: requirementId,
      section_id: 's-1',
      section_title: '一、首页',
    }),
  });
  assert.equal(created.status, 200);
  const link = await created.json() as any;
  assert.ok(Number(link.id) > 0);
  assert.equal(link.prototype_id, prototypeId);
  assert.equal(link.board_name, '首页');
  assert.equal(link.section_id, 's-1');
  assert.match(String(link.image_url), new RegExp(`/api/prototypes/${prototypeId}/boards/${boardId}/image\\?token=`));

  const listed = await request(`/api/prototypes/links?requirement_id=${requirementId}`);
  assert.equal(listed.status, 200);
  const links = await listed.json() as any[];
  assert.equal(links.length, 1);
  assert.equal(links[0].id, link.id);

  const patched = await request(`/api/prototypes/links/${link.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ section_title: '一、首页（修复）', clear_drift: true }),
  });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json() as any).section_title, '一、首页（修复）');

  const removed = await request(`/api/prototypes/links/${link.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { ok: true });

  const empty = await request(`/api/prototypes/links?requirement_id=${requirementId}`);
  assert.deepEqual(await empty.json(), []);
});

test('需求草稿预检与确认落库走分层事务链路', async () => {
  const endpoint = db.prepare(`SELECT id FROM project_endpoints WHERE project_id = ? ORDER BY id LIMIT 1`).get(projectId) as { id: number } | undefined;
  assert.ok(endpoint, '种子项目必须包含适用端');
  const prototype = db.prepare(
    `INSERT INTO prototypes (project_id, name, source_type, endpoint_id, storage_path) VALUES (?, '草稿原型', 'images', ?, 'p-draft')`,
  ).run(projectId, endpoint.id);
  const prototypeId = Number(prototype.lastInsertRowid);
  const board = db.prepare(
    `INSERT INTO prototype_boards (prototype_id, name, image_path) VALUES (?, '登录页画板', 'boards/login.png')`,
  ).run(prototypeId);
  const boardId = Number(board.lastInsertRowid);

  const sections = [{ title: '登录页', content: '手机号登录', board_ids: [boardId] }];
  const planned = await request('/api/prototypes/draft-requirement/plan', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, sections }),
  });
  assert.equal(planned.status, 200);
  const planBody = await planned.json() as any;
  assert.equal(planBody.endpoint.id, endpoint.id);
  assert.equal(planBody.draft_prototypes[0].id, prototypeId);
  assert.equal(planBody.sections[0].action, 'add');

  const confirmed = await request('/api/prototypes/draft-requirement/confirm', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, name: '分层草稿文档', sections }),
  });
  assert.equal(confirmed.status, 200);
  const confirmBody = await confirmed.json() as any;
  assert.ok(Number(confirmBody.id) > 0);
  assert.equal(confirmBody.added, 1);
  assert.equal(confirmBody.point_count, 1);
  assert.equal(confirmBody.linked, 1);

  const requirementId = Number(confirmBody.id);
  const document = db.prepare(`SELECT raw_content, endpoint_id FROM requirements WHERE id = ?`).get(requirementId) as any;
  assert.match(String(document.raw_content), /登录页/);
  assert.equal(document.endpoint_id, endpoint.id);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM requirement_points WHERE requirement_id = ?`).get(requirementId) as any).n, 1);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM requirement_board_links WHERE requirement_id = ?`).get(requirementId) as any).n, 1);

  const updateSections = [{
    title: '登录页',
    content: '手机号 + 验证码登录',
    action: 'update',
    target_section_id: 's-1',
    board_ids: [boardId],
  }];
  const updated = await request('/api/prototypes/draft-requirement/confirm', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, target_requirement_id: requirementId, sections: updateSections }),
  });
  assert.equal(updated.status, 200);
  const updateBody = await updated.json() as any;
  assert.equal(updateBody.updated, 1);
  assert.equal(updateBody.points_updated, 1);
  const afterUpdate = db.prepare(`SELECT raw_content FROM requirements WHERE id = ?`).get(requirementId) as any;
  assert.match(String(afterUpdate.raw_content), /手机号 \+ 验证码登录/);

  // 静态子路径不能被 GET /:id 吞掉
  const latestWalk = await request(`/api/prototypes/consistency-walk?requirement_id=${requirementId}&prototype_id=${prototypeId}`);
  assert.equal(latestWalk.status, 200);
  const walkBody = await latestWalk.json() as any;
  assert.equal(walkBody.run, null);
  assert.equal(typeof walkBody.available, 'boolean');

  const latestDraft = await request(`/api/prototypes/draft-requirement/latest?project_id=${projectId}`);
  assert.equal(latestDraft.status, 200);
  assert.equal((await latestDraft.json() as any).task, null);
});
