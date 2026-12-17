/**
 * GitLab 变更回归 AI 匹配测试：LLM 与 Embedding 全 mock 注入。
 * 借鉴 protoDoc.test.ts 的做法——测试在临时 cwd 下动态导入模块，让 src/db 的建库
 * 落在临时目录，绝不触碰真实 data/tcm.db。
 * 锁定：RAG 召回 → LLM 精排 → 候选落库全链路、人工结论保留、基线补充、待分析补跑。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-regression-ai-'));
process.chdir(workDir);

const { db, setSetting } = await import('../src/db/index.js');
const { initializeSchema } = await import('../src/db/schema.js');
const { runMigrations } = await import('../src/db/migrations.js');
const { createAsyncDatabase } = await import('../src/db/async.js');
const { syncCaseKnowledge } = await import('../src/ai/rag.js');
const { analyzePushAsync, analyzePush } = await import('../src/services/regression/matcher.js');
const { analyzePendingPushes, saveGitLabSyncSettings } = await import('../src/services/gitlab/sync.js');

initializeSchema(db);
runMigrations(db);

setSetting('ai.api_key', 'test-key');
setSetting('ai.base_url', 'https://ai.test/v1');
setSetting('ai.model', 'test-model');
// Embedding 走 mock fetch 返回固定向量；关键词得分也足以让召回命中（标题词面重叠）。
setSetting('ai.embedding_model', 'test-embed');
setSetting('ai.embedding_base_url', 'https://ai.test/v1');
setSetting('ai.embedding_api_key', 'test-key');

function seed(): { pushId: number } {
  // 动态导入 db/index.js 时 runSeed 已插入示例项目与 16 条用例；这里只补 GitLab 侧数据，
  // 项目/模块/用例全部按名称查实际 id，不与 seed 冲突。
  const project = db.prepare(`SELECT id FROM projects WHERE code = 'XCSB'`).get() as { id: number };
  const projectId = Number(project.id);
  db.prepare(`INSERT INTO modules (project_id, name, code, sort) VALUES (?, '会员积分', 'POINTS', 90)`).run(projectId);
  const pointsModule = db.prepare(`SELECT id FROM modules WHERE project_id = ? AND code = 'POINTS'`).get(projectId) as { id: number };
  // 需求点追溯链：用例挂到「会员积分记账」需求点下，验证变更 → 需求点 → 用例的召回路径
  db.prepare(`INSERT INTO requirements (id, project_id, name) VALUES (901, ?, '会员积分需求')`).run(projectId);
  db.prepare(`INSERT INTO requirement_points (id, requirement_id, title, description, priority, status) VALUES (901, 901, '会员积分记账', '会员消费后积分余额增加与查询', 'P1', 'open')`).run();
  db.prepare(`
    INSERT INTO cases (external_id, project_id, module_id, requirement_point_id, title, priority, type, tags, steps, expected, status)
    VALUES ('XCSB-POINTS-000001', ?, ?, 901, '会员积分记账', 'P2', '功能', '[]', '["打开会员详情页", "消费一笔订单"]', '积分余额增加对应分值', 'active')
  `).run(projectId, Number(pointsModule.id));
  const pointsCase = db.prepare(`SELECT id FROM cases WHERE external_id = 'XCSB-POINTS-000001'`).get() as { id: number };
  // 无关用例：seed 自带的「订单列表分页」（订单域，提交信息里不会命中）
  const orderCase = db.prepare(`SELECT id FROM cases WHERE external_id = 'TC-O02'`).get() as { id: number };
  syncCaseKnowledge(Number(pointsCase.id));
  syncCaseKnowledge(Number(orderCase.id));
  // 不写 regression_settings：验证核心回归基线默认关闭

  db.prepare(`
    INSERT INTO gitlab_connections (id, name, base_url, token_encrypted, enabled)
    VALUES (1, '本地 GitLab', 'https://gitlab.example.com', 'unused', 1)
  `).run();
  db.prepare(`
    INSERT INTO gitlab_repositories
      (id, project_id, connection_id, gitlab_project_id, path_with_namespace, name, default_branch, branch_patterns, sync_enabled)
    VALUES (1, ?, 1, 100, 'team/cloud-spa', 'cloud-spa', 'master', '[]', 1)
  `).run(projectId);
  db.prepare(`
    INSERT INTO gitlab_pushes
      (id, repository_id, event_key, ref, before_sha, after_sha, action, author_name, title, pushed_at, commit_count, files_complete, analysis_status)
    VALUES
      (1, 1, 'evt:1', 'master', '1111111111111111111111111111111111111111', '2222222222222222222222222222222222222222', 'updated', 'hugo', 'feat(points): 新增会员积分记账能力', '2026-10-19T10:00:00.000Z', 1, 1, 'pending'),
      (2, 1, 'evt:2', 'master', '3333333333333333333333333333333333333333', '4444444444444444444444444444444444444444', 'updated', 'hugo', 'fix(order): 修复订单列表分页的排序字段', '2026-10-19T11:00:00.000Z', 1, 1, 'pending')
  `).run();
  db.prepare(`
    INSERT INTO gitlab_commits (id, repository_id, sha, title, message, author_name, committed_at)
    VALUES (1, 1, '2222222222222222222222222222222222222222', 'feat(points): 新增会员积分记账能力', '新增会员积分记账与查询', 'hugo', '2026-10-19T09:59:00.000Z')
  `).run();
  db.prepare(`INSERT INTO gitlab_push_commits (push_id, commit_id) VALUES (1, 1)`).run();
  db.prepare(`
    INSERT INTO gitlab_push_files (push_id, path, old_path, change_type, additions, deletions, diff_excerpt, diff_complete)
    VALUES
      (1, 'entities/member_points.py', 'entities/member_points.py', 'added', 120, 0, '@@ -1 +1 @@
+class MemberPoints: 积分余额与记账', 1),
      (1, 'services/points_service.py', 'services/points_service.py', 'added', 60, 0, '@@ -1 +1 @@
+def add_points(member_id, amount)', 1)
  `).run();
  return { pushId: 1 };
}

/** LLM mock：从提示词里解析候选块「[id=N] + Test case: 标题」，标题含「积分」的判受影响。 */
function installAiMock(): void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string | URL, init?: any): Promise<Response> => {
    const body = JSON.parse(init?.body || '{}');
    const url = String(_url);
    if (url.includes('/embeddings')) {
      const inputs: string[] = body?.input || [];
      const vectors = inputs.map((text) => [text.includes('积分') ? 1 : 0, text.includes('订单') ? 1 : 0]);
      return new Response(JSON.stringify({ data: vectors.map((vector, index) => ({ object: 'embedding', index, embedding: vector })) }), { headers: { 'content-type': 'application/json' } });
    }
    const prompt = (body?.messages || []).map((m: any) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    const pushAboutPoints = prompt.includes('会员积分记账能力');
    // 候选块以「N. [id=…]」开头，块内包含关联需求点与用例正文
    const blocks = prompt.split('\n\n').filter((block) => block.includes('[id='));
    const verdicts = blocks.map((block) => {
      const match = block.match(/\[id=(\d+)\]/);
      const id = Number(match?.[1]);
      const isPoints = block.includes('积分');
      const impacted = pushAboutPoints && isPoints;
      return {
        case_id: id,
        impacted,
        score: impacted ? 0.9 : 0.1,
        reason: impacted ? '新增会员积分记账能力，直接影响积分余额增加的预期结果' : '变更与该用例验证的业务能力无关',
        chain: impacted
          ? { behavior: '新增会员积分记账能力', requirement: '会员积分记账', case_effect: '积分余额增加的预期结果' }
          : {},
      };
    }).filter((item) => Number.isInteger(item.case_id) && item.case_id > 0);
    return new Response(
      JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: JSON.stringify({
              change_intent: pushAboutPoints ? '新增会员积分记账与余额查询能力' : '修复订单列表分页的排序字段',
              verdicts,
            }),
          },
          finish_reason: 'stop',
        }],
      }),
      { headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;
  (globalThis as any).__origFetch = originalFetch;
}

