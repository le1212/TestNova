/**
 * 开放 API 单测：key 生成/验证/吊销生命周期 + 越权隔离 + HTTP 端点冒烟。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-openapi-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { seedRbac } = await import('../src/rbac.js');
const { createApiKey, verifyApiKey, revokeApiKey, listApiKeys } = await import('../src/modules/settings/index.js');
const { openApiRouter } = await import('../src/routes/openapi.js');

seedRbac(db);
const adminId = 1;
const projectA = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('开放API项目A', 'OAPI-A')`).run().lastInsertRowid);
const projectB = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('别的项目B', 'OAPI-B')`).run().lastInsertRowid);

test('key 生命周期：创建只回显一次、验证命中刷新 last_used、吊销后立即失效', async () => {
  const created = await createApiKey(projectA, 'Jenkins 每日回归', adminId);
  assert.ok(created.key.startsWith('tcm_'));
  assert.equal(created.key.length, 4 + 32);
  // 列表永不含明文/哈希
  const listed = await listApiKeys(projectA);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, 'Jenkins 每日回归');
  assert.ok(!('key_hash' in listed[0]), '列表不得泄漏哈希');
  // 验证命中 + last_used 刷新
  const verified = await verifyApiKey(created.key);
  assert.ok(verified);
  assert.equal(verified!.projectId, projectA);
  const lastUsed = (db.prepare(`SELECT last_used_at FROM api_keys WHERE id = ?`).get(created.id) as any).last_used_at;
  assert.ok(lastUsed, '命中后必须刷新 last_used_at');
  // 吊销后失效
  assert.equal(await revokeApiKey(projectA, created.id), true);
  assert.equal(await verifyApiKey(created.key), null);
  assert.equal(await revokeApiKey(projectA, created.id), false, '重复吊销幂等返回 false');
});

test('越权隔离：B 项目 key 访问不到 A 项目资源（verify 只返回归属项目）', async () => {
  const keyB = await createApiKey(projectB, 'B 项目 key', adminId);
  const verified = await verifyApiKey(keyB.key);
  assert.equal(verified!.projectId, projectB);
  assert.notEqual(verified!.projectId, projectA);
  // 非法形态直接拒绝
  assert.equal(await verifyApiKey('garbage'), null);
  assert.equal(await verifyApiKey(''), null);
});

test('HTTP 端点冒烟：401 无 key / 列场景 / 触发 run（无环境 400）/ 越权 run 404', async () => {
  const { startTestServer } = await import('./helpers/testServer.js');
  const { baseUrl: base, close } = await startTestServer([openApiRouter]);
  try {
    const keyRow = await createApiKey(projectA, '冒烟 key', adminId);
    const headers = { 'X-API-Key': keyRow.key, 'Content-Type': 'application/json' };

    // 无 key → 401
    const noKey = await fetch(`${base}/api/openapi/v1/scenarios`);
    assert.equal(noKey.status, 401);
    // 坏 key → 401
    const badKey = await fetch(`${base}/api/openapi/v1/scenarios`, { headers: { 'X-API-Key': 'tcm_invalid' } });
    assert.equal(badKey.status, 401);

    // 列场景（空列表）
    const list = await fetch(`${base}/api/openapi/v1/scenarios`, { headers });
    assert.equal(list.status, 200);
    const listBody = await list.json() as { total: number; scenarios: unknown[] };
    assert.equal(listBody.total, 0);

    // 触发 run：项目无环境 → 400 明确提示
    const scenarioId = Number(db.prepare(
      `INSERT INTO automation_scenarios(project_id, name, format) VALUES (?, '冒烟场景', 'steps')`
    ).run(projectA).lastInsertRowid);
    // 场景内容在修订表（automation_scenarios 无 source 列），写一条最新修订供 run 快照
    db.prepare(`INSERT INTO automation_scenario_revisions(scenario_id, version_no, source, checksum, created_at) VALUES (?, 1, '打开首页', 'c0', datetime('now','localtime'))`)
      .run(scenarioId);
    const runNoEnv = await fetch(`${base}/api/openapi/v1/scenarios/${scenarioId}/run`, { method: 'POST', headers });
    assert.equal(runNoEnv.status, 400);
    const runNoEnvBody = await runNoEnv.json() as { error: string };
    assert.equal(runNoEnvBody.error, 'no_environment');

    // B 项目 key 触发 A 项目场景 → 404（不泄露存在性）
    const keyB = await createApiKey(projectB, 'B 冒烟', adminId);
    const cross = await fetch(`${base}/api/openapi/v1/scenarios/${scenarioId}/run`, {
      method: 'POST', headers: { 'X-API-Key': keyB.key, 'Content-Type': 'application/json' },
    });
    assert.equal(cross.status, 404);

    // 配环境后触发成功 → 202 queued
    db.prepare(`INSERT INTO automation_environments(project_id, name, base_url) VALUES (?, '默认环境', 'http://127.0.0.1:9')`).run(projectA);
    const runOk = await fetch(`${base}/api/openapi/v1/scenarios/${scenarioId}/run`, { method: 'POST', headers });
    assert.equal(runOk.status, 202);
    const runBody = await runOk.json() as { run_id: number; status: string };
    assert.equal(runBody.status, 'queued');
    assert.ok(runBody.run_id > 0);
    // 触发类型落库（表 CHECK 枚举仅 single/batch，开放来源由审计事件区分）
    const trigger = (db.prepare(`SELECT trigger_type FROM automation_scenario_runs WHERE id = ?`).get(runBody.run_id) as any).trigger_type;
    assert.equal(trigger, 'single');

    // 查 run 结果
    const runDetail = await fetch(`${base}/api/openapi/v1/runs/${runBody.run_id}`, { headers });
    assert.equal(runDetail.status, 200);
    const detail = await runDetail.json() as { trigger_type: string; items: unknown[] };
    assert.equal(detail.trigger_type, 'single');
    assert.equal(detail.items.length, 1);

  } finally {
    await close();
  }
});
