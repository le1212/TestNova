/**
 * stats 域分层回归：路由 → 服务 → 仓储 走完整 HTTP 链路。
 * 覆盖 GET 版本统计的 200/404 与核心字段、md 报告数据装配，
 * 以及 AI 叙事角色门禁 403；docx/计划报告依赖 WPS 目录烘焙与本机 Word 版式，
 * 生成过重且非分层改造点，只验证 404 分支。
 * 配方：隔离库（TCM_DATA_DIR + chdir 先于 src import）+ startTestServer + admin token。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-layered-stats-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db, EXPORT_DIR } = await import('../src/db/index.js');
const { statsRouter } = await import('../src/routes/stats.js');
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

const viewerSuffix = Date.now().toString(36);
const viewer = db.prepare(`INSERT INTO users(username, password_hash, display_name, role) VALUES (?, 'x', ?, 'viewer')`)
  .run(`stats_viewer_${viewerSuffix}`, '只读用户');
const viewerToken = signToken({
  id: Number(viewer.lastInsertRowid),
  username: `stats_viewer_${viewerSuffix}`,
  display_name: '只读用户',
  role: 'viewer',
  session_version: 1,
});

const { baseUrl, close } = await startTestServer([statsRouter]);
after(close);

function requestWith(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return requestWith(adminToken, path, init);
}

const suffix = Date.now().toString(36);
const projectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES (?, ?)`)
  .run('统计分层测试项目', `STATS-${suffix}`).lastInsertRowid);
const moduleId = Number(db.prepare(`INSERT INTO modules(project_id, name) VALUES (?, ?)`)
  .run(projectId, '登录模块').lastInsertRowid);
const insertCase = db.prepare(`INSERT INTO cases(project_id, module_id, title, priority, status) VALUES (?, ?, ?, ?, 'active')`);
const casePassed = Number(insertCase.run(projectId, moduleId, '正确登录', 'P0').lastInsertRowid);
const caseFailed = Number(insertCase.run(projectId, moduleId, '密码错误提示', 'P1').lastInsertRowid);
const caseUnexecuted = Number(insertCase.run(projectId, moduleId, '账号锁定', 'P2').lastInsertRowid);
const versionId = Number(db.prepare(`INSERT INTO versions(project_id, name, code, owner) VALUES (?, ?, ?, ?)`)
  .run(projectId, 'v9.9.9', 'stats-1', '测试组').lastInsertRowid);
const addVersionCase = db.prepare(`INSERT INTO version_cases(version_id, case_id) VALUES (?, ?)`);
for (const caseId of [casePassed, caseFailed, caseUnexecuted]) addVersionCase.run(versionId, caseId);
const round1 = Number(db.prepare(`INSERT INTO rounds(version_id, name, created_by, status) VALUES (?, ?, ?, ?)`)
  .run(versionId, '第 1 轮', '管理员', 'closed').lastInsertRowid);
const round2 = Number(db.prepare(`INSERT INTO rounds(version_id, name, created_by, status) VALUES (?, ?, ?, ?)`)
  .run(versionId, '第 2 轮', '管理员', 'running').lastInsertRowid);
const insertRecord = db.prepare(
  `INSERT INTO exec_records(case_id, version_id, round_id, executor, result, note) VALUES (?, ?, ?, ?, ?, ?)`,
);
insertRecord.run(casePassed, versionId, round1, '管理员', 'passed', '');
insertRecord.run(caseFailed, versionId, round1, '管理员', 'failed', '登录失败');
insertRecord.run(casePassed, versionId, round2, '管理员', 'passed', '');

test('GET /api/stats/version/:id 返回版本统计核心结构', async () => {
  const response = await request(`/api/stats/version/${versionId}`);
  assert.equal(response.status, 200);
  const body = await response.json() as any;

  assert.equal(body.version.id, versionId);
  assert.equal(body.version.name, 'v9.9.9');
  assert.equal(body.total_cases, 3);

  assert.equal(body.round_stats.length, 2);
  const first = body.round_stats.find((row: any) => row.round.id === round1);
  assert.ok(first);
  assert.equal(first.passed, 1);
  assert.equal(first.failed, 1);
  assert.equal(first.blocked, 0);
  assert.equal(first.executed, 2);
  assert.equal(first.pass_rate, 50);
  const second = body.round_stats.find((row: any) => row.round.id === round2);
  assert.ok(second);
  assert.equal(second.passed, 1);
  assert.equal(second.executed, 1);
  assert.equal(second.pass_rate, 100);

  assert.deepEqual(body.by_module, [{ module: '登录模块', passed: 2, failed: 1, executed: 3 }]);
  assert.deepEqual(body.by_endpoint, [{ endpoint: '不分端', passed: 2, failed: 1, executed: 3 }]);

  assert.equal(body.unexecuted.length, 1);
  assert.equal(body.unexecuted[0].id, caseUnexecuted);
  assert.equal(body.unexecuted[0].module_name, '登录模块');

  assert.equal(body.failed_cases.length, 1);
  assert.equal(body.failed_cases[0].id, caseFailed);
  assert.equal(body.failed_cases[0].round_name, '第 1 轮');
  assert.equal(body.failed_cases[0].note, '登录失败');

  assert.equal(body.scenario_coverage.total, 0);
  assert.deepEqual(body.scenario_coverage.scenarios, []);
});

test('版本统计与报告接口对不存在的版本返回原 404 文案；计划报告已收窄为 GET', async () => {
  const stats = await request('/api/stats/version/999999');
  assert.equal(stats.status, 404);
  assert.deepEqual(await stats.json(), { error: '版本不存在' });

  const report = await request('/api/stats/version/999999/report?format=md', { method: 'POST', body: '{}' });
  assert.equal(report.status, 404);
  assert.deepEqual(await report.json(), { error: '版本不存在' });

  // 方法收窄（审计）：plan-report 只允许 GET，POST 不再被 router.all 放行，按未命中路由 404
  const plan = await request('/api/stats/version/999999/plan-report', { method: 'POST', body: '{}' });
  assert.equal(plan.status, 404);
  assert.deepEqual(await plan.json(), { error: 'not_found' });
});

test('POST /api/stats/version/:id/report?format=md 生成统计报告文件', async () => {
  const response = await request(`/api/stats/version/${versionId}/report?format=md`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.format, 'md');
  // 导出文件名内嵌项目签名（…_p<projectId>_…）：/import/download 按签名校验 report.export，防文件名可猜跨项目泄露
  assert.match(body.file, new RegExp(`^report_p${projectId}_v9\\.9\\.9_\\d+\\.md$`));
  const file = join(EXPORT_DIR, body.file);
  assert.ok(existsSync(file), '报告文件必须写入导出目录');
  const content = readFileSync(file, 'utf-8');
  assert.ok(content.includes('# 测试报告 - v9.9.9'));
  assert.ok(content.includes('| 1 | 1 | 0 | 0 | 2 | 50% |'));
});

test('viewer 请求报告导出按「版本不存在」同形 404（不泄露存在性，先于 AI 叙事门禁）', async () => {
  const forbidden = await requestWith(viewerToken, `/api/stats/version/${versionId}/report?format=docx`, {
    method: 'POST',
    body: JSON.stringify({ ai: true }),
  });
  // requireVersionAccess 先于 AI 叙事的 canUseAi 判定：viewer 无 report.export，与不存在版本同形 404
  assert.equal(forbidden.status, 404);
  assert.deepEqual(await forbidden.json(), { error: '版本不存在' });
});
