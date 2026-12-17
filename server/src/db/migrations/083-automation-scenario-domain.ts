import { createHash } from 'node:crypto';
import type { Migration } from './types.js';

/**
 * 自动化测试重构：以场景为中心的新域新表，旧「资产制/用例级配置/轮次回写链」退役。
 *
 * 数据转换口径（以真实库数据画像为依据）：
 * - automation_assets（ui/api 双形态）→ automation_scenarios（steps/script/api 三格式）；
 *   ui 资产按 revision source 嗅探分流：JSON 步骤数组 → steps，否则 script。
 * - case_automation_configs 是 022 迁移之前真正被执行过的链路：022 已把当时的数据
 *   以 legacy_key（'ui_case_config:{case_id}' / 'api_case:{id}'）转成资产，这里按同键
 *   查重，只补 022 之后新建/未迁移的配置，legacy_ref 同键溯源。
 * - 版本历史全量逐条拷贝（保留 version_no 与作者），绑定降级为无角色软链接。
 * - 空表（0 行）直接 DROP：outcomes/decisions/ci_tokens/round_policy/attempts/artifacts。
 * - automation_runs/automation_run_items 为历史事实且被 exec_records FK 引用，原地保留，
 *   遗留 queued/running 落为 failed 终态。
 * 旧表不 RENAME：全新表名避免与「新装库先跑 schema.ts 再跑迁移」的启动顺序冲突。
 */
