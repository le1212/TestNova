import { createAsyncDatabase } from '../src/db/async.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { AiError } from '../src/ai/client.js';
import {
  coverageAuditSourceHash,
  coverageSegmentHash,
  runCoverageReconciliation,
  segmentRequirementDocument,
  segmentRequirementText,
} from '../src/services/coverageReconciliation.js';

const DOC_TEXT = [
  '支持手机号验证码登录，验证码为 6 位数字。',
  '验证码输入错误时提示格式错误。',
  '订单确认页展示店铺信息。',
  '这条规则没有被任何需求点提取。',
  '## 切图',
  '本批仅一张切图，无法区分初始态与成功态。',
].join('\n');

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE requirements (id INTEGER PRIMARY KEY, project_id INTEGER, name TEXT, version TEXT, raw_content TEXT);
    CREATE TABLE requirement_points (id INTEGER PRIMARY KEY, requirement_id INTEGER, title TEXT, description TEXT, priority TEXT, category TEXT, status TEXT, sort INTEGER);
    CREATE TABLE test_points (id INTEGER PRIMARY KEY, requirement_id INTEGER, project_id INTEGER, requirement_point_id INTEGER,
      title TEXT, category TEXT, priority TEXT, expected TEXT, source_excerpt TEXT, source_ref TEXT, detail TEXT);
    CREATE TABLE cases (id INTEGER PRIMARY KEY, project_id INTEGER, requirement_point_id INTEGER, scenario_id INTEGER,
      deleted_at TEXT, updated_at TEXT, title TEXT, precondition TEXT, steps TEXT, expected TEXT);
    CREATE TABLE case_test_points (case_id INTEGER, test_point_id INTEGER, project_id INTEGER, source TEXT, created_at TEXT,
      PRIMARY KEY (case_id, test_point_id));
    CREATE TABLE requirement_coverage_audits (
      requirement_id INTEGER PRIMARY KEY, project_id INTEGER, source_hash TEXT,
      summary_json TEXT, segments_json TEXT, point_gaps_json TEXT DEFAULT '[]', case_gaps_json TEXT DEFAULT '[]',
      created_by_user_id INTEGER, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE requirement_coverage_dispositions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, requirement_id INTEGER NOT NULL, segment_hash TEXT NOT NULL,
      segment_no INTEGER NOT NULL DEFAULT 0, segment_text TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,
      test_point_id INTEGER, note TEXT, created_by_user_id INTEGER, created_at TEXT, updated_at TEXT,
      UNIQUE(requirement_id, segment_hash)
    );
    INSERT INTO requirement_points (id, requirement_id, title, description, priority, category, status, sort) VALUES
      (101, 25, '验证码登录', '支持手机号验证码登录，验证码为 6 位数字。
验证码输入错误时提示格式错误。', 'P1', '功能', 'confirmed', 1),
      (102, 25, '订单确认', '订单确认页展示店铺信息。', 'P2', '功能', 'confirmed', 2);
    INSERT INTO test_points (id, requirement_id, project_id, requirement_point_id, title, category, priority, expected, source_excerpt, source_ref, detail) VALUES
      (201, 25, 18, 101, '手机号验证码登录-6 位验证码校验', '边界值', 'P1',
       NULL, '支持手机号验证码登录，验证码为 6 位数字', '需求点#101', '方法：输入 6 位验证码；预期：登录成功'),
      (202, 25, 18, 101, '登录失败提示', '异常', 'P2', NULL, NULL, '需求点#101', NULL),
      (203, 25, 18, 101, '登录验证码长度校验', '边界值', 'P2', NULL, NULL, '需求点#101', NULL);
    INSERT INTO cases (id, project_id, requirement_point_id, scenario_id, deleted_at, updated_at, title, precondition, steps, expected) VALUES
      (301, 18, 101, NULL, NULL, '2026-10-30 10:00:00', '手机号验证码登录-6 位验证码校验成功', '', '[]', '登录成功'),
      (302, 18, 101, NULL, NULL, '2026-10-30 10:00:00', '验证码错误提示', '', '[]', '提示格式错误');
    INSERT INTO case_test_points (case_id, test_point_id, project_id, source, created_at) VALUES
      (301, 201, 18, 'ai', '2026-10-30 10:00:00'),
      (302, 202, 18, 'ai', '2026-10-30 10:00:00');
  `);
  db.prepare('INSERT INTO requirements (id, project_id, name, version, raw_content) VALUES (?, ?, ?, ?, ?)')
    .run(25, 18, '私厨点单小程序 需求', 'v1', DOC_TEXT);
  return db;
}

test('原文分段：跳过标题/纯标签，列表步骤不合并，切图章节标记非测试', () => {
  const { segments, truncated } = segmentRequirementDocument([
    '## 登录',
    '**功能描述**：',
    '支持手机号验证码登录，验证码为 6 位数字。',
    '2. 弹层展示可选日期与时间点。；3. 选择某一行时间。',
    '## 切图',
    '本批仅一张切图，无法区分初始态与成功态。',
  ].join('\n'));
  assert.equal(truncated, false);
  assert.deepEqual(segments.map((segment) => segment.text), [
    '支持手机号验证码登录，验证码为 6 位数字。',
    '2. 弹层展示可选日期与时间点。',
    '3. 选择某一行时间。',
    '本批仅一张切图，无法区分初始态与成功态。',
  ]);
  assert.equal(segments[3].nonTestableReason, '切图/画板说明，非可验证需求规则');
  assert.deepEqual(segmentRequirementText('第一段规则内容足够长，应该单独成段。\n第二段规则内容足够长，也应该单独成段。').segments.length, 2);
});

test('覆盖对账：需求点归属 + 测试点直接证据，不再把点内规则武断判成遗漏', async () => {
  const db = createDb();
  const prompts: string[] = [];
  const complete = (async (prompt: string) => {
    prompts.push(prompt);
    return {
      mappings: [
        { segment_no: 4, point_id: 101, verdict: 'covered', reason: '归属验证码登录' },
      ],
    };
  }) as any;

  const result = await runCoverageReconciliation(createAsyncDatabase(db), 18, 25, { complete });
  assert.equal(result.cached, false);
  assert.equal(prompts.length, 1);
  // AI 兜底只给需求点候选，不再平铺测试点
  assert.match(prompts[0], /需求点清单/);
  assert.doesNotMatch(prompts[0], /#201/);

  const byNo = new Map(result.segments.map((segment) => [segment.no, segment]));
  // 条目 1：测试点 source_excerpt 逐字覆盖
  assert.equal(byNo.get(1)?.status, 'covered');
  assert.ok(byNo.get(1)?.point_ids.includes(201));
  assert.equal(byNo.get(1)?.evidence, 'excerpt');
  // 条目 2：归属需求点 101，但没有任何测试点直接引用这条规则 -> 待人工确认，不是 gap
  assert.equal(byNo.get(2)?.status, 'review');
  assert.equal(byNo.get(2)?.evidence, 'point');
  assert.deepEqual(byNo.get(2)?.requirement_point_ids, [101]);
  // 条目 3：需求点 102 还没有测试点 -> 真实缺口
  assert.equal(byNo.get(3)?.status, 'gap');
  assert.match(byNo.get(3)?.reason || '', /还没有测试点/);
  // 条目 4：AI 归属到 101 -> 点内待确认
  assert.equal(byNo.get(4)?.status, 'review');
  assert.deepEqual(byNo.get(4)?.requirement_point_ids, [101]);
  // 条目 5：切图说明 -> 非测试内容
  assert.equal(byNo.get(5)?.status, 'non_testable');

  assert.equal(result.summary.covered, 1);
  assert.equal(result.summary.review, 2);
  assert.equal(result.summary.gaps, 1);
  assert.equal(result.summary.non_testable, 1);
  assert.equal(result.summary.matched_by_evidence, 1);
  assert.equal(result.summary.matched_by_point, 2);
  assert.equal(result.summary.test_points_total, 3);
  assert.equal(result.summary.test_points_with_cases, 2);
  assert.equal(result.summary.test_points_without_cases, 1);
  assert.equal(result.summary.requirement_points_total, 2);
  assert.equal(result.summary.requirement_points_without_test_points, 1);
  // 需求点 102 无测试点；测试点 203 未落用例
  assert.deepEqual(result.point_gaps.map((gap) => gap.requirement_point_id), [102]);
  assert.deepEqual(result.case_gaps.map((gap) => gap.test_point_id), [203]);
  assert.equal(result.summary.algorithm_version, 2);

  // 落库缓存可读
  const row = db.prepare('SELECT source_hash, summary_json, point_gaps_json, case_gaps_json FROM requirement_coverage_audits WHERE requirement_id = 25').get() as any;
  assert.equal(row.source_hash, await coverageAuditSourceHash(createAsyncDatabase(db), 25));
  assert.equal(JSON.parse(row.summary_json).gaps, 1);
  assert.equal(JSON.parse(row.point_gaps_json).length, 1);
  assert.equal(JSON.parse(row.case_gaps_json).length, 1);
});

test('覆盖对账：人工标记非测试内容后重跑，条目转为非测试且不再计入 gap/review', async () => {
  const db = createDb();
  const complete = (async () => ({ mappings: [] })) as any;
  const before = await runCoverageReconciliation(createAsyncDatabase(db), 18, 25, { complete });
  const target = before.segments.find((segment) => segment.status === 'review')!;
  db.prepare(
    `INSERT INTO requirement_coverage_dispositions
       (requirement_id, segment_hash, segment_no, segment_text, status, note)
     VALUES (?, ?, ?, ?, 'ignored', ?)`
  ).run(25, coverageSegmentHash(target.text), target.no, target.text, '人工确认：该条为背景说明');

  const after = await runCoverageReconciliation(createAsyncDatabase(db), 18, 25, { complete });
  const updated = after.segments.find((segment) => segment.no === target.no)!;
  assert.equal(updated.status, 'non_testable');
  assert.equal(updated.evidence, 'disposition');
  assert.match(updated.reason, /人工确认/);
  assert.equal(after.summary.non_testable, before.summary.non_testable + 1);
  assert.equal(after.summary.review, before.summary.review - 1);
});

test('覆盖对账：AI 字段漂移兼容（point_id 字符串/数字键/verdict 缺失）', async () => {
  const db = createDb();
  const complete = (async () => ({
    mappings: [
      { segment_no: 4, requirement_point_id: '#101', verdict: 'covered', reason: '编号字符串' },
      { segment_no: 99, point_id: 101, verdict: 'covered' },
    ],
  })) as any;
  const result = await runCoverageReconciliation(createAsyncDatabase(db), 18, 25, { complete });
  const segment = result.segments.find((item) => item.no === 4)!;
  assert.equal(segment.status, 'review');
  assert.deepEqual(segment.requirement_point_ids, [101]);
});

test('覆盖对账：顶层数字键的漂移形状从 AiError.raw 抢救 non_testable', async () => {
  const db = createDb();
  const complete = (async () => {
    throw new AiError('AI 返回的 JSON 结构不符合约定', { raw: JSON.stringify({ '4': { verdict: '非测试', reason: '背景说明' } }) });
  }) as any;
  const result = await runCoverageReconciliation(createAsyncDatabase(db), 18, 25, { complete });
  const segment = result.segments.find((item) => item.no === 4)!;
  assert.equal(segment.status, 'non_testable');
});

test('覆盖对账：同内容哈希命中缓存，不再调用模型；force 跳过缓存', async () => {
  const db = createDb();
  let calls = 0;
  const complete = (async () => {
    calls += 1;
    return { mappings: [] };
  }) as any;

  const first = await runCoverageReconciliation(createAsyncDatabase(db), 18, 25, { complete });
  assert.equal(first.cached, false);
  assert.equal(calls, 1);
  const second = await runCoverageReconciliation(createAsyncDatabase(db), 18, 25, { complete });
  assert.equal(second.cached, true);
  assert.equal(calls, 1);
  const forced = await runCoverageReconciliation(createAsyncDatabase(db), 18, 25, { complete, force: true });
  assert.equal(forced.cached, false);
  assert.equal(calls, 2);
});

test('覆盖对账：测试点、用例关联或算法版本变化后哈希失效', async () => {
  const db = createDb();
  const before = await coverageAuditSourceHash(createAsyncDatabase(db), 25);
  db.prepare(`UPDATE test_points SET title = '改名后的测试点' WHERE id = 201`).run();
  const afterTitle = await coverageAuditSourceHash(createAsyncDatabase(db), 25);
  assert.notEqual(before, afterTitle);

  db.prepare(`INSERT INTO case_test_points (case_id, test_point_id, project_id, source, created_at) VALUES (302, 203, 18, 'ai', '2026-10-30 11:00:00')`).run();
  const afterLink = await coverageAuditSourceHash(createAsyncDatabase(db), 25);
  assert.notEqual(afterTitle, afterLink);
});

test('覆盖对账：没有已保存测试点时给出明确指引', async () => {
  const db = createDb();
  db.prepare('DELETE FROM test_points WHERE requirement_id = 25').run();
  await assert.rejects(
    () => runCoverageReconciliation(createAsyncDatabase(db), 18, 25, { complete: (async () => ({})) as any }),
    /还没有已保存的测试点/,
  );
});
