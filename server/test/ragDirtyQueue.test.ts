import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { MYSQL_TRIGGER_STATEMENTS } from '../src/db/mysqlTriggers.js';
import { apiCaseKnowledgeBackfill } from '../src/db/migrations/047-api-case-knowledge-backfill.js';

/**
 * 迁移 044 的知识源脏队列由触发器维护：只标注「哪个源变了」，
 * 真正的重新分块由 rag 的 drainDirtySources 按源完成。
 * 这里锁定触发器的置脏范围，以及删除项目时的外键守卫（漏掉守卫会让删项目直接失败）。
 */
function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

type DirtyRow = { project_id: number; source_type: string; source_id: number };

function dirty(db: Database.Database): DirtyRow[] {
  return db.prepare('SELECT project_id, source_type, source_id FROM ai_chunk_dirty ORDER BY source_type, source_id').all() as DirtyRow[];
}

function seedProject(db: Database.Database): void {
  db.prepare('INSERT INTO projects(id, name) VALUES(1, ?)').run('Project');
  db.prepare('INSERT INTO requirements(id, project_id, name) VALUES(10, 1, ?)').run('Requirement');
  db.prepare('INSERT INTO requirement_points(id, requirement_id, title) VALUES(100, 10, ?)').run('Point');
  db.prepare(
    `INSERT INTO requirement_point_ai_analysis(id, project_id, requirement_id, requirement_point_id, code, content_json, source_hash)
     VALUES(1000, 1, 10, 100, 'C1', '{}', 'hash')`
  ).run();
  db.prepare('INSERT INTO modules(id, project_id, name) VALUES(7, 1, ?)').run('Module');
  db.prepare('INSERT INTO cases(id, project_id, module_id, title) VALUES(50, 1, 7, ?)').run('Case');
  db.prepare(`INSERT INTO api_cases(id, project_id, name, method, url, description) VALUES(300, 1, ?, 'POST', '/v1/login', ?)`)
    .run('登录接口', '测试目的：验证登录');
  db.prepare('DELETE FROM ai_chunk_dirty').run();
}

test('写入业务行会标记对应知识源，无关列更新不标记', () => {
  const db = createDatabase();
  seedProject(db);

  db.prepare('INSERT INTO cases(id, project_id, title) VALUES(51, 1, ?)').run('另一个用例');
  assert.deepEqual(dirty(db), [{ project_id: 1, source_type: 'case', source_id: 51 }]);

  db.prepare('DELETE FROM ai_chunk_dirty').run();
  db.prepare('UPDATE cases SET external_id = ? WHERE id = 50').run('X-1');
  assert.deepEqual(dirty(db), [], 'external_id 不在索引正文里，不应触发重新分块');

  db.prepare('UPDATE cases SET title = ? WHERE id = 50').run('改名');
  assert.deepEqual(dirty(db), [{ project_id: 1, source_type: 'case', source_id: 50 }]);
  db.close();
});

test('模块改名与需求改名会扇出到受影响的源', () => {
  const db = createDatabase();
  seedProject(db);

  db.prepare('UPDATE modules SET name = ? WHERE id = 7').run('新模块名');
  assert.deepEqual(dirty(db), [{ project_id: 1, source_type: 'case', source_id: 50 }]);

  db.prepare('DELETE FROM ai_chunk_dirty').run();
  db.prepare('UPDATE requirements SET name = ? WHERE id = 10').run('新需求名');
  assert.deepEqual(dirty(db), [
    { project_id: 1, source_type: 'requirement', source_id: 10 },
    { project_id: 1, source_type: 'requirement_point', source_id: 100 },
    { project_id: 1, source_type: 'requirement_point_analysis', source_id: 100 },
  ]);
  db.close();
});

