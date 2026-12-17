/**
 * gitlab 域分层回归：路由 → 服务 → 仓储 走完整 HTTP 链路。
 * 覆盖连接列表、仓库列表、回归批次列表三条 GET；种子数据直接落库，验证行映射与聚合字段。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）+ startTestServer + admin token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-gitlab-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { gitlabRouter } = await import('../src/routes/gitlab.js');
const { signToken } = await import('../src/auth.js');
const { getSecretBox } = await import('../src/lib/secretBox.js');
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

const suffix = Date.now().toString(36);
const projectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES (?, ?)`)
  .run('GitLab 分层测试项目', `GL-${suffix}`).lastInsertRowid);
const tokenEncrypted = getSecretBox().encrypt('test-token-1234567890');
const connectionId = Number(db.prepare(`
  INSERT INTO gitlab_connections (name, base_url, token_encrypted, enabled, created_by_user_id)
  VALUES (?, ?, ?, 1, ?)
`).run('本地 GitLab', 'https://gitlab.example.com', tokenEncrypted, admin.id).lastInsertRowid);
const repositoryId = Number(db.prepare(`
  INSERT INTO gitlab_repositories
    (project_id, connection_id, gitlab_project_id, path_with_namespace, name, default_branch, branch_patterns, sync_enabled, created_by_user_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
`).run(projectId, connectionId, 100, 'team/order-service', 'order-service', 'main', '["main","release/*"]', admin.id).lastInsertRowid);

const versionId = Number(db.prepare(`INSERT INTO versions(project_id, name, code, owner) VALUES (?, ?, ?, ?)`)
  .run(projectId, 'v1.0.0', 'REL-1', '测试组').lastInsertRowid);
const roundId = Number(db.prepare(`INSERT INTO rounds(version_id, name, created_by, status, scope_source) VALUES (?, ?, ?, ?, ?)`)
  .run(versionId, '第 1 轮', '管理员', 'running', 'regression').lastInsertRowid);
const batchId = Number(db.prepare(`
  INSERT INTO regression_batches (project_id, version_id, round_id, name, push_count, case_count, created_by_user_id)
  VALUES (?, ?, ?, ?, 0, 0, ?)
`).run(projectId, versionId, roundId, '回归 2026-11-30', admin.id).lastInsertRowid);

const { baseUrl, close } = await startTestServer([gitlabRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}`, ...(init.headers || {}) },
  });
}

test('GET /api/gitlab/connections 返回连接列表与仓库计数', async () => {
  const response = await request('/api/gitlab/connections');
  assert.equal(response.status, 200);
  const body = await response.json() as any[];
  assert.equal(body.length, 1);
  assert.equal(body[0].id, connectionId);
  assert.equal(body[0].name, '本地 GitLab');
  assert.equal(body[0].base_url, 'https://gitlab.example.com');
  assert.equal(body[0].enabled, true);
  assert.equal(body[0].repo_count, 1);
  assert.equal(body[0].token_hint, 'test...7890');
  assert.equal(body[0].token_encrypted, undefined);
});

test('GET /api/gitlab/repos 返回仓库列表与布尔/规则映射', async () => {
  const response = await request(`/api/gitlab/repos?project_id=${projectId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any[];
  assert.equal(body.length, 1);
  const row = body[0];
  assert.equal(row.id, repositoryId);
  assert.equal(row.project_id, projectId);
  assert.equal(row.connection_name, '本地 GitLab');
  assert.equal(row.project_name, 'GitLab 分层测试项目');
  assert.equal(row.sync_enabled, true);
  assert.equal(row.connection_enabled, true);
  assert.equal(row.syncing, false);
  assert.deepEqual(row.branch_patterns, ['main', 'release/*']);
  assert.equal(row.push_count, 0);
  assert.equal(row.pending_candidates, 0);
  assert.equal(row.rule_count, 0);
});

test('GET /api/gitlab/batches 返回回归批次列表与轮次聚合', async () => {
  const response = await request(`/api/gitlab/batches?project_id=${projectId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any[];
  assert.equal(body.length, 1);
  const row = body[0];
  assert.equal(row.id, batchId);
  assert.equal(row.project_id, projectId);
  assert.equal(row.version_name, 'v1.0.0');
  assert.equal(row.round_name, '第 1 轮');
  assert.equal(row.round_status, 'running');
  assert.equal(row.created_by_name, admin.display_name);
  assert.equal(row.executed_count, 0);
  assert.equal(row.passed_count, 0);
  assert.equal(row.failed_count, 0);
});

test('GET /api/gitlab/repos 空项目返回 200 空数组', async () => {
  const emptyProjectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES (?, ?)`)
    .run('GitLab 空项目', `GL-EMPTY-${suffix}`).lastInsertRowid);
  const response = await request(`/api/gitlab/repos?project_id=${emptyProjectId}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
});

test('GET /api/gitlab/pushes 返回分页结构（空列表）', async () => {
  const response = await request(`/api/gitlab/pushes?project_id=${projectId}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { total: 0, page: 1, page_size: 20, rows: [] });
});

test('GET /api/gitlab/overview 返回项目聚合口径', async () => {
  const response = await request(`/api/gitlab/overview?project_id=${projectId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.repositories, 1);
  assert.equal(body.pushes_7d, 0);
  assert.equal(body.pending_candidates, 0);
  assert.equal(body.must_pending, 0);
  assert.equal(body.accepted_candidates, 0);
  assert.equal(body.ai_accept_rate, null);
  assert.equal(body.batches, 1);
  assert.equal(body.latest_push_at, null);
  assert.equal(body.last_sync_at, null);
});

test('GET /api/gitlab/settings 仅管理员可见同步设置', async () => {
  const response = await request('/api/gitlab/settings');
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(typeof body.enabled, 'boolean');
  assert.equal(typeof body.hour, 'number');
  assert.equal(typeof body.lookback_days, 'number');
  assert.equal(typeof body.retention_days, 'number');
  assert.equal(typeof body.analysis_group_minutes, 'number');
  assert.equal(typeof body.core_batch_weekday, 'number');
});

test('POST /api/gitlab/rules 创建标签规则并按项目回读', async () => {
  const created = await request('/api/gitlab/rules', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, rule_type: 'case_tag', pattern: 'regression' }),
  });
  assert.equal(created.status, 200);
  const rule = await created.json() as any;
  assert.equal(rule.rule_type, 'case_tag');
  assert.equal(rule.pattern, 'regression');
  assert.equal(rule.enabled, true);
  assert.equal(rule.include_subtree, true);
  assert.equal(rule.priority, 100);

  const listed = await request(`/api/gitlab/rules?project_id=${projectId}`);
  assert.equal(listed.status, 200);
  const rows = await listed.json() as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, rule.id);
  assert.equal(rows[0].enabled, true);
  assert.equal(rows[0].include_subtree, true);
});

test('GET /api/gitlab/sync-runs 返回项目运行记录（空列表）', async () => {
  const response = await request(`/api/gitlab/sync-runs?project_id=${projectId}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
});


