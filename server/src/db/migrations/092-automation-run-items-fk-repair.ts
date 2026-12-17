import type { Migration } from './types.js';
import { tableColumns } from '../migrationUtils.js';

/**
 * automation_run_items 悬挂外键修复：
 * 033 曾用 ALTER 为存量库追加 asset_id/revision_id，并声明 REFERENCES 指向旧资产表；
 * 083/085 删除旧表族后，这两条外键仍留在表定义里。SQLite 执行级联删除时（清空回收站
 * 或彻底删除用例 → cases ON DELETE CASCADE）会解析该表全部外键并应用 SET NULL，
 * 目标表已不存在即整条语句失败「no such table: main.automation_asset_revisions」。
 * 本迁移按当前基线重建该表（列保留、外键只留 cases/automation_runs），行数据原样迁移。
 */
const LEGACY_ASSET_TABLES = new Set(['automation_assets', 'automation_asset_revisions']);

type ForeignKeyRow = { table: string };

type RebuildColumn = { name: string; fallback: string };

/** 重建后表必须存在的列；缺任意一列说明表已损坏，直接失败而不是静默造出空数据。 */
const REQUIRED_COLUMNS = ['id', 'run_id', 'case_id'];

/** 其余列在旧库可能尚未追加（033 之前的库），缺列时用基线默认值补齐。 */
const OPTIONAL_COLUMNS: RebuildColumn[] = [
  { name: 'asset_id', fallback: 'NULL' },
  { name: 'revision_id', fallback: 'NULL' },
  { name: 'asset_type', fallback: 'NULL' },
  { name: 'source_snapshot', fallback: "''" },
  { name: 'status', fallback: "'queued'" },
  { name: 'result', fallback: 'NULL' },
  { name: 'duration_ms', fallback: '0' },
  { name: 'error_message', fallback: 'NULL' },
  { name: 'response_data', fallback: "'{}'" },
  { name: 'log_text', fallback: "''" },
  { name: 'artifacts', fallback: "'[]'" },
  { name: 'started_at', fallback: 'NULL' },
  { name: 'finished_at', fallback: 'NULL' },
];

export const automationRunItemsForeignKeyRepair: Migration = {
  version: 92,
  name: 'automation-run-items-dangling-fk-repair',
  up(db) {
    const exists = db.prepare(`SELECT 1 AS hit FROM sqlite_master WHERE type='table' AND name='automation_run_items'`).get();
    if (!exists) return;

    const dangling = (db.prepare(`PRAGMA foreign_key_list("automation_run_items")`).all() as ForeignKeyRow[])
      .some((fk) => LEGACY_ASSET_TABLES.has(String(fk.table)));
    if (!dangling) return;

    const existing = tableColumns(db, 'automation_run_items');
    const missing = REQUIRED_COLUMNS.filter((name) => !existing.has(name));
    if (missing.length) {
      throw new Error(`automation_run_items 结构异常：缺少 ${missing.join('/')}，无法重建`);
    }

    // 重建会丢掉表级 sqlite_sequence 记录；先记住旧高水位，避免历史已分配 id 被复用
    const sequenceExists = db.prepare(`SELECT 1 AS hit FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'`).get();
    const previousSeq = sequenceExists
      ? (db.prepare(`SELECT seq FROM sqlite_sequence WHERE name='automation_run_items'`).get() as { seq: number } | undefined)?.seq || 0
      : 0;

    db.exec(`DROP TABLE IF EXISTS "automation_run_items_rebuild"`);
    db.exec(`
      CREATE TABLE "automation_run_items_rebuild" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        asset_id INTEGER,
        revision_id INTEGER,
        asset_type TEXT,
        source_snapshot TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued',
        result TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        response_data TEXT NOT NULL DEFAULT '{}',
        log_text TEXT NOT NULL DEFAULT '',
        artifacts TEXT NOT NULL DEFAULT '[]',
        started_at TEXT,
        finished_at TEXT,
        UNIQUE(run_id, case_id)
      )
    `);
    const columnList = [...REQUIRED_COLUMNS, ...OPTIONAL_COLUMNS.map(({ name }) => name)]
      .map((name) => `"${name}"`)
      .join(', ');
    const selectList = [
      ...REQUIRED_COLUMNS.map((name) => `"${name}"`),
      ...OPTIONAL_COLUMNS.map(({ name, fallback }) => (existing.has(name) ? `"${name}"` : fallback)),
    ].join(', ');
    db.exec(`INSERT INTO "automation_run_items_rebuild" (${columnList}) SELECT ${selectList} FROM "automation_run_items"`);
    db.exec(`DROP TABLE "automation_run_items"`);
    db.exec(`ALTER TABLE "automation_run_items_rebuild" RENAME TO "automation_run_items"`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_automation_items_run ON automation_run_items(run_id, id)`);
    // 033 在升级库与全新库都会建这条索引；重建后补回，避免两条安装路径结构漂移
    db.exec(`CREATE INDEX IF NOT EXISTS idx_automation_items_asset ON automation_run_items(asset_id, id DESC)`);
    if (previousSeq > 0) {
      const bumped = db.prepare(`UPDATE sqlite_sequence SET seq = ? WHERE name = 'automation_run_items' AND seq < ?`)
        .run(previousSeq, previousSeq) as { changes: number };
      if (!bumped.changes) {
        db.prepare(`INSERT INTO sqlite_sequence (name, seq) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = ?)`)
          .run('automation_run_items', previousSeq, 'automation_run_items');
      }
    }
  },
};
