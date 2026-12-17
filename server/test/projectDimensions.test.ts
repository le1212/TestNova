import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db.js';
import { buildWhere } from '../src/modules/cases/services/filter.js';

test('project dimensions are seeded for every project', () => {
  const projects = db.prepare(`SELECT id FROM projects`).all() as { id: number }[];
  for (const project of projects) {
    const count = (db.prepare(`SELECT COUNT(*) AS n FROM project_endpoints WHERE project_id = ?`).get(project.id) as any).n;
    // 端管理允许删除零引用端（seed 只回填零端项目），「恰好 5 个」不再是有效不变量
    assert.ok(Number(count) >= 1, `project ${project.id} has ${count} endpoints`);
  }
});

test('case dimension filters are scoped and parameterized', () => {
  const result = buildWhere({ endpoint_ids: [1, 2], business_domain_ids: [3] }, 9);
  assert.match(result.sql, /c\.project_id = \?/);
  assert.match(result.sql, /EXISTS \(SELECT 1 FROM case_endpoints fce WHERE fce\.case_id = c\.id AND fce\.endpoint_id IN \(\?,\?\)\)/);
  assert.match(result.sql, /c\.business_domain_id IN \(\?\)/);
  assert.deepEqual(result.params, [9, 1, 2, 3]);
});
