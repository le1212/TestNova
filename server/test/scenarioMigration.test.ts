import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { automationScenarioDomain } from '../src/db/migrations/083-automation-scenario-domain.js';

/**
 * 迁移 083 数据转换测试：内存库手工搭出旧域最小依赖（projects/cases + 旧表族），
 * 种入资产/版本/绑定/用例级配置后执行迁移，断言场景/版本/链接计数与旧表退役。
 */

function seedLegacyDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY);
    CREATE TABLE users (id INTEGER PRIMARY KEY);
    CREATE TABLE cases (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, deleted_at TEXT);
    CREATE TABLE exec_records (id INTEGER PRIMARY KEY);
    CREATE TABLE automation_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL, name TEXT NOT NULL,
      type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      owner_user_id INTEGER, legacy_key TEXT UNIQUE,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE automation_asset_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL, version_no INTEGER NOT NULL,
      source TEXT NOT NULL, checksum TEXT NOT NULL,
      created_by_user_id INTEGER, created_at TEXT NOT NULL,
      UNIQUE(asset_id, version_no)
    );
    CREATE TABLE case_automation_bindings (
      case_id INTEGER NOT NULL, asset_id INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'main',
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(case_id, asset_id, role)
    );
    CREATE TABLE case_automation_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id INTEGER NOT NULL UNIQUE, type TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, api_case_id INTEGER,
      ui_steps TEXT NOT NULL DEFAULT '[]', script_path TEXT,
      script_source TEXT NOT NULL DEFAULT '', script_language TEXT, script_format TEXT,
      environment TEXT NOT NULL DEFAULT 'test', timeout_ms INTEGER NOT NULL DEFAULT 60000,
      variables TEXT NOT NULL DEFAULT '{}', assertions TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE automation_environments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL, name TEXT NOT NULL, base_url TEXT NOT NULL DEFAULT '',
      variables TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(project_id, name)
    );
    CREATE TABLE automation_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL, round_id INTEGER, trigger_type TEXT NOT NULL DEFAULT 'single',
      status TEXT NOT NULL DEFAULT 'queued', continue_on_failure INTEGER NOT NULL DEFAULT 1,
      total_count INTEGER NOT NULL DEFAULT 0, passed_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0, error_count INTEGER NOT NULL DEFAULT 0,
      started_at TEXT, finished_at TEXT, created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE automation_run_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL, case_id INTEGER NOT NULL,
      asset_id INTEGER, revision_id INTEGER, asset_type TEXT,
      source_snapshot TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'queued',
      result TEXT, duration_ms INTEGER NOT NULL DEFAULT 0, error_message TEXT,
      response_data TEXT NOT NULL DEFAULT '{}', log_text TEXT NOT NULL DEFAULT '',
      artifacts TEXT NOT NULL DEFAULT '[]', started_at TEXT, finished_at TEXT,
      UNIQUE(run_id, case_id)
    );
    CREATE TABLE automation_outcomes (id INTEGER PRIMARY KEY, run_item_id INTEGER);
    CREATE TABLE automation_writeback_decisions (id INTEGER PRIMARY KEY, outcome_id INTEGER);
    CREATE TABLE automation_ci_tokens (id INTEGER PRIMARY KEY, project_id INTEGER);
    CREATE TABLE round_automation_policy (id INTEGER PRIMARY KEY, round_id INTEGER);
    CREATE TABLE automation_run_item_attempts (id INTEGER PRIMARY KEY, run_item_id INTEGER);
    CREATE TABLE automation_artifacts (id INTEGER PRIMARY KEY, attempt_id INTEGER);
    INSERT INTO projects (id) VALUES (9);
    INSERT INTO cases (id, project_id) VALUES (16034, 9), (16069, 9), (16072, 9), (16080, 9);
  `);
  return db;
}

function seedScenarioData(db: Database.Database) {
  const stepsSource = JSON.stringify([{ action: 'goto', value: '/login' }, { action: 'click', selector: '#submit', description: '点击登录' }]);
  const scriptSource = 'export default async function (page, { variables }) { await page.goto(variables.BASE_URL); }';
  const apiSource = JSON.stringify({ steps: [{ name: '健康检查', method: 'GET', url: '{{BASE_URL}}/api/health', headers: [], body: '', body_type: 'none', assertions: [] }] });
  // 资产 1：ui + 步骤 JSON（两版本）→ steps 场景
  db.prepare(`INSERT INTO automation_assets (id, project_id, name, type, status, legacy_key, created_at, updated_at) VALUES (1, 9, 'UI 步骤资产', 'ui', 'active', 'ui_case_config:16034', '2026-08-01', '2026-08-02')`).run();
  db.prepare(`INSERT INTO automation_asset_revisions (asset_id, version_no, source, checksum, created_at) VALUES (1, 1, '[]', 'c1', '2026-08-01')`).run();
  db.prepare(`INSERT INTO automation_asset_revisions (asset_id, version_no, source, checksum, created_at) VALUES (1, 2, ?, 'c2', '2026-08-02')`).run(stepsSource);
  // 资产 2：ui + Playwright 脚本（无 legacy_key）→ script 场景
  db.prepare(`INSERT INTO automation_assets (id, project_id, name, type, status, created_at, updated_at) VALUES (2, 9, 'UI 脚本资产', 'ui', 'active', '2026-08-03', '2026-08-03')`).run();
  db.prepare(`INSERT INTO automation_asset_revisions (asset_id, version_no, source, checksum, created_at) VALUES (2, 1, ?, 'c3', '2026-08-03')`).run(scriptSource);
  // 资产 3：api → api 场景
  db.prepare(`INSERT INTO automation_assets (id, project_id, name, type, status, created_at, updated_at) VALUES (3, 9, '接口资产', 'api', 'retired', '2026-08-04', '2026-08-04')`).run();
  db.prepare(`INSERT INTO automation_asset_revisions (asset_id, version_no, source, checksum, created_at) VALUES (3, 1, ?, 'c4', '2026-08-04')`).run(apiSource);
  // 绑定：资产 1 ↔ 用例 16034（main），资产 2 ↔ 用例 16069（main+setup 两角色 → 降级为一链接）
  db.prepare(`INSERT INTO case_automation_bindings (case_id, asset_id, role) VALUES (16034, 1, 'main'), (16069, 2, 'main'), (16069, 2, 'setup')`).run();
  // 用例级配置 1：已被 022 转成资产 1（legacy_key 查重命中，不重复建场景）
  db.prepare(`INSERT INTO case_automation_configs (case_id, type, ui_steps, script_source) VALUES (16034, 'ui_steps', ?, '')`).run(stepsSource);
  // 用例级配置 2：022 之后新建（ui_script，无对应资产）→ 新场景 + 链接
  db.prepare(`INSERT INTO case_automation_configs (case_id, type, ui_steps, script_source) VALUES (16072, 'ui_script', '[]', ?)`).run(scriptSource);
  // 用例级配置 4：enabled=0（禁用）→ 场景落为归档而不是可执行的 active
  db.prepare(`INSERT INTO case_automation_configs (case_id, type, ui_steps, script_source, enabled) VALUES (16081, 'ui_script', '[]', ?, 0)`).run(scriptSource);
  db.prepare(`INSERT INTO cases (id, project_id) VALUES (16081, 9)`).run();
  // 用例级配置 3：api 型且内容为空（无 api_case 依托，防御跳过）
  db.prepare(`INSERT INTO case_automation_configs (case_id, type, ui_steps, script_source, api_case_id) VALUES (16080, 'api', '[]', '', NULL)`).run();
  // 历史运行事实：1 条 completed + 1 条遗留 queued（迁移后应收敛为 failed）
  db.prepare(`INSERT INTO automation_runs (id, project_id, status, created_by) VALUES (1, 9, 'completed', 'tester')`).run();
  db.prepare(`INSERT INTO automation_run_items (run_id, case_id, asset_id, revision_id, source_snapshot, status, result) VALUES (1, 16034, 1, 2, ?, 'completed', 'passed')`).run(stepsSource);
  db.prepare(`INSERT INTO automation_runs (id, project_id, status, created_by) VALUES (2, 9, 'running', 'tester')`).run();
  db.prepare(`INSERT INTO automation_run_items (run_id, case_id, asset_id, revision_id, source_snapshot, status) VALUES (2, 16069, 2, NULL, '', 'running')`).run();
}

test('migration 083 converts assets, configs and bindings into the scenario domain', () => {
  const db = seedLegacyDb();
  seedScenarioData(db);

  automationScenarioDomain.up(db as any);

  // 场景计数：3 个资产 + 2 个未迁移配置（16072 启用、16081 禁用）= 5；16034 查重命中不新建，16080 api 空内容跳过
  const scenarios = db.prepare(`SELECT id, name, format, status, legacy_ref FROM automation_scenarios ORDER BY id`).all() as Array<{ id: number; name: string; format: string; status: string; legacy_ref: string | null }>;
  assert.equal(scenarios.length, 5);
  assert.deepEqual(scenarios.map((s) => s.format), ['steps', 'script', 'api', 'script', 'script']);
  assert.equal(scenarios[0].legacy_ref, 'asset:ui_case_config:16034');
  assert.equal(scenarios[2].status, 'retired');
  assert.equal(scenarios[3].legacy_ref, 'case_config:2');
  assert.equal(scenarios[3].status, 'active');
  assert.equal(scenarios[4].legacy_ref, 'case_config:3');
  assert.equal(scenarios[4].status, 'retired');

  // 版本计数：资产贡献 4 个（1×2 + 1×1 + 1×1）+ 配置贡献 2 个 = 6
  const revisionCount = (db.prepare(`SELECT COUNT(*) AS n FROM automation_scenario_revisions`).get() as { n: number }).n;
  assert.equal(revisionCount, 6);

  // 链接：16034→资产1场景；16069→资产2场景（双角色合并）；16072/16081→新配置场景；16080 无链接
  const links = db.prepare(`SELECT case_id, scenario_id FROM automation_case_links ORDER BY case_id`).all() as Array<{ case_id: number; scenario_id: number }>;
  assert.deepEqual(links.map((l) => l.case_id), [16034, 16069, 16072, 16081]);

  // 旧表退役：资产/绑定/配置/回写链全删
  const tables = new Set((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((row) => row.name));
  for (const dropped of ['automation_assets', 'automation_asset_revisions', 'case_automation_bindings', 'case_automation_configs', 'automation_outcomes', 'automation_writeback_decisions', 'automation_ci_tokens', 'round_automation_policy', 'automation_run_item_attempts', 'automation_artifacts']) {
    assert.ok(!tables.has(dropped), `${dropped} 应已删除`);
  }

  // 历史运行事实保留且遗留 queued 收敛为 failed；run_items 对旧资产的引用被解除
  assert.ok(tables.has('automation_runs'));
  assert.ok(tables.has('automation_run_items'));
  const staleRun = db.prepare(`SELECT status FROM automation_runs WHERE id = 2`).get() as { status: string };
  assert.equal(staleRun.status, 'failed');
  const staleItem = db.prepare(`SELECT status, asset_id, revision_id FROM automation_run_items WHERE run_id = 2`).get() as { status: string; asset_id: number | null; revision_id: number | null };
  assert.equal(staleItem.status, 'error');
  assert.equal(staleItem.asset_id, null);
  assert.equal(staleItem.revision_id, null);
});

test('migration 083 is idempotent-safe on a fresh database (no legacy rows)', () => {
  const db = seedLegacyDb();
  automationScenarioDomain.up(db as any);
  const scenarios = db.prepare(`SELECT COUNT(*) AS n FROM automation_scenarios`).get() as { n: number };
  assert.equal(scenarios.n, 0);
  const links = db.prepare(`SELECT COUNT(*) AS n FROM automation_case_links`).get() as { n: number };
  assert.equal(links.n, 0);
});

test('migration 083 format sniffing splits ui assets by revision content', () => {
  const db = seedLegacyDb();
  db.prepare(`INSERT INTO automation_assets (id, project_id, name, type, created_at, updated_at) VALUES (7, 9, '脚本形态', 'ui', '2026-08-05', '2026-08-05')`).run();
  db.prepare(`INSERT INTO automation_asset_revisions (asset_id, version_no, source, checksum, created_at) VALUES (7, 1, 'export default async function (page) { }', 'x', '2026-08-05')`).run();
  db.prepare(`INSERT INTO automation_assets (id, project_id, name, type, created_at, updated_at) VALUES (8, 9, '步骤形态', 'ui', '2026-08-06', '2026-08-06')`).run();
  db.prepare(`INSERT INTO automation_asset_revisions (asset_id, version_no, source, checksum, created_at) VALUES (8, 1, '[{"action":"goto","value":"/"}]', 'y', '2026-08-06')`).run();

  automationScenarioDomain.up(db as any);

  const formats = db.prepare(`SELECT name, format FROM automation_scenarios WHERE legacy_ref IS NULL ORDER BY name`).all() as Array<{ name: string; format: string }>;
  assert.deepEqual(formats, [{ name: '步骤形态', format: 'steps' }, { name: '脚本形态', format: 'script' }]);
});