export const automationScenarioDomain: Migration = {
  version: 83,
  name: 'automation-scenario-domain',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS automation_scenarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        format TEXT NOT NULL CHECK(format IN ('steps','script','api')),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','retired')),
        owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        timeout_ms INTEGER NOT NULL DEFAULT 60000,
        legacy_ref TEXT UNIQUE,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_automation_scenarios_project ON automation_scenarios(project_id, format, status, updated_at DESC);
      CREATE TABLE IF NOT EXISTS automation_scenario_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scenario_id INTEGER NOT NULL REFERENCES automation_scenarios(id) ON DELETE CASCADE,
        version_no INTEGER NOT NULL,
        source TEXT NOT NULL,
        checksum TEXT NOT NULL,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(scenario_id, version_no)
      );
      CREATE INDEX IF NOT EXISTS idx_automation_scenario_revisions_scenario ON automation_scenario_revisions(scenario_id, version_no DESC);
      CREATE TABLE IF NOT EXISTS automation_case_links (
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        scenario_id INTEGER NOT NULL REFERENCES automation_scenarios(id) ON DELETE CASCADE,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        PRIMARY KEY(case_id, scenario_id)
      );
      CREATE INDEX IF NOT EXISTS idx_automation_case_links_scenario ON automation_case_links(scenario_id);
      CREATE TABLE IF NOT EXISTS automation_scenario_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        trigger_type TEXT NOT NULL DEFAULT 'single' CHECK(trigger_type IN ('single','batch')),
        status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed','cancelled')),
        continue_on_failure INTEGER NOT NULL DEFAULT 1,
        environment_name TEXT NOT NULL DEFAULT '',
        total_count INTEGER NOT NULL DEFAULT 0,
        passed_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        error_count INTEGER NOT NULL DEFAULT 0,
        started_at TEXT,
        finished_at TEXT,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_automation_scenario_runs_project ON automation_scenario_runs(project_id, id DESC);
      CREATE TABLE IF NOT EXISTS automation_scenario_run_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES automation_scenario_runs(id) ON DELETE CASCADE,
        scenario_id INTEGER REFERENCES automation_scenarios(id) ON DELETE SET NULL,
        revision_id INTEGER REFERENCES automation_scenario_revisions(id) ON DELETE SET NULL,
        format TEXT,
        source_snapshot TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued',
        result TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        log_text TEXT NOT NULL DEFAULT '',
        artifacts TEXT NOT NULL DEFAULT '[]',
        started_at TEXT,
        finished_at TEXT,
        UNIQUE(run_id, scenario_id)
      );
      CREATE INDEX IF NOT EXISTS idx_automation_scenario_items_run ON automation_scenario_run_items(run_id, id);
      CREATE INDEX IF NOT EXISTS idx_automation_scenario_items_scenario ON automation_scenario_run_items(scenario_id, id DESC);
      CREATE TABLE IF NOT EXISTS automation_scenario_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_item_id INTEGER NOT NULL REFERENCES automation_scenario_run_items(id) ON DELETE CASCADE,
        attempt_no INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'running',
        result TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        log_text TEXT NOT NULL DEFAULT '',
        started_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_automation_scenario_attempts_item ON automation_scenario_attempts(run_item_id, attempt_no);
      CREATE TABLE IF NOT EXISTS automation_scenario_artifacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        attempt_id INTEGER NOT NULL REFERENCES automation_scenario_attempts(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('screenshot','trace')),
        stored_name TEXT NOT NULL,
        filename TEXT,
        mime TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_automation_scenario_artifacts_attempt ON automation_scenario_artifacts(attempt_id);
    `);

    // —— 数据转换：automation_assets（含全部 revisions）→ scenarios ——

    /** ui 资产 revision source 嗅探：JSON 步骤数组（每项含 action 字符串）→ steps，否则 script。 */
    const sniffUiFormat = (source: string): 'steps' | 'script' => {
      try {
        const parsed = JSON.parse(String(source || '').trim());
        if (Array.isArray(parsed) && parsed.length && parsed.every((step) => step && typeof step === 'object' && !Array.isArray(step) && typeof (step as Record<string, unknown>).action === 'string')) {
          return 'steps';
        }
      } catch { /* 非 JSON 即脚本 */ }
      return 'script';
    };

    // 旧资产表族已不再进 schema 基线（全新库不存在），数据转换段整体走「表存在」守卫
    const legacyAssetsExist = Boolean(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='automation_assets'`).get());

    const insertScenario = db.prepare(`INSERT INTO automation_scenarios (project_id, name, format, status, owner_user_id, timeout_ms, legacy_ref, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertScenarioRevision = db.prepare(`INSERT INTO automation_scenario_revisions (scenario_id, version_no, source, checksum, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
    const linkScenario = db.prepare(`INSERT OR IGNORE INTO automation_case_links (case_id, scenario_id, created_by_user_id) VALUES (?, ?, NULL)`);
    const scenarioByLegacyRef = db.prepare(`SELECT id FROM automation_scenarios WHERE legacy_ref=?`);

    const assetRows = legacyAssetsExist
      ? db.prepare(`SELECT id, project_id, name, type, status, owner_user_id, created_at, updated_at, legacy_key FROM automation_assets ORDER BY id`).all() as Array<{
        id: number; project_id: number; name: string; type: string; status: string;
        owner_user_id: number | null; created_at: string; updated_at: string; legacy_key: string | null;
      }>
      : [];
    const assetIdMap = new Map<number, number>();
    for (const asset of assetRows) {
      const revisions = db.prepare(`SELECT version_no, source, checksum, created_by_user_id, created_at FROM automation_asset_revisions WHERE asset_id=? ORDER BY version_no`).all(asset.id) as Array<{
        version_no: number; source: string; checksum: string; created_by_user_id: number | null; created_at: string;
      }>;
      // format 嗅探依据最新版本内容（展示与执行都以最新版本为准）
      const latestSource = revisions.length ? revisions[revisions.length - 1].source : '';
      const format = asset.type === 'api' ? 'api' : sniffUiFormat(latestSource);
      const result = insertScenario.run(asset.project_id, asset.name, format, asset.status, asset.owner_user_id, 60000, asset.legacy_key ? `asset:${asset.legacy_key}` : null, asset.created_at, asset.updated_at);
      const scenarioId = Number((result as { lastInsertRowid?: number }).lastInsertRowid);
      assetIdMap.set(asset.id, scenarioId);
      for (const revision of revisions) insertScenarioRevision.run(scenarioId, revision.version_no, revision.source, revision.checksum, revision.created_by_user_id, revision.created_at);
    }

    // —— 数据转换：case_automation_configs（022 之后新建/未迁移的）→ scenarios + case links ——

    const legacyConfigsExist = Boolean(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='case_automation_configs'`).get());
    const configRows = legacyConfigsExist
      ? db.prepare(`
          SELECT a.id, a.case_id, a.type, a.api_case_id, a.script_source, a.ui_steps, a.timeout_ms, a.enabled, c.project_id
          FROM case_automation_configs a JOIN cases c ON c.id=a.case_id ORDER BY a.id
        `).all() as Array<{
          id: number; case_id: number; type: string; api_case_id: number | null;
          script_source: string | null; ui_steps: string; timeout_ms: number; enabled: number; project_id: number;
        }>
      : [];
    let scenariosFromConfigs = 0;
    for (const config of configRows) {
      // 022 已把当时的配置转成资产：ui 配置键 'ui_case_config:{case_id}'，api 配置键 'api_case:{id}'
      const dedupeKey = config.type === 'api' && config.api_case_id
        ? `asset:api_case:${config.api_case_id}`
        : `asset:ui_case_config:${config.case_id}`;
      const existing = scenarioByLegacyRef.get(dedupeKey) as { id: number } | undefined;
      if (existing) {
        linkScenario.run(config.case_id, existing.id);
        continue;
      }
      // api 配置的可执行内容在 api_cases 表；未迁入资产的 api 配置在真实库中不存在（022 全量转），跳过防御即可
      if (config.type === 'api') continue;
      const source = config.type === 'ui_script'
        ? String(config.script_source || '').trim()
        : JSON.stringify(safeParseArray(config.ui_steps), null, 2);
      if (!source) continue;
      const format = config.type === 'ui_script' ? 'script' : 'steps';
      const checksum = createHash('sha256').update(source).digest('hex');
      const createdAt = String((db.prepare(`SELECT datetime('now','localtime') AS t`).get() as { t: string }).t);
      // enabled=0 的配置本来就不参与执行，转成场景时同步落为归档，不得悄悄变成可执行的 active
      const status = config.enabled === 0 ? 'retired' : 'active';
      const scenarioResult = insertScenario.run(config.project_id, `UI 自动化 · 用例 ${config.case_id}`, format, status, null, config.timeout_ms || 60000, `case_config:${config.id}`, createdAt, createdAt);
      const scenarioId = Number((scenarioResult as { lastInsertRowid?: number }).lastInsertRowid);
      insertScenarioRevision.run(scenarioId, 1, source, checksum, null, createdAt);
      linkScenario.run(config.case_id, scenarioId);
      scenariosFromConfigs++;
    }

    // —— 数据转换：case_automation_bindings → automation_case_links（角色语义退役，降级软链接）——

    const bindings = legacyAssetsExist
      ? db.prepare(`SELECT case_id, asset_id FROM case_automation_bindings ORDER BY case_id, asset_id`).all() as Array<{ case_id: number; asset_id: number }>
      : [];
    for (const binding of bindings) {
      const scenarioId = assetIdMap.get(binding.asset_id);
      if (scenarioId) linkScenario.run(binding.case_id, scenarioId);
    }

    // —— 转换校验：场景数/版本数与源数据一致，不一致即抛错回滚（迁移执行在事务内）——

    const expectedRevisions = legacyAssetsExist
      ? db.prepare(`SELECT COUNT(*) AS n FROM automation_asset_revisions`).get() as { n: number }
      : { n: 0 };
    const scenarioCount = db.prepare(`SELECT COUNT(*) AS n FROM automation_scenarios`).get() as { n: number };
    const revisionCount = db.prepare(`SELECT COUNT(*) AS n FROM automation_scenario_revisions`).get() as { n: number };
    if (Number(scenarioCount.n) !== assetRows.length + scenariosFromConfigs) {
      throw new Error(`场景转换校验失败：期望 ${assetRows.length + scenariosFromConfigs} 个，实际 ${scenarioCount.n} 个`);
    }
    if (Number(revisionCount.n) < Number(expectedRevisions.n)) {
      throw new Error(`版本转换校验失败：期望至少 ${expectedRevisions.n} 个，实际 ${revisionCount.n} 个`);
    }

    // —— 旧表退役 ——

    // 防御性解除 run_items 对即将删除的 revisions/assets 的引用（真实库中本就全为 NULL，幂等兜底）
    db.prepare(`UPDATE automation_run_items SET revision_id=NULL, asset_id=NULL WHERE revision_id IS NOT NULL OR asset_id IS NOT NULL`).run();
    // 遗留 queued/running 落为 failed 终态（旧域队列不再消费）
    db.prepare(`UPDATE automation_run_items SET status='error', error_message='功能重构退役，运行已中止', finished_at=datetime('now','localtime') WHERE status IN ('queued','running')`).run();
    db.prepare(`UPDATE automation_runs SET status='failed', finished_at=datetime('now','localtime') WHERE status IN ('queued','running')`).run();
    // 子表先删（FK 顺序防御）：决策链引用 outcomes，attempts/artifacts 已确认为空表
    db.exec(`
      DROP TABLE IF EXISTS automation_writeback_decisions;
      DROP TABLE IF EXISTS automation_outcomes;
      DROP TABLE IF EXISTS automation_ci_tokens;
      DROP TABLE IF EXISTS round_automation_policy;
      DROP TABLE IF EXISTS automation_run_item_attempts;
      DROP TABLE IF EXISTS automation_artifacts;
      DROP TABLE IF EXISTS case_automation_bindings;
      DROP TABLE IF EXISTS case_automation_configs;
      DROP TABLE IF EXISTS automation_asset_revisions;
      DROP TABLE IF EXISTS automation_assets;
    `);
  },
};

function safeParseArray(value: string): unknown[] {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
