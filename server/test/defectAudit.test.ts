import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { normalizeDefectEventChanges } from '../src/db/migrations/018-normalize-defect-event-changes.js';
import { buildFieldChanges } from '../src/modules/defects/index.js';

test('defect field changes retain only changed values in before and after', () => {
  const changes = buildFieldChanges(
    { title: '旧标题', priority: 'P2', labels: '["登录"]', snapshot: '{"actual":"旧结果"}' },
    { title: '新标题', priority: 'P2', labels: ['登录', '回归'], snapshot: { actual: '新结果' } },
  );

  assert.deepEqual(changes, {
    before: { title: '旧标题', labels: ['登录'], snapshot: { actual: '旧结果' } },
    after: { title: '新标题', labels: ['登录', '回归'], snapshot: { actual: '新结果' } },
  });
});

test('defect audit migration normalizes historical update payloads', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, '项目')`).run();
  db.prepare(`INSERT INTO defects (id, project_id, defect_no, title) VALUES (1, 1, 'BUG-1', '缺陷')`).run();
  db.prepare(`INSERT INTO defect_events (defect_id, action, before_json, after_json) VALUES (1, 'updated', ?, ?)`)
    .run(JSON.stringify({ title: '旧标题', priority: 'P2', labels: '["登录"]' }), JSON.stringify({ title: '新标题', priority: 'P2', labels: ['登录', '回归'] }));

  normalizeDefectEventChanges.up(db);

  const event = db.prepare(`SELECT before_json, after_json FROM defect_events`).get() as { before_json: string; after_json: string };
  assert.deepEqual(JSON.parse(event.before_json), { title: '旧标题', labels: ['登录'] });
  assert.deepEqual(JSON.parse(event.after_json), { title: '新标题', labels: ['登录', '回归'] });
});
