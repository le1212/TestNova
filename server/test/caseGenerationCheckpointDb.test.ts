/** 批次断点落库：保存后重新加载必须保持模式/点集/目标/用例一致。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-case-checkpoint-db-'));
process.chdir(workDir);

const { createCaseGenerationCheckpoint } = await import('../src/modules/tasks/index.js');

test('批次断点：保存后可重新加载并幂等覆盖', async () => {
  const taskId = 12345;
  const first = await createCaseGenerationCheckpoint(taskId);
  assert.deepEqual(first.entries, []);

  await first.save({
    mode: 'main',
    docKey: 7,
    pointIndexes: [0, 1],
    target: 2,
    cases: [{ title: '用例A' }, { title: '用例B' }] as any,
  });
  await first.save({
    mode: 'refill',
    docKey: null,
    pointIndexes: [2],
    target: 1,
    cases: [{ title: '补生成' }] as any,
  });
  // 同键重复保存必须覆盖而不是追加出两条
  await first.save({
    mode: 'main',
    docKey: 7,
    pointIndexes: [0, 1],
    target: 2,
    cases: [{ title: '用例A2' }, { title: '用例B2' }] as any,
  });

  const reloaded = await createCaseGenerationCheckpoint(taskId);
  assert.equal(reloaded.entries.length, 2);
  const main = reloaded.entries.find((entry) => entry.mode === 'main');
  assert.deepEqual(main?.pointIndexes, [0, 1]);
  assert.equal(main?.docKey, 7);
  assert.deepEqual(main?.cases.map((item: any) => item.title), ['用例A2', '用例B2']);
  const refill = reloaded.entries.find((entry) => entry.mode === 'refill');
  assert.equal(refill?.docKey, null);
  assert.deepEqual(refill?.pointIndexes, [2]);
});