function restoreAiMock(): void {
  globalThis.fetch = (globalThis as any).__origFetch;
}

test('analyzePushAsync：RAG 召回 + LLM 精排产出 AI 归因候选，草稿用例与无关用例不入选', async () => {
  seed();
  installAiMock();
  try {
    const result = await analyzePushAsync(createAsyncDatabase(db), 1);
    const aiCount = (db.prepare(`SELECT COUNT(*) AS n FROM regression_candidates WHERE push_id = 1 AND reason_type = 'ai_impact'`).get() as any).n;
    assert.equal(Number(aiCount), 1);
    const pointsCase = db.prepare(`SELECT id FROM cases WHERE external_id = 'XCSB-POINTS-000001'`).get() as { id: number };
    const candidate = db.prepare(`SELECT * FROM regression_candidates WHERE push_id = 1 AND case_id = ?`).get(pointsCase.id) as any;
    assert.ok(candidate, '积分用例应成为候选');
    assert.equal(candidate.reason_type, 'ai_impact');
    assert.equal(candidate.tier, 'must', '完整证据链 + 需求点追溯应为必测');
    const reasons = JSON.parse(candidate.reasons_json);
    assert.ok(reasons.some((item: any) => item.type === 'ai_impact' && /积分|需求点/.test(item.reason)));
    assert.ok(reasons.some((item: any) => item.type === 'requirement_chain'), '应带需求点追溯理由');
    assert.ok(candidate.score > 0.3);
    assert.ok(result.created >= 1);
    assert.equal(result.must, 1);
    assert.equal(result.change_intent, '新增会员积分记账与余额查询能力');
    assert.equal((db.prepare(`SELECT change_intent FROM gitlab_pushes WHERE id = 1`).get() as any).change_intent, '新增会员积分记账与余额查询能力');
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM regression_candidates WHERE push_id = 1 AND reason_type = 'core_baseline'`).get() as any).n, 0, '基线默认关闭');
  } finally {
    restoreAiMock();
  }
});

test('analyzePushAsync：重复分析不重复插入，保留人工结论', async () => {
  installAiMock();
  try {
    const pointsCase = db.prepare(`SELECT id FROM cases WHERE external_id = 'XCSB-POINTS-000001'`).get() as { id: number };
    db.prepare(`UPDATE regression_candidates SET status = 'accepted' WHERE push_id = 1 AND case_id = ?`).run(pointsCase.id);
    const before = (db.prepare(`SELECT COUNT(*) AS n FROM regression_candidates WHERE push_id = 1`).get() as any).n;
    const second = await analyzePushAsync(createAsyncDatabase(db), 1);
    assert.equal(second.created, 0);
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM regression_candidates WHERE push_id = 1`).get() as any).n, before);
    assert.equal((db.prepare(`SELECT status FROM regression_candidates WHERE push_id = 1 AND case_id = ?`).get(pointsCase.id) as any).status, 'accepted');
  } finally {
    restoreAiMock();
  }
});

