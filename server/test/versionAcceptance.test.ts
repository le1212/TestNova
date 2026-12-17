import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { fromBuffer } from 'yauzl';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { wrapSyncDatabase } from '../src/db/async.js';
import { computeVersionAcceptance } from '../src/services/versionAcceptance.js';
import { buildVersionReportDocx, gatherReportData } from '../src/services/reportDocx.js';

/** 读取 docx（zip）内指定条目文本，用于断言报告实际渲染口径。 */
function readDocxEntry(buffer: Buffer, entryName: string): Promise<string> {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) {
        reject(error || new Error('无法读取 docx'));
        return;
      }
      zip.on('error', reject);
      zip.on('entry', (entry) => {
        if (entry.fileName !== entryName) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            reject(streamError || new Error('无法读取条目'));
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
          stream.on('error', reject);
        });
      });
      zip.on('end', () => reject(new Error(`docx 缺少条目 ${entryName}`)));
      zip.readEntry();
    });
  });
}

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

/** 验收口径夹具：覆盖跨轮回归、多端部分通过、跳过补齐、删除用例、无端历史记录、适用端漂移与部分端未执行。 */
function seedAcceptance(db: Database.Database): void {
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, '验收项目');
    INSERT INTO project_endpoints (id, project_id, endpoint_key, name, sort) VALUES
      (1, 1, 'ops', '运营端', 0), (2, 1, 'app', '小程序端', 1);
    INSERT INTO versions (id, project_id, name, code) VALUES (1, 1, 'V1.0', 'V1');
    INSERT INTO cases (id, project_id, title, priority, deleted_at) VALUES
      (100, 1, '用例A', 'P0', NULL),
      (101, 1, '用例B', 'P0', NULL),
      (102, 1, '用例C', 'P1', NULL),
      (103, 1, '用例D', 'P0', NULL),
      (104, 1, '用例E', 'P2', NULL),
      (105, 1, '用例F（已删除）', 'P0', '2026-10-01 10:00:00'),
      (106, 1, '用例G', 'P1', NULL),
      (107, 1, '用例H', 'P1', NULL),
      (108, 1, '用例I', 'P1', NULL),
      (109, 1, '用例J', 'P0', NULL);
    INSERT INTO version_cases (version_id, case_id) VALUES
      (1, 100), (1, 101), (1, 102), (1, 103), (1, 104), (1, 105), (1, 106), (1, 107), (1, 108), (1, 109);
    INSERT INTO case_endpoints (case_id, endpoint_id) VALUES
      (100, 1), (101, 1), (102, 2), (103, 1), (103, 2), (105, 1), (106, 2), (107, 1), (108, 1), (108, 2), (109, 1), (109, 2);
    INSERT INTO rounds (id, version_id, name) VALUES (1, 1, '第一轮'), (2, 1, '回归轮');
  `);
  const insert = db.prepare(
    `INSERT INTO exec_records (case_id, version_id, round_id, endpoint_id, result) VALUES (?, 1, ?, ?, ?)`
  );
  insert.run(100, 1, 1, 'passed');
  insert.run(101, 1, 1, 'failed');
  insert.run(101, 2, 1, 'passed');
  insert.run(102, 1, 2, 'skipped');
  insert.run(102, 2, 2, 'passed');
  insert.run(103, 1, 1, 'passed');
  insert.run(103, 1, 2, 'failed');
  insert.run(103, 2, 1, 'passed');
  insert.run(104, null, null, 'passed');
  insert.run(105, 1, 1, 'failed');
  insert.run(106, 1, null, 'passed');
  insert.run(107, 1, 2, 'failed');
  insert.run(108, 2, 1, 'passed');
  insert.run(109, 1, 1, 'passed');
  insert.run(109, 2, 2, 'blocked');
}

test('验收口径：跨轮取用例最新结论，后续回归通过覆盖历史失败', async () => {
  const db = createDatabase();
  seedAcceptance(db);
  const result = await computeVersionAcceptance(wrapSyncDatabase(db), 1);

  assert.equal(result.totalCases, 9, '软删用例不计入验收范围');
  assert.equal(result.executed, 8);
  assert.equal(result.unexecuted, 1, '仅适用端漂移且无有效结论的用例未执行');
  assert.equal(result.passed, 5);
  assert.equal(result.failed, 1, '多端用例在另一端仍失败时整体不通过');
  assert.equal(result.blocked, 1);
  assert.equal(result.skipped, 0, '历史跳过已被后续轮次通过覆盖');
  assert.equal(result.partial, 1);
  assert.equal(result.passRate, 62.5);
  assert.equal(result.executeRate, 88.9);
  db.close();
});

test('验收口径：分端表按当前适用端归属，历史无端记录归入唯一适用端', async () => {
  const db = createDatabase();
  seedAcceptance(db);
  const result = await computeVersionAcceptance(wrapSyncDatabase(db), 1);
  const ops = result.byEndpoint.find((row) => row.endpoint === '运营端');
  const app = result.byEndpoint.find((row) => row.endpoint === '小程序端');
  const unassigned = result.byEndpoint.find((row) => row.endpoint === '不分端');

  assert.deepEqual(ops, {
    endpoint: '运营端', cases: 6, executed: 5, passed: 5, failed: 0, blocked: 0, skipped: 0, passRate: 100,
  });
  assert.deepEqual(app, {
    endpoint: '小程序端', cases: 5, executed: 4, passed: 2, failed: 1, blocked: 1, skipped: 0, passRate: 50,
  });
  assert.deepEqual(unassigned, {
    endpoint: '不分端', cases: 1, executed: 1, passed: 1, failed: 0, blocked: 0, skipped: 0, passRate: 100,
  });
  const failed = result.failedInstances.find((row) => row.caseId === 103);
  assert.ok(failed, '失败实例应列入当前失败项');
  assert.equal(failed?.endpoint, '小程序端');
  db.close();
});

test('报告数据：验收口径与过程累计并存，用例总数排除软删', async () => {
  const db = createDatabase();
  seedAcceptance(db);
  const data = await gatherReportData(wrapSyncDatabase(db), 1);

  assert.equal(data.totalCases, 9);
  assert.equal(data.acceptance.executed, 8);
  assert.equal(data.acceptance.passed, 5);
  assert.equal(data.blocks.length, 2);
  assert.equal(data.overall.executed, 14, '过程累计只按轮次记录累加（无轮次的补录记录不进轮次表）');
  assert.equal(data.unexecuted.length, 1);
  db.close();
});

test('验收口径：无执行记录时通过率为 0、执行率为 0', async () => {
  const db = createDatabase();
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, '空项目');
    INSERT INTO versions (id, project_id, name) VALUES (1, 1, 'V0');
    INSERT INTO cases (id, project_id, title) VALUES (100, 1, '未执行用例');
    INSERT INTO version_cases (version_id, case_id) VALUES (1, 100);
  `);
  const result = await computeVersionAcceptance(wrapSyncDatabase(db), 1);
  assert.equal(result.totalCases, 1);
  assert.equal(result.executed, 0);
  assert.equal(result.unexecuted, 1);
  assert.equal(result.passRate, 0);
  assert.equal(result.executeRate, 0);
  assert.deepEqual(result.byEndpoint, [{ endpoint: '不分端', cases: 1, executed: 0, passed: 0, failed: 0, blocked: 0, skipped: 0, passRate: 0 }]);
  db.close();
});

