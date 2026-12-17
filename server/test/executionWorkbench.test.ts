import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { executionWorkbench } from '../src/db/migrations/010-execution-workbench.js';

test('execution workbench migration backfills the latest result for each round case', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE rounds (id INTEGER PRIMARY KEY, version_id INTEGER, name TEXT, status TEXT);
    CREATE TABLE cases (id INTEGER PRIMARY KEY);
    CREATE TABLE users (id INTEGER PRIMARY KEY);
    CREATE TABLE defects (id INTEGER PRIMARY KEY);
    CREATE TABLE exec_records (
      id INTEGER PRIMARY KEY,
      round_id INTEGER,
      case_id INTEGER,
      result TEXT,
      execution_mode TEXT,
      executed_at TEXT
    );
    INSERT INTO rounds VALUES (1, 1, '第一轮', 'running');
    INSERT INTO cases VALUES (11);
    INSERT INTO exec_records VALUES (1, 1, 11, 'failed', 'manual', '2026-01-01 10:00:00');
    INSERT INTO exec_records VALUES (2, 1, 11, 'passed', 'manual', '2026-01-01 11:00:00');
  `);

  executionWorkbench.up(db as any);

  const state = db.prepare(`SELECT result, latest_record_id, source FROM round_case_execution WHERE round_id = 1 AND case_id = 11`).get() as any;
  assert.deepEqual(state, { result: 'passed', latest_record_id: 2, source: 'manual' });
  assert.ok(db.prepare(`PRAGMA table_info(rounds)`).all().some((column: any) => column.name === 'close_reason'));
});
