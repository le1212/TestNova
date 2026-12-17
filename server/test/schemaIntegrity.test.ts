import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { dataIntegrity } from '../src/db/migrations/009-data-integrity.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  return db;
}

test('data integrity migration deduplicates defect links and removes orphan API history', () => {
  const db = createDatabase();
  initializeSchema(db);
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'Project');
    INSERT INTO defects (id, project_id, defect_no, title) VALUES (1, 1, 'D-1', 'Defect');
    INSERT INTO requirements (id, project_id, name) VALUES (1, 1, 'Requirement');
    INSERT INTO defect_requirements (defect_id, requirement_id) VALUES (1, 1);
    INSERT INTO defect_requirements (defect_id, requirement_id) VALUES (1, 1);
    INSERT INTO api_history (project_id, method, url) VALUES (1, 'GET', '/valid');
  `);

  dataIntegrity.up(db);

  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM defect_requirements').get().count, 1);
  assert.throws(
    () => db.prepare('INSERT INTO defect_requirements (defect_id, requirement_id) VALUES (1, 1)').run(),
    /UNIQUE constraint failed/,
  );
  assert.throws(
    () => db.prepare("INSERT INTO api_history (project_id, method, url) VALUES (2, 'GET', '/orphan')").run(),
    /FOREIGN KEY constraint failed/,
  );

  db.prepare('DELETE FROM projects WHERE id = 1').run();
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM api_history').get().count, 0);
});

test('data integrity migration removes orphan API history from the previous schema', () => {
  const db = createDatabase();
  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE api_cases (id INTEGER PRIMARY KEY);
    CREATE TABLE api_history (
      id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL,
      case_id INTEGER REFERENCES api_cases(id) ON DELETE SET NULL,
      name TEXT,
      method TEXT NOT NULL,
      url TEXT NOT NULL,
      status INTEGER,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      response_size INTEGER NOT NULL DEFAULT 0,
      response_preview TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE defect_requirements (
      defect_id INTEGER NOT NULL,
      requirement_id INTEGER,
      requirement_point_id INTEGER
    );
    INSERT INTO projects (id, name) VALUES (1, 'Project');
    INSERT INTO api_history (id, project_id, method, url) VALUES (1, 1, 'GET', '/valid');
    INSERT INTO api_history (id, project_id, method, url) VALUES (2, 2, 'GET', '/orphan');
  `);

  dataIntegrity.up(db);

  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM api_history').get().count, 1);
  assert.equal(db.prepare('SELECT id FROM api_history').get().id, 1);
});
