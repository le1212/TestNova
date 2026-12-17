/**
 * 分层架构回归：settings 域经 routes → services → repositories 走完整 HTTP 链路。
 * 覆盖个人资料读取、系统设置读取、通知留存设置读取，以及小库 JSON 备份导出 200 分支。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）+ startTestServer + admin token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-settings-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db, asyncDb } = await import('../src/db/index.js');
const { settingsRouter } = await import('../src/modules/settings/routes.js');
const { loadSettingsCache, getCachedSetting } = await import('../src/db/settingsCache.js');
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

const { baseUrl, close } = await startTestServer([settingsRouter]);
after(close);

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/settings${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}`, ...(init.headers || {}) },
  });
}

test('个人资料读取：走分层链路返回账号、角色与项目数', async () => {
  const response = await request('/profile');
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.username, admin.username);
  assert.equal(body.role, admin.role);
  assert.equal(body.display_name, admin.display_name);
  assert.ok(typeof body.created_at === 'string' && body.created_at.length > 0);
  assert.equal(Number(body.project_count), 0);
});

test('个人资料更新：显示名校验与落库生效', async () => {
  const invalid = await request('/profile', {
    method: 'PUT',
    body: JSON.stringify({ display_name: '   ' }),
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: '显示名必填且不超过 50 字' });

  const updated = await request('/profile', {
    method: 'PUT',
    body: JSON.stringify({ display_name: '分层设置管理员' }),
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ok: true, display_name: '分层设置管理员' });

  const profile = await request('/profile');
  assert.equal((await profile.json() as any).display_name, '分层设置管理员');

  // 复原显示名，避免影响同进程内后续断言/其它用例对 admin 的假设。
  await request('/profile', {
    method: 'PUT',
    body: JSON.stringify({ display_name: admin.display_name }),
  });
});

test('系统设置读取：AI 配置返回默认值与脱敏提示', async () => {
  const response = await request('/ai');
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.base_url, '');
  assert.equal(body.api_key_configured, false);
  assert.equal(body.api_key_hint, '');
  assert.equal(body.embedding_model, 'text-embedding-3-small');
  assert.equal(body.temperature, 0.3);
  assert.equal(body.allow_shell, false);
  assert.equal(body.vision_enabled, true);
  assert.equal(body.decision_min_confidence, 0.6);
  assert.equal(body.interactive_concurrency, 4);
  assert.equal(body.batch_concurrency, 3);
  assert.equal(body.rpm_limit, 0);
  assert.equal(body.tpm_limit, 0);
});

test('系统设置写入：非法并发被整体拒绝，合法值可回读', async () => {
  const invalid = await request('/ai', {
    method: 'PUT',
    body: JSON.stringify({ interactive_concurrency: 0 }),
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: '对话并发需为 1~20 的整数' });

  const saved = await request('/ai', {
    method: 'PUT',
    body: JSON.stringify({ interactive_concurrency: 6, rpm_limit: 120 }),
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { ok: true });

  const body = await (await request('/ai')).json() as any;
  assert.equal(body.interactive_concurrency, 6);
  assert.equal(body.rpm_limit, 120);
});

test('通知留存设置读取：默认 90 天，更新后可回读', async () => {
  const initial = await request('/notifications');
  assert.equal(initial.status, 200);
  assert.deepEqual(await initial.json(), { retention_days: 90 });

  const updated = await request('/notifications', {
    method: 'PUT',
    body: JSON.stringify({ retention_days: 30 }),
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { retention_days: 30 });

  const reread = await request('/notifications');
  assert.deepEqual(await reread.json(), { retention_days: 30 });
});

test('JSON 备份导出：小库走 200 流式分支并产出合法备份', async () => {
  const response = await request('/backup');
  assert.equal(response.status, 200);
  assert.match(String(response.headers.get('content-type')), /application\/json/);
  assert.match(String(response.headers.get('content-disposition')), /attachment; filename=backup_\d{4}-\d{2}-\d{2}\.json/);

  const text = await response.text();
  const parsed = JSON.parse(text) as Record<string, unknown[]>;
  assert.ok(Array.isArray(parsed.users), '备份必须包含 users 表');
  assert.ok(Array.isArray(parsed.projects), '备份必须包含 projects 表');
  assert.ok(Array.isArray(parsed.settings), '备份必须包含 settings 表');
  assert.ok(parsed.users.some((row: any) => row.username === 'admin'));
});

test('AI 配置写入与删除即时同步设置缓存（MySQL 读路径契约）', async () => {
  // 模拟 MySQL 运行态：缓存先整体载入，此后 getSetting 类读方（AI 客户端等）只看缓存不看库。
  await loadSettingsCache(asyncDb);

  const save = await request('/ai', {
    method: 'PUT',
    body: JSON.stringify({ api_key: 'sk-cache123456', embedding_api_key: 'ek-cache654321' }),
  });
  assert.equal(save.status, 200);
  assert.equal(getCachedSetting('ai.api_key'), 'sk-cache123456');
  assert.equal(getCachedSetting('ai.embedding_api_key'), 'ek-cache654321');

  // 删除（置空）同样必须即时同步：生产曾因缓存失联出现「删了 key，AI 仍用旧值直到重启」。
  const clear = await request('/ai', {
    method: 'PUT',
    body: JSON.stringify({ api_key: '', embedding_api_key: '' }),
  });
  assert.equal(clear.status, 200);
  assert.equal(getCachedSetting('ai.api_key'), '');
  assert.equal(getCachedSetting('ai.embedding_api_key'), '');

  // 库侧口径一致：设置页状态卡（findSettingValue 直查库）与缓存两边都认为未配置。
  const body = await (await request('/ai')).json() as any;
  assert.equal(body.api_key_configured, false);
  assert.equal(body.embedding_api_key_configured, false);
});
