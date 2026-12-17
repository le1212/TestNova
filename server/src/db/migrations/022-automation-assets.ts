import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

type LegacyApiCase = {
  id: number;
  project_id: number;
  name: string;
  method: string;
  url: string;
  headers: string;
  body: string;
  body_type: string;
};

type LegacyUiConfig = {
  case_id: number;
  project_id: number;
  type: string;
  script_source: string;
  script_path: string | null;
  ui_steps: string;
  environment: string;
  timeout_ms: number;
  variables: string;
  assertions: string;
};

function json(value: unknown, fallback: unknown): unknown {
  try { return JSON.parse(String(value || '')); } catch { return fallback; }
}

function apiSource(row: LegacyApiCase): string {
  return JSON.stringify({
    steps: [{
      name: row.name || '请求',
      method: row.method || 'GET',
      url: row.url || '',
      headers: json(row.headers, []),
      body: row.body || '',
      body_type: row.body_type || 'none',
      assertions: [],
    }],
  });
}

export const automationAssets: Migration = {
  version: 22,
  name: 'add-unified-automation-assets',
  up(db) {
    // 旧资产表族在场景制重构（083）后已退役且不再进基线；全新库跳过本迁移全部动作
    const exists = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='automation_assets'`).get();
    if (!exists) return;
    db.exec(`
      CREATE TABLE IF NOT EXISTS automation_assets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('ui','api')),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','retired')),
        owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        legacy_key TEXT UNIQUE,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_automation_assets_project ON automation_assets(project_id, type, status, updated_at DESC);
      CREATE TABLE IF NOT EXISTS automation_asset_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        asset_id INTEGER NOT NULL REFERENCES automation_assets(id) ON DELETE CASCADE,
        version_no INTEGER NOT NULL,
        source TEXT NOT NULL,
        checksum TEXT NOT NULL,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(asset_id, version_no)
      );
      CREATE INDEX IF NOT EXISTS idx_automation_asset_revisions_asset ON automation_asset_revisions(asset_id, version_no DESC);
      CREATE TABLE IF NOT EXISTS case_automation_bindings (
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        asset_id INTEGER NOT NULL REFERENCES automation_assets(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'main' CHECK(role IN ('main','setup','teardown')),
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        PRIMARY KEY(case_id, asset_id, role)
      );
      CREATE INDEX IF NOT EXISTS idx_case_automation_bindings_case ON case_automation_bindings(case_id, role);
      CREATE INDEX IF NOT EXISTS idx_case_automation_bindings_asset ON case_automation_bindings(asset_id);
    `);
    ensureColumns(db, 'automation_run_items', [
      { name: 'asset_id', definition: 'INTEGER REFERENCES automation_assets(id) ON DELETE SET NULL' },
      { name: 'revision_id', definition: 'INTEGER REFERENCES automation_asset_revisions(id) ON DELETE SET NULL' },
      { name: 'asset_type', definition: 'TEXT' },
      { name: 'source_snapshot', definition: "TEXT NOT NULL DEFAULT ''" },
    ]);

    const insertAsset = db.prepare(`INSERT INTO automation_assets (project_id, name, type, legacy_key, created_at, updated_at) VALUES (?, ?, ?, ?, datetime('now','localtime'), datetime('now','localtime'))`);
    const insertRevision = db.prepare(`INSERT INTO automation_asset_revisions (asset_id, version_no, source, checksum) VALUES (?, 1, ?, ?)`);
    const bind = db.prepare(`INSERT OR IGNORE INTO case_automation_bindings (case_id, asset_id, role) VALUES (?, ?, 'main')`);

    const apiRows = db.prepare(`SELECT * FROM api_cases`).all() as LegacyApiCase[];
    for (const row of apiRows) {
      const key = `api_case:${row.id}`;
      let asset = db.prepare(`SELECT id FROM automation_assets WHERE legacy_key=?`).get(key) as { id: number } | undefined;
      if (!asset) {
        const source = apiSource(row);
        const result = insertAsset.run(row.project_id, row.name || `接口资产 ${row.id}`, 'api', key);
        const assetId = Number((result as { lastInsertRowid?: number }).lastInsertRowid);
        insertRevision.run(assetId, source, `legacy:${key}`);
        asset = { id: assetId };
      }
      const configs = db.prepare(`SELECT case_id FROM case_automation_configs WHERE api_case_id=? AND type='api'`).all(row.id) as Array<{ case_id: number }>;
      configs.forEach((config) => bind.run(config.case_id, asset!.id));
    }

    const uiRows = db.prepare(`
      SELECT a.*, c.project_id FROM case_automation_configs a
      JOIN cases c ON c.id=a.case_id
      WHERE a.enabled=1 AND a.type IN ('ui_steps','ui_script')
    `).all() as LegacyUiConfig[];
    for (const row of uiRows) {
      if (!row.script_source?.trim() && (!row.ui_steps || row.ui_steps === '[]') && row.script_path) continue;
      const key = `ui_case_config:${row.case_id}`;
      let asset = db.prepare(`SELECT id FROM automation_assets WHERE legacy_key=?`).get(key) as { id: number } | undefined;
      if (!asset) {
        const source = row.script_source?.trim() || row.script_path || row.ui_steps || '[]';
        const result = insertAsset.run(row.project_id, `UI 自动化 · 用例 ${row.case_id}`, 'ui', key);
        const assetId = Number((result as { lastInsertRowid?: number }).lastInsertRowid);
        insertRevision.run(assetId, source, `legacy:${key}`);
        asset = { id: assetId };
      }
      bind.run(row.case_id, asset.id);
    }
  },
};