test('analyzePushAsync：LLM 判定全部不相关时无候选（基线默认关闭）', async () => {
  installAiMock();
  try {
    const result = await analyzePushAsync(createAsyncDatabase(db), 2);
    const aiCount = (db.prepare(`SELECT COUNT(*) AS n FROM regression_candidates WHERE push_id = 2 AND reason_type = 'ai_impact'`).get() as any).n;
    assert.equal(Number(aiCount), 0);
    assert.equal(result.candidates, 0, '基线默认关闭时，无关推送不应产生候选');
  } finally {
    restoreAiMock();
  }
});

test('analyzePush（同步占位）：引导调用方使用异步入口', () => {
  assert.throws(() => analyzePush(db, 1), /analyzePushAsync/);
});

test('analyzePendingPushes：逐条分析并落状态，LLM 失败标记 failed 不阻塞（分组默认关闭时）', async () => {
  installAiMock();
  try {
    // 该测试依赖「逐推送分析」语义：显式关闭聚合窗口
    await saveGitLabSyncSettings({ analysis_group_minutes: 0 });
    db.prepare(`UPDATE gitlab_pushes SET analysis_status = 'pending', analysis_error = NULL WHERE id IN (1, 2)`).run();
    const summary = await analyzePendingPushes('manual', { database: createAsyncDatabase(db), limit: 10 });
    assert.equal(summary.analyzed, 2);
    assert.equal(summary.failed, 0);
    assert.equal(db.prepare(`SELECT analysis_status FROM gitlab_pushes WHERE id = 1`).get().analysis_status, 'complete');

    // LLM 挂掉：该推送标记 failed，其余继续
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('{"error":"boom"}', { status: 500 })) as typeof fetch;
    try {
      db.prepare(`UPDATE gitlab_pushes SET analysis_status = 'pending', analysis_error = NULL WHERE id = 1`).run();
      const failed = await analyzePendingPushes('manual', { database: createAsyncDatabase(db), limit: 10 });
      assert.equal(failed.failed, 1);
      assert.equal(db.prepare(`SELECT analysis_status FROM gitlab_pushes WHERE id = 1`).get().analysis_status, 'failed');
      assert.ok(db.prepare(`SELECT analysis_error FROM gitlab_pushes WHERE id = 1`).get().analysis_error);
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    restoreAiMock();
  }
});

