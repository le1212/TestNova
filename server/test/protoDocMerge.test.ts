/**
 * 原型草稿章节去重与合并落库测试：
 * 1. 标题归一化（序号/标点/空白不参与比较）；
 * 2. 与已有章节的三层匹配（标题精确 / 内容相似 / 标题相似）与「内容未变」判定；
 * 3. 草稿内同标题章节合并（内容去重、画板并集）；
 * 4. 更新只替换直接正文、保留与下级小节，章节重映射覆盖 outline 插入标题的顺延；
 * 5. 换行风格保持与非法目标章节拒绝。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleDocRaw } from '../src/ai/protoDoc.js';
import { normalizeSectionTitle, parseRequirementSections } from '../src/modules/requirements/index.js';
import {
  buildMergedDocument,
  planDraftMerge,
  CONTENT_SIMILARITY_THRESHOLD,
  TITLE_SIMILARITY_THRESHOLD,
} from '../src/modules/prototypes/services/docMerge.js';

const draft = (title: string, content: string, board_ids: number[] = []) => ({ title, content, board_ids });

test('normalizeSectionTitle：去序号、标点、空白与大小写，供章节去重与需求点对齐', () => {
  assert.equal(normalizeSectionTitle('第 5 章 商品详情页'), '商品详情页');
  assert.equal(normalizeSectionTitle('5. 商品详情页'), '商品详情页');
  assert.equal(normalizeSectionTitle('（一）商品详情页'), '商品详情页');
  assert.equal(normalizeSectionTitle('一、商品详情页'), '商品详情页');
  assert.equal(normalizeSectionTitle(' 商品 详情页：'), '商品详情页');
  assert.equal(normalizeSectionTitle('C# 登录'), 'c#登录');
  assert.equal(normalizeSectionTitle('7 天无理由退货'), '7天无理由退货');
});

test('planDraftMerge：归一化标题相等 → 更新原章节（不再重复追加）', () => {
  const existing = '## 商品详情页\n\n旧正文：商品图片、商品名称、销量与会员积分。\n\n## 订单列表\n\n订单正文。';
  const plan = planDraftMerge(existing, [draft('第 5 章 商品详情页', '新正文：商品图片、商品名称、销量、会员积分与规格。')]);
  const section = plan.sections[0];
  assert.equal(section.action, 'update');
  assert.equal(section.reason, 'exact_title');
  assert.equal(section.matched_section_id, 's-1');
  assert.equal(section.matched_title, '商品详情页');
  assert.equal(section.similarity, 1);
  assert.equal(section.unchanged, false);
  assert.equal(plan.summary.update, 1);
  assert.equal(plan.summary.add, 0);
});

test('planDraftMerge：标题与内容都一致 → 跳过（无需写入）', () => {
  const existing = '## 商品详情页\n\n商品图片、商品名称、销量与会员积分。';
  const plan = planDraftMerge(existing, [draft('第 5 章 商品详情页', '商品图片、商品名称、销量与会员积分。')]);
  assert.equal(plan.sections[0].action, 'skip');
  assert.equal(plan.sections[0].unchanged, true);
  assert.equal(plan.summary.unchanged, 1);
});

test('planDraftMerge：标题不同但内容高度相似 → 内容匹配到同一章节', () => {
  const existing = '## 商品详情页\n\n商品图片、商品名称、销量、会员积分、规格、库存、加入购物车按钮。';
  const plan = planDraftMerge(existing, [
    draft('商品信息', '商品图片、商品名称、销量、会员积分、规格、库存、加入购物车按钮；支持分享。'),
  ]);
  const section = plan.sections[0];
  assert.equal(section.action, 'update');
  assert.equal(section.reason, 'content_similarity');
  assert.equal(section.matched_section_id, 's-1');
  assert.ok((section.similarity || 0) >= CONTENT_SIMILARITY_THRESHOLD);
});

test('planDraftMerge：标题相近（商品详情 ↔ 商品详情页）→ 标题相似匹配', () => {
  const existing = '## 商品详情页\n\n这段正文与草稿完全不同：登录、订单、支付、退款与客服入口。';
  const plan = planDraftMerge(existing, [
    draft('商品详情', '另一段完全不同的描述：会员中心、积分兑换、地址管理与消息通知。'),
  ]);
  const section = plan.sections[0];
  assert.equal(section.action, 'update');
  assert.equal(section.reason, 'title_similarity');
  assert.ok((section.similarity || 0) >= TITLE_SIMILARITY_THRESHOLD);
});

test('planDraftMerge：无匹配 → 新增；已消费的已有章节不会被第二个草稿章节重复更新', () => {
  const existing = '## 商品详情页\n\n商品图片、商品名称、销量、会员积分、规格、库存、加入购物车按钮。';
  const plan = planDraftMerge(existing, [
    draft('商品信息', '商品图片、商品名称、销量、会员积分、规格、库存、加入购物车按钮。'),
    draft('商品资料', '商品图片、商品名称、销量、会员积分、规格、库存、加入购物车按钮。'),
  ]);
  assert.equal(plan.sections[0].action, 'update');
  assert.equal(plan.sections[1].action, 'add');
  assert.equal(plan.summary.update, 1);
  assert.equal(plan.summary.add, 1);
});

test('planDraftMerge：草稿内同标题章节合并（内容去重、画板并集），只保留一个章节', () => {
  const plan = planDraftMerge('', [
    draft('商品详情页', '页面状态：已登录展示会员积分。', [11]),
    draft('第 5 章 商品详情页', '页面状态：已登录展示会员积分。', [12]),
    draft('商品详情页', '页面状态：未登录展示普通会员积分。', [12, 13]),
  ]);
  assert.equal(plan.merged.length, 1);
  assert.deepEqual(plan.merged[0].merge_indexes, [1, 2]);
  assert.deepEqual(plan.merged[0].board_ids, [11, 12, 13]);
  assert.match(plan.merged[0].content, /已登录展示会员积分/);
  assert.match(plan.merged[0].content, /未登录展示普通会员积分/);
  // 完全相同的内容块只保留一份
  assert.equal(plan.merged[0].content.match(/已登录展示会员积分/g)?.length, 1);
  const kept = plan.sections.find((section) => section.index === 0)!;
  assert.equal(kept.action, 'add');
  assert.equal(kept.merged_count, 2);
  assert.deepEqual(kept.merged_indexes, [1, 2]);
  assert.equal(plan.sections.find((section) => section.index === 1)!.action, 'skip');
  assert.equal(plan.sections.find((section) => section.index === 1)!.merged_into_index, 0);
});

test('planDraftMerge：新增章节标题与已有章节归一化重名 → 结构化冲突（供前端改为更新）', () => {
  // 已有章节先被「商品信息」按内容匹配消费；随后同标题的草稿章节无法再更新它，只能新增 → 报冲突
  const existing = '## 商品详情页\n\n商品图片、商品名称、销量、会员积分、规格、库存、加入购物车按钮。';
  const plan = planDraftMerge(existing, [
    draft('商品信息', '商品图片、商品名称、销量、会员积分、规格、库存、加入购物车按钮。'),
    draft('第 5 章 商品详情页', '完全不同的内容：登录、订单、支付、退款与客服入口。'),
  ]);
  assert.equal(plan.sections[0].action, 'update');
  assert.equal(plan.sections[1].action, 'add');
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0].index, 1);
  assert.equal(plan.conflicts[0].existing_section_id, 's-1');
});

test('buildMergedDocument：更新只替换直接正文，下级小节保留，章节序号不变', () => {
  const existing = '## 登录页\n\n旧登录正文\n\n### 登录-校验态\n\n校验正文\n\n## 订单列表\n\n旧订单正文';
  const built = buildMergedDocument(existing, [{ old_section_id: 's-1', title: '登录页', content: '新登录正文', board_ids: [] }], []);
  assert.match(built.text, /## 登录页\n\n新登录正文\n\n### 登录-校验态\n\n校验正文/);
  assert.match(built.text, /## 订单列表\n\n旧订单正文/);
  assert.equal(built.text.includes('旧登录正文'), false);
  assert.deepEqual(built.written, [{ kind: 'update', old_section_id: 's-1', section_id: 's-1', title: '登录页', level: 2 }]);
  assert.deepEqual(built.remapped, []);
});

test('buildMergedDocument：更新章节可同时改名，标题行在原位置替换', () => {
  const existing = '## 登录页\n\n旧正文\n\n## 订单列表\n\n订单正文';
  const built = buildMergedDocument(existing, [{ old_section_id: 's-2', title: '订单记录', content: '新订单正文', board_ids: [] }], []);
  assert.match(built.text, /## 登录页\n\n旧正文\n\n## 订单记录\n\n新订单正文/);
  assert.equal(built.written[0].section_id, 's-2');
  const sections = parseRequirementSections(built.text).sections;
  assert.deepEqual(sections.map((section) => section.title), ['登录页', '订单记录']);
});

test('buildMergedDocument：新增章节追加到文末，与已有内容以空行分隔', () => {
  const existing = '## 登录页\n\n登录正文\n';
  const built = buildMergedDocument(existing, [], [{ title: '订单列表', content: '订单正文', board_ids: [] }]);
  assert.match(built.text, /## 登录页\n\n登录正文\n\n## 订单列表\n\n订单正文\n$/);
  assert.equal(built.written[0].kind, 'append');
  assert.equal(built.written[0].section_id, 's-2');
});

test('buildMergedDocument：outline 在更新正文里插入标题时，后续章节 id 顺延并给出重映射', () => {
  const existing = '## 登录页\n\n旧正文\n\n## 订单列表\n\n旧订单正文';
  const built = buildMergedDocument(
    existing,
    [{ old_section_id: 's-1', title: '登录页', content: '独立短标题\n\n后续正文内容。', board_ids: [] }],
    []
  );
  assert.match(built.text, /## 独立短标题/);
  assert.equal(built.written[0].section_id, 's-1');
  assert.deepEqual(built.remapped, [{ from: 's-2', to: 's-3' }]);
});

test('buildMergedDocument：CRLF 原文保持 CRLF，不混入 LF', () => {
  const existing = '## 登录页\r\n\r\n旧正文\r\n';
  const built = buildMergedDocument(existing, [{ old_section_id: 's-1', title: '登录页', content: '新正文', board_ids: [] }], []);
  assert.equal(built.text.includes('\r\n'), true);
  assert.equal(/[^\r]\n/.test(built.text), false);
  assert.match(built.text, /## 登录页\r\n\r\n新正文/);
});

test('buildMergedDocument：目标章节不存在或重复更新直接拒绝（路由层前置校验兜住用户输入）', () => {
  assert.throws(
    () => buildMergedDocument('## 登录页\n\n正文', [{ old_section_id: 's-9', title: '不存在', content: 'x', board_ids: [] }], []),
    /要更新的章节不存在/
  );
  assert.throws(
    () => buildMergedDocument('## 登录页\n\n正文', [
      { old_section_id: 's-1', title: '登录页', content: 'a', board_ids: [] },
      { old_section_id: 's-1', title: '登录页', content: 'b', board_ids: [] },
    ], []),
    /同一章节被重复更新/
  );
});

test('assembleDocRaw 与 buildMergedDocument 口径一致：每章一个标题，正文不携带标题行', () => {
  const raw = assembleDocRaw([{ title: '登录页', content: '功能描述：正文\n## 违规标题' }]);
  assert.equal(raw.split('\n').filter((line) => /^#{1,6}\s+\S/.test(line)).length, 1);
  const built = buildMergedDocument('', [], [{ title: '登录页', content: '功能描述：正文\n## 违规标题', board_ids: [] }]);
  assert.equal(built.text.split('\n').filter((line) => /^#{1,6}\s+\S/.test(line)).length, 1);
});