test('Word 报告：验收结论按跨轮累计口径渲染，不再出现最近一轮表述', async () => {
  const db = createDatabase();
  seedAcceptance(db);
  const buffer = await buildVersionReportDocx(1, { database: wrapSyncDatabase(db), operator: '测试员' });
  assert.equal(buffer.subarray(0, 2).toString('ascii'), 'PK');
  const xml = await readDocxEntry(buffer, 'word/document.xml');
  assert.ok(xml.includes('版本验收口径'), '表 2 应标明版本累计口径');
  assert.ok(xml.includes('验收通过率'), '结论使用验收通过率');
  assert.ok(!xml.includes('最近一轮'), '不得再以最近一轮作为验收口径');
  assert.ok(xml.includes('62.5'), '验收通过率取跨轮最新结论（5/8）');
  assert.ok(xml.includes('未通过'), '分端表包含未通过列');
  db.close();
});

test('Word 报告：附录 C 全量列示各轮失败记录，不因首轮记录过多丢失后续轮次', async () => {
  const db = createDatabase();
  db.exec(`
    INSERT INTO projects (id, name) VALUES (2, '跨轮失败项目');
    INSERT INTO versions (id, project_id, name, code) VALUES (2, 2, 'V2.0', 'V2');
    INSERT INTO rounds (id, version_id, name) VALUES (11, 2, '第一轮'), (12, 2, '第二轮'), (13, 2, '第三轮');
  `);
  const insertCase = db.prepare(`INSERT INTO cases (id, project_id, title, priority) VALUES (?, 2, ?, 'P1')`);
  const insertVersionCase = db.prepare(`INSERT INTO version_cases (version_id, case_id) VALUES (2, ?)`);
  const insertFailure = db.prepare(
    `INSERT INTO exec_records (case_id, version_id, round_id, endpoint_id, result, executed_at)
     VALUES (?, 2, ?, NULL, 'failed', ?)`
  );
  let caseId = 200;
  for (const group of [
    { roundId: 11, count: 120 },
    { roundId: 12, count: 3 },
    { roundId: 13, count: 1 },
  ]) {
    for (let index = 0; index < group.count; index += 1) {
      insertCase.run(caseId, `${group.roundId}轮失败用例${index + 1}`);
      insertVersionCase.run(caseId);
      insertFailure.run(caseId, group.roundId, `2026-11-10 10:${String(index % 60).padStart(2, '0')}:00`);
      caseId += 1;
    }
  }

  const data = await gatherReportData(wrapSyncDatabase(db), 2);
  assert.equal(data.failedRecords.length, 124);
  const buffer = await buildVersionReportDocx(2, { database: wrapSyncDatabase(db), operator: '测试员' });
  const xml = await readDocxEntry(buffer, 'word/document.xml');
  const appendixXml = xml.slice(xml.lastIndexOf('附录 C'));

  assert.ok(appendixXml.includes('第一轮 120 条'), '附录应给出第一轮失败记录数');
  assert.ok(appendixXml.includes('第二轮 3 条'), '附录应给出第二轮失败记录数');
  assert.ok(appendixXml.includes('第三轮 1 条'), '附录应给出第三轮失败记录数');
  assert.equal((appendixXml.match(/<w:tr[ >]/g) || []).length, 125, '附录表应为表头 + 124 条失败记录');
  assert.ok(!appendixXml.includes('前 100 条'), '附录不得再出现全局截断说明');
  db.close();
});