test('analyzePendingPushes：聚合窗口内同仓库推送合并（最新为主，其余 grouped）', async () => {
  installAiMock();
  try {
    await saveGitLabSyncSettings({ analysis_group_minutes: 120 });
    db.prepare(`UPDATE gitlab_pushes SET analysis_status = 'pending', analysis_error = NULL WHERE id IN (1, 2)`).run();
    const summary = await analyzePendingPushes('manual', { database: createAsyncDatabase(db), limit: 10 });
    // 推送 2 更新（主推送），推送 1 分组跳过
    assert.equal(summary.analyzed, 1);
    assert.equal(db.prepare(`SELECT analysis_status FROM gitlab_pushes WHERE id = 2`).get().analysis_status, 'complete');
    const p1 = db.prepare(`SELECT analysis_status, analysis_error FROM gitlab_pushes WHERE id = 1`).get() as any;
    assert.equal(p1.analysis_status, 'complete');
    assert.equal(p1.analysis_error, 'grouped');
  } finally {
    restoreAiMock();
  }
});

test('analyzePushAsync：近 90 天被多次拒绝的用例即使命中证据链也降为建议', async () => {
  installAiMock();
  try {
    const pointsCase = db.prepare(`SELECT id FROM cases WHERE external_id = 'XCSB-POINTS-000001'`).get() as { id: number };
    for (let index = 0; index < 3; index++) {
      const pushId = 90 + index;
      db.prepare(`
        INSERT INTO gitlab_pushes
          (id, repository_id, event_key, ref, before_sha, after_sha, action, pushed_at, files_complete, analysis_status)
        VALUES (?, 1, ?, 'master', 'a', 'b', 'updated', '2026-10-19T12:00:00.000Z', 1, 'complete')
      `).run(pushId, `evt:reject:${index}`);
      db.prepare(`
        INSERT INTO regression_candidates
          (project_id, repository_id, push_id, case_id, reason_type, reasons_json, score, tier, status, updated_at)
        VALUES (1, 1, ?, ?, 'ai_impact', '[]', 0.9, 'optional', 'rejected', datetime('now','localtime'))
      `).run(pushId, pointsCase.id);
    }
    await analyzePushAsync(createAsyncDatabase(db), 1);
    const row = db.prepare(`SELECT tier, reasons_json FROM regression_candidates WHERE push_id = 1 AND case_id = ?`).get(pointsCase.id) as any;
    assert.equal(row.tier, 'optional');
    assert.match(String(row.reasons_json), /多次拒绝/);
  } finally {
    restoreAiMock();
  }
});
