import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { createAsyncDatabase } from '../src/db/async.js';
import { runMigrations } from '../src/db/migrations.js';
import { syncRepository } from '../src/services/gitlab/sync.js';
import { getSecretBox } from '../src/lib/secretBox.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function seed(db: Database.Database): void {
  db.exec(`
    INSERT INTO projects (id, name, code) VALUES (1, '星测商城', 'XCSB');
    INSERT INTO modules (id, project_id, name, code, sort, parent_id) VALUES
      (10, 1, '订单', 'ORDER', 1, NULL),
      (11, 1, '支付', 'PAY', 2, 10),
      (20, 1, '用户', 'USER', 3, NULL);
    INSERT INTO cases (id, external_id, project_id, module_id, title, priority, type, tags, steps, expected, status) VALUES
      (1, 'XCSB-ORDER-000001', 1, 11, '支付回调成功', 'P2', '功能', '[]', '[]', '', 'active'),
      (2, 'XCSB-USER-000002', 1, 20, '用户登录', 'P2', '功能', '[]', '[]', '', 'active');
    INSERT INTO regression_settings (project_id, core_baseline_enabled, core_baseline_max) VALUES (1, 0, 0);
    INSERT INTO regression_rules (id, project_id, rule_type, pattern, module_id, include_subtree, priority, enabled) VALUES
      (1, 1, 'path_glob', 'src/order/**', 10, 1, 10, 1);
  `);
  const token = getSecretBox().encrypt('test-token');
  db.prepare(`INSERT INTO gitlab_connections (id, name, base_url, token_encrypted, enabled) VALUES (1, '本地 GitLab', 'https://gitlab.example.com', ?, 1)`).run(token);
  db.prepare(`INSERT INTO gitlab_repositories (id, project_id, connection_id, gitlab_project_id, path_with_namespace, name, default_branch, branch_patterns, sync_enabled) VALUES (1, 1, 1, 100, 'team/order-service', 'order-service', 'main', '["main"]', 1)`).run();
}

function pushEvent(id: number, ref = 'main'): any {
  return {
    id,
    action_name: 'pushed to',
    created_at: '2026-10-19T10:00:00.000Z',
    author: { name: '张三', email: 'dev@example.com' },
    push_data: {
      commit_count: 1,
      action: 'updated',
      ref_type: 'branch',
      commit_from: '1111111111111111111111111111111111111111',
      commit_to: '2222222222222222222222222222222222222222',
      ref,
      commit_title: 'fix(order): 支付回调 XCSB-ORDER-000001',
    },
  };
}

function compareResponse(): any {
  return {
    commits: [{
      id: '2222222222222222222222222222222222222222',
      title: 'fix(order): 支付回调 XCSB-ORDER-000001',
      message: '修复支付回调，关联 XCSB-ORDER-000001',
      author_name: '张三',
      author_email: 'dev@example.com',
      committed_date: '2026-10-19T09:59:00.000Z',
    }],
    diffs: [{
      old_path: 'src/order/pay.ts',
      new_path: 'src/order/pay.ts',
      diff: '@@ -1 +1 @@\n-old line\n+new line',
    }],
  };
}

function fetchMock(event: any, options: { compareFails?: boolean } = {}): typeof fetch {
  return (async (input: any) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/events')) return jsonResponse([event]);
    if (url.pathname.endsWith('/repository/compare')) {
      if (options.compareFails) return jsonResponse({ message: 'compare unavailable' }, 400);
      return jsonResponse(compareResponse());
    }
    if (url.pathname.endsWith('/repository/commits')) {
      return jsonResponse([compareResponse().commits[0]]);
    }
    if (url.pathname.endsWith('/diff')) {
      return jsonResponse([{ old_path: 'src/order/pay.ts', new_path: 'src/order/pay.ts', diff: '@@\n+line' }]);
    }
    return jsonResponse({ message: 'not found' }, 404);
  }) as typeof fetch;
}

test('syncRepository：增量写入推送/提交/文件，重复同步幂等', async () => {
  const db = createDatabase();
  seed(db);
  const first = await syncRepository(1, {
    database: createAsyncDatabase(db),
    fetchImpl: fetchMock(pushEvent(42)),
    trigger: 'manual',
    now: new Date('2026-10-19T12:00:00.000Z'),
    lookbackDays: 7,
  });
  assert.equal(first.status, 'success');
  assert.equal(first.pushes_created, 1);
  assert.equal(first.commits_found, 1);
  assert.equal(first.files_found, 1);
  // AI 匹配为后置流程：同步内只落事实并把推送标记为待分析
  assert.equal(first.candidates_created, 0);

  const push = db.prepare(`SELECT * FROM gitlab_pushes`).get() as any;
  assert.equal(push.event_key, 'evt:42');
  assert.equal(push.ref, 'main');
  assert.equal(push.files_complete, 1);
  assert.equal(push.analysis_status, 'pending');
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM gitlab_commits`).get() as any).n, 1);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM gitlab_push_files`).get() as any).n, 1);
  const fileRow = db.prepare(`SELECT diff_excerpt, diff_complete FROM gitlab_push_files`).get() as any;
  assert.match(String(fileRow.diff_excerpt), /\+new line/);
  assert.equal(fileRow.diff_complete, 1);

  const second = await syncRepository(1, {
    database: createAsyncDatabase(db),
    fetchImpl: fetchMock(pushEvent(42)),
    trigger: 'manual',
    now: new Date('2026-10-19T12:05:00.000Z'),
  });
  assert.equal(second.pushes_created, 0);
  assert.equal(second.candidates_created, 0);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM gitlab_pushes`).get() as any).n, 1);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM regression_candidates`).get() as any).n, 0);
});

test('syncRepository：分支白名单过滤非目标分支', async () => {
  const db = createDatabase();
  seed(db);
  const result = await syncRepository(1, {
    database: createAsyncDatabase(db),
    fetchImpl: fetchMock(pushEvent(43, 'feature/order')),
    trigger: 'manual',
    now: new Date('2026-10-19T12:00:00.000Z'),
  });
  assert.equal(result.pushes_created, 0);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM gitlab_pushes`).get() as any).n, 0);
});

test('syncRepository：compare 不可用时回退提交 diff，并标记文件明细不完整', async () => {
  const db = createDatabase();
  seed(db);
  const result = await syncRepository(1, {
    database: createAsyncDatabase(db),
    fetchImpl: fetchMock(pushEvent(44), { compareFails: true }),
    trigger: 'manual',
    now: new Date('2026-10-19T12:00:00.000Z'),
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.pushes_created, 1);
  assert.equal(result.files_found, 1);
  const push = db.prepare(`SELECT * FROM gitlab_pushes`).get() as any;
  assert.equal(push.files_complete, 0);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM gitlab_push_files`).get() as any).n, 1);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM regression_candidates`).get() as any).n, 0);
});
