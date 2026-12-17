/**
 * Skills 域回归测试：覆盖列表、创建、更新、删除与文件读取，
 * 验证 routes → services → repositories 分层后接口契约保持不变。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-skills-'));
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { skillsRouter } = await import('../src/modules/skills/routes.js');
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

const { baseUrl, close } = await startTestServer([skillsRouter]);
const base = `${baseUrl}/api/skills`;
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}`, ...(init.headers || {}) },
  });
}

function createProject(name: string): number {
  const code = `PRJ-SKILL-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const result = db.prepare(`INSERT INTO projects (name, code, status) VALUES (?, ?, 'active')`).run(name, code);
  return Number(result.lastInsertRowid);
}

async function createSkill(body: Record<string, unknown>): Promise<number> {
  const response = await request('/', { method: 'POST', body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  const payload = await response.json() as { id: number };
  assert.ok(Number.isInteger(payload.id) && payload.id > 0);
  return payload.id;
}

test('技能创建：校验必填并同步写入 SKILL.md 文件记录', async () => {
  const invalid = await request('/', {
    method: 'POST',
    body: JSON.stringify({ name: '缺少内容' }),
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: '名称和内容必填' });

  const content = '# 代码审查\n\n按清单逐项检查。';
  const id = await createSkill({
    name: '  代码审查技能  ',
    description: '审查改动',
    content,
  });

  const skill = db.prepare(`SELECT * FROM skills WHERE id = ?`).get(id) as any;
  assert.equal(skill.name, '代码审查技能');
  assert.equal(skill.description, '审查改动');
  assert.equal(skill.content, content);
  assert.equal(skill.scope, 'global');
  assert.equal(skill.project_id, null);
  assert.equal(skill.enabled, 1);

  const file = db.prepare(`SELECT * FROM skill_files WHERE skill_id = ? AND path = 'SKILL.md'`).get(id) as any;
  assert.ok(file, '创建技能必须写入 SKILL.md');
  assert.equal(file.content, content);
  assert.equal(file.content_type, 'text/markdown');
  assert.equal(file.size, Buffer.byteLength(content));
});

test('技能列表：按项目筛选返回全局与项目技能并附带文件清单', async () => {
  const projectA = createProject('Skills 项目 A');
  const projectB = createProject('Skills 项目 B');
  const globalContent = '全局技能内容';
  const globalId = await createSkill({ name: '列表全局技能', content: globalContent });
  const projectAId = await createSkill({ name: '列表项目 A 技能', content: 'A', scope: 'project', project_id: projectA });
  const projectBId = await createSkill({ name: '列表项目 B 技能', content: 'B', scope: 'project', project_id: projectB });

  const scoped = await request(`/?project_id=${projectA}`);
  assert.equal(scoped.status, 200);
  const scopedRows = await scoped.json() as any[];
  const scopedIds = scopedRows.map((row) => row.id);
  assert.ok(scopedIds.includes(globalId), '项目列表必须包含全局技能');
  assert.ok(scopedIds.includes(projectAId), '项目列表必须包含本项目技能');
  assert.ok(!scopedIds.includes(projectBId), '项目列表不得包含其他项目技能');

  const globalRow = scopedRows.find((row) => row.id === globalId);
  assert.deepEqual(globalRow.files.map((file: any) => file.path), ['SKILL.md']);
  assert.equal(globalRow.files[0].content_type, 'text/markdown');
  assert.equal(globalRow.files[0].size, Buffer.byteLength(globalContent));

  const all = await request('/');
  assert.equal(all.status, 200);
  const allIds = (await all.json() as any[]).map((row) => row.id);
  assert.ok(allIds.includes(globalId));
  assert.ok(allIds.includes(projectAId));
  assert.ok(allIds.includes(projectBId));
});

test('技能更新：更新基础字段并同步 SKILL.md 内容', async () => {
  const projectId = createProject('Skills 更新项目');
  const id = await createSkill({ name: '待更新技能', content: '旧内容' });

  const updated = await request(`/${id}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '更新后的技能',
      description: '新描述',
      content: '新内容 v2',
      scope: 'project',
      project_id: projectId,
      enabled: false,
    }),
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ok: true });

  const skill = db.prepare(`SELECT * FROM skills WHERE id = ?`).get(id) as any;
  assert.equal(skill.name, '更新后的技能');
  assert.equal(skill.description, '新描述');
  assert.equal(skill.content, '新内容 v2');
  assert.equal(skill.scope, 'project');
  assert.equal(skill.project_id, projectId);
  assert.equal(skill.enabled, 0);

  const file = db.prepare(`SELECT * FROM skill_files WHERE skill_id = ? AND path = 'SKILL.md'`).get(id) as any;
  assert.equal(file.content, '新内容 v2');
  assert.equal(file.size, Buffer.byteLength('新内容 v2'));

  const missing = await request('/99999999', {
    method: 'PUT',
    body: JSON.stringify({ name: '不存在的技能' }),
  });
  assert.equal(missing.status, 200);
  assert.deepEqual(await missing.json(), { ok: true });
});

test('技能删除：删除技能并级联清理文件', async () => {
  const id = await createSkill({ name: '待删除技能', content: '删除我' });

  const removed = await request(`/${id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { ok: true });

  assert.equal(db.prepare(`SELECT id FROM skills WHERE id = ?`).get(id), undefined);
  const fileCount = db.prepare(`SELECT COUNT(*) AS n FROM skill_files WHERE skill_id = ?`).get(id) as { n: number };
  assert.equal(fileCount.n, 0);

  const list = await request('/');
  assert.ok(!(await list.json() as any[]).some((row) => row.id === id));
});

test('技能文件：读取文件清单与正文，缺失文件返回 404', async () => {
  const content = '# 文件浏览\n\n正文内容';
  const id = await createSkill({ name: '文件浏览技能', content });

  const files = await request(`/${id}/files`);
  assert.equal(files.status, 200);
  const fileRows = await files.json() as any[];
  assert.equal(fileRows.length, 1);
  assert.equal(fileRows[0].path, 'SKILL.md');
  assert.equal(fileRows[0].content_type, 'text/markdown');
  assert.equal(fileRows[0].size, Buffer.byteLength(content));
  assert.ok(fileRows[0].updated_at);

  const detail = await request(`/${id}/files/SKILL.md`);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json() as any;
  assert.equal(detailBody.path, 'SKILL.md');
  assert.equal(detailBody.content, content);
  assert.equal(detailBody.content_type, 'text/markdown');
  assert.equal(detailBody.size, Buffer.byteLength(content));

  const missing = await request(`/${id}/files/missing.md`);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'Skill 文件不存在' });
});