test('删除需求前置脏需求点与分析，使残留分块可被清理', () => {
  const db = createDatabase();
  seedProject(db);

  db.prepare('DELETE FROM requirements WHERE id = 10').run();
  assert.deepEqual(dirty(db), [
    { project_id: 1, source_type: 'requirement', source_id: 10 },
    { project_id: 1, source_type: 'requirement_point', source_id: 100 },
    { project_id: 1, source_type: 'requirement_point_analysis', source_id: 100 },
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM requirement_points').get<{ c: number }>().c, 0);
  db.close();
});

test('接口用例只对进入索引正文的列置脏', () => {
  const db = createDatabase();
  seedProject(db);
  const onlyApiCase = () => dirty(db).filter((row) => row.source_type === 'api_case');

  // headers/body/断言/脚本不进索引正文，改它们不该触发重新分块
  db.prepare(`UPDATE api_cases SET body = ?, body_type = 'json', headers = ?, assertions = ?, scripts = ? WHERE id = 300`)
    .run('{"a":1}', '[{"k":"v"}]', '[{"type":"status"}]', '[{"listen":"test"}]');
  assert.deepEqual(onlyApiCase(), []);

  db.prepare('UPDATE api_cases SET folder = ? WHERE id = 300').run('管理端/登录');
  assert.deepEqual(onlyApiCase(), [{ project_id: 1, source_type: 'api_case', source_id: 300 }]);

  db.prepare('DELETE FROM ai_chunk_dirty').run();
  db.prepare('DELETE FROM api_cases WHERE id = 300').run();
  assert.deepEqual(onlyApiCase(), [{ project_id: 1, source_type: 'api_case', source_id: 300 }]);
  db.close();
});

test('存量接口用例由回填迁移投入脏队列且可重跑', () => {
  const db = createDatabase();
  db.prepare('INSERT INTO projects(id, name) VALUES(1, ?)').run('Project');
  db.prepare(`INSERT INTO api_cases(id, project_id, name, url) VALUES(300, 1, ?, ?)`).run('登录接口', '/v1/login');
  db.prepare('DELETE FROM ai_chunk_dirty').run();

  // 触发器只能捕获迁移之后发生的变更，存量行要靠回填迁移补进队列
  apiCaseKnowledgeBackfill.up(db);
  assert.deepEqual(dirty(db), [{ project_id: 1, source_type: 'api_case', source_id: 300 }]);

  apiCaseKnowledgeBackfill.up(db);
  assert.equal(dirty(db).length, 1, '重复执行不应产生重复行');
  db.close();
});

test('删除项目不会被脏队列的外键拦住', () => {
  const db = createDatabase();
  seedProject(db);
  db.prepare(
    `INSERT INTO ai_chunks(project_id, source_type, source_id, source_key, title, content, content_hash)
     VALUES(1, 'case', 50, 'case:50:0', 'Case', 'Case', 'hash')`
  ).run();

  // 级联删除过程中若仍往 ai_chunk_dirty 插入已删项目，会撞 FK 让整个删除失败
  assert.doesNotThrow(() => db.prepare('DELETE FROM projects WHERE id = 1').run());
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_chunk_dirty').get<{ c: number }>().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_chunks').get<{ c: number }>().c, 0);
  db.close();
});

test('MySQL 生成物的级联删除触发器带项目存在守卫（生成器重跑不会丢）', () => {
  // 生成物来自 SQLite 触发器：守卫必须落在迁移里。手改生成物会在下次 generate-mysql-triggers
  // 重跑时被抹掉（本项目真实发生过），所以这里把「守卫必须由生成链产出」锁成断言。
  const guarded = [
    'trg_ai_dirty_case_delete',
    'trg_ai_dirty_module_delete',
    'trg_ai_dirty_analysis_delete',
    'trg_ai_dirty_point_delete',
    'trg_ai_dirty_requirement_delete',
  ];
  for (const name of guarded) {
    const statement = MYSQL_TRIGGER_STATEMENTS.find((sql) => sql.startsWith(`CREATE TRIGGER \`${name}\``));
    assert.ok(statement, `${name} 应存在于 MySQL 触发器生成物`);
    assert.match(statement!, /EXISTS \(SELECT 1 FROM projects/, `${name} 缺少项目存在守卫`);
  }
});
