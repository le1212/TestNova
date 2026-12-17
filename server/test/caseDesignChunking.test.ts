import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attributeScopedPoint, chunkScopedPoints, splitRequirementForExtraction, type ScopedRequirementPoint,
} from '../src/ai/caseDesign.js';

/**
 * 提取分块不变量：截断治理靠限制单次调用的产出规模（输入体量决定输出体量），
 * 而非加大 max_tokens。全文档路径按字符预算聚合；圈选路径每个需求点独立成块，
 * 让批量提取与单点提取获得完全一致的输出预算、补漏轮与确定归属。
 */

test('全文档提取分块：常规段落按空行边界聚合且单块不超预算', () => {
  const blocks = Array.from({ length: 6 }, (_, i) => `第${i + 1}章：${'需求描述与验收规则。'.repeat(130)}`);
  const input = blocks.join('\n\n');
  const chunks = splitRequirementForExtraction(input);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 3000);
  assert.equal(chunks.join('\n\n').length, input.length);
});

test('全文档提取分块：无空行超长文本按预算硬切片且不丢内容', () => {
  const input = '系统需支持批量导入与权限校验。'.repeat(800);
  const chunks = splitRequirementForExtraction(input);
  assert.ok(chunks.length >= 3);
  for (const chunk of chunks) assert.ok(chunk.length <= 3000);
  assert.equal(chunks.join('').length, input.length);
});

function thinPoint(id: number): ScopedRequirementPoint {
  return { id, title: `登录校验点${id}`, description: '输入正确/错误密码各一次。' };
}

test('圈选提取分块：每个需求点独立成块，批量不再共享输出预算', () => {
  const chunks = chunkScopedPoints(Array.from({ length: 14 }, (_, i) => thinPoint(i + 1)));
  assert.equal(chunks.length, 14);
  for (const chunk of chunks) assert.equal(chunk.length, 1);
  // 顺序保持、单点不跨块
  assert.deepEqual(chunks.flat().map((point) => point.id), Array.from({ length: 14 }, (_, i) => i + 1));
});

test('圈选提取分块：厚描述点同样独立成块', () => {
  const dense = (id: number): ScopedRequirementPoint => ({ id, title: `点${id}`, description: '规'.repeat(2000) });
  const chunks = chunkScopedPoints([dense(1), dense(2), dense(3), dense(4)]);
  assert.deepEqual(chunks.map((chunk) => chunk.length), [1, 1, 1, 1]);
});

test('圈选提取归属：point_id 与 source_ref 中的需求点编号都能识别', () => {
  const chunk: ScopedRequirementPoint[] = [{ id: 3853, title: '会员列表', description: '' }];
  const viaPointId = attributeScopedPoint(
    { point: '会员列表-按昵称搜索-仅展示匹配会员', category: '功能', point_id: 3853 },
    chunk,
  );
  assert.equal(viaPointId?.point_id, 3853);
  // 实测模型会把编号写进 source_ref（如「需求点#3853」）而漏填 point_id
  const viaSourceRef = attributeScopedPoint(
    { point: '会员列表-按昵称搜索-仅展示匹配会员', category: '功能', source_ref: '需求点#3853' },
    chunk,
  );
  assert.equal(viaSourceRef?.point_id, 3853);
  // 越界 id 不被采信：单点块仍然确定归属
  const outOfScope = attributeScopedPoint(
    { point: '会员列表-按昵称搜索-仅展示匹配会员', category: '功能', point_id: 9999 },
    chunk,
  );
  assert.equal(outOfScope?.point_id, 3853);
});
