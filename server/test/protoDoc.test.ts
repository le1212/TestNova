/**
 * 原型撰写需求文档草稿测试（批次四）：LLM 全 mock 注入；测试在临时 cwd 下动态导入模块，
 * 让 src/db 的建库落在临时目录，绝不触碰真实 data/tcm.db。
 * 重点锁定：章节清洗不变量（一节一标题）、组装原文与 s-N 顺序、批次并发与失败汇总。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-proto-doc-'));
process.chdir(workDir);

const { draftRequirementFromBoards, assembleDocRaw, BOARDS_PER_BATCH, MAX_BOARDS_PER_DOC_TASK } = await import('../src/ai/protoDoc.js');
const { applyRequirementOutline } = await import('../src/modules/requirements/index.js');
const { derivePointsFromProtoRaw } = await import('../src/services/requirements/protoPoints.js');
const { locateSectionIds, sanitizeSectionContent } = await import('../src/modules/requirements/index.js');
const { setSetting } = await import('../src/db/index.js');

setSetting('ai.api_key', 'test-key');
setSetting('ai.base_url', 'https://ai.test/v1');
setSetting('ai.model', 'test-model');

const DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function board(index: number) {
  return { id: index, name: `画板${index}`, imageDataUrl: DATA_URL };
}

function installFetchMock(handler: (prompt: string, batchBoardNames: string[]) => unknown): void {
  (globalThis as any).__origFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string | URL, init?: any): Promise<Response> => {
    const body = JSON.parse(init?.body || '{}') as { messages: Array<{ role: string; content: unknown }> };
    const userPart = body.messages.find((m) => m.role === 'user');
    // 视觉消息 content 是分片数组：取 text 分片拼成提示词（与真实 wire 形态一致）
    const content = userPart?.content;
    const prompt = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((p: any) => p?.type === 'text').map((p: any) => p.text).join('\n') : '';
    // 从提示词里提取本批画板名（「1. 画板N」行）
    const names = [...prompt.matchAll(/^\d+\. (画板\d+)$/gm)].map((m) => m[1]);
    const payload = handler(prompt, names);
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(payload) }, finish_reason: 'stop' }] }), { status: 200 });
  }) as typeof fetch;
}

function uninstallFetchMock(): void {
  const orig = (globalThis as any).__origFetch as typeof fetch | undefined;
  if (orig) globalThis.fetch = orig;
  delete (globalThis as any).__origFetch;
}

test('sanitizeSectionContent 剥「# + 空格」标题行保文字；无空格 # 行不剥（两口径都不算章节）', () => {
  assert.equal(sanitizeSectionContent('## 小节\n正文'), '小节\n正文');
  assert.equal(sanitizeSectionContent('### 深层\nx'), '深层\nx');
  assert.equal(sanitizeSectionContent('正常行\n## 标题行'), '正常行\n标题行');
  // `###深层` 无空格：阅读器 HEADING_RE 不算章节、outline 按保留前缀跳过，剥掉反而可能被
  // outline 判成独立短标题再插回标题——所以原样保留
  assert.equal(sanitizeSectionContent('###深层\nx'), '###深层\nx');
  assert.equal(sanitizeSectionContent('  # 空格标题 '), '空格标题');
});

test('assembleDocRaw + outline + locateSectionIds：正文短行被 outline 插标题时 s-N 仍正确定位', () => {
  const raw = assembleDocRaw([
    { title: '登录页', content: '正文 A\n## 违规标题\n更多' },
    { title: '订单列表', content: '正文 B' },
  ]);
  // 组装后我们自己的标题行恰好两个（正文里的违规标题已被清洗）
  const rawHeadings = raw.split('\n').filter((line: string) => /^(#{1,6})\s+\S/.test(line));
  assert.deepEqual(rawHeadings, ['## 登录页', '## 订单列表']);
  // outline 对「标题后紧跟的短独立行」会插标题（正文 A 违规标题 更多 —— 正文 A 被判独立短标题）：
  // 这是全系统统一的整理语义，因此 s-N 必须在整理后文本上定位而非按位置硬编码
  const outline = applyRequirementOutline(raw);
  const ids = locateSectionIds(outline.text, ['登录页', '订单列表']);
  const outlineHeadings = outline.text.split('\n').filter((line: string) => /^(#{1,6})\s+\S/.test(line));
  assert.equal(outlineHeadings.filter((line: string) => line === '## 登录页' || line === '## 订单列表').length, 2);
  assert.equal(ids[0], 's-1', '登录页是第一个标题');
  assert.equal(ids[1], `s-${outlineHeadings.indexOf('## 订单列表') + 1}`, '订单列表按真实标题序定位（中间可能被插入标题）');
  // 无干扰场景（正文首行以冒号引导，不会被判成标题）：s-N 严格等于章节顺序
  const cleanRaw = assembleDocRaw([
    { title: '登录页', content: '功能描述：如下。' },
    { title: '订单列表', content: '功能描述：如下。' },
  ]);
  const cleanIds = locateSectionIds(applyRequirementOutline(cleanRaw).text, ['登录页', '订单列表']);
  assert.deepEqual(cleanIds, ['s-1', 's-2']);
  // 找不到的标题返回 null（确认接口跳过该章绑定）
  assert.deepEqual(locateSectionIds(cleanRaw, ['登录页', '不存在']), ['s-1', null]);
});

test('draftRequirementFromBoards：分批调用、board_index 映射、失败批汇总', async () => {
  const prompts: string[] = [];
  installFetchMock((_prompt, names) => {
    prompts.push(names.join(','));
    if (names.includes('画板14')) {
      // 第 2 批失败形态：返回空章节
      return { sections: [] };
    }
    return {
      sections: [
        { title: '登录页', content: '描述…', board_index: [1] },
        { title: '订单列表', content: '描述…\n## 违规', board_index: [99, 2] },
      ],
    };
  });
  try {
    const boards = [board(11), board(12), board(13), board(14)];
    assert.equal(boards.length, BOARDS_PER_BATCH + 1, '4 板 = 2 批（3+1）');
    const draft = await draftRequirementFromBoards(1, boards);
    assert.equal(prompts.length, 2, '两批各一次调用');
    assert.deepEqual(prompts[0].split(','), ['画板11', '画板12', '画板13']);
    assert.deepEqual(prompts[1].split(','), ['画板14']);
    // 第 2 批（画板14）mock 为空章节失败：只有第 1 批的 2 个章节进结果
    assert.equal(draft.sections.length, 2);
    assert.deepEqual(draft.sections[0].board_ids, [11]);
    // 非法序号 99 被丢弃，合法 2 → 画板12；违规标题行被清洗
    assert.deepEqual(draft.sections[1].board_ids, [12]);
    assert.equal(draft.sections[1].content.includes('#'), false);
    assert.equal(draft.failures.length, 1, '空章节批次进 failures');
    assert.match(draft.failures[0], /第 2\/2 批/);
  } finally {
    uninstallFetchMock();
  }
});

test('draftRequirementFromBoards：全部失败抛错；空画板直接拒绝', async () => {
  installFetchMock(() => ({ sections: [] }));
  try {
    await assert.rejects(() => draftRequirementFromBoards(1, [board(1)]), /未能从画板生成需求草稿/);
  } finally {
    uninstallFetchMock();
  }
  await assert.rejects(() => draftRequirementFromBoards(1, []), /没有可用的画板/);
  assert.equal(MAX_BOARDS_PER_DOC_TASK, 60, '单任务画板上限 60');
});

test('全部成功时 failures 为空数组（成功通知不携带失败尾巴）', async () => {
  installFetchMock(() => ({ sections: [{ title: '首页', content: 'x', board_index: [1] }] }));
  try {
    const draft = await draftRequirementFromBoards(1, [board(21)]);
    assert.equal(draft.failures.length, 0);
    assert.equal(draft.sections[0].board_ids[0], 21);
  } finally {
    uninstallFetchMock();
    // 不删 workDir：模块级 db 连接仍打开（与其他测试同惯例），Windows 下删目录会 EPERM
  }
});

test('追加模式映射：已有原文（含正文插入标题）之上追加章节，s-N 绝对序续编且不误锚旧章节', () => {
  // 既有文档：2 个章节，章节间正文有 outline 启发式插入的额外标题（复现批次四的真实形态）
  const existingRaw = '## 登录页\n\n登录正文\n\n登录校验\n\n## 订单列表\n\n订单正文';
  const newSections = [
    { title: '商品管理', content: '商品正文' },
    { title: '订单详情-待支付', content: '详情正文' },
  ];
  const appendedRaw = assembleDocRaw(newSections);
  const combined = applyRequirementOutline(`${existingRaw.replace(/\s+$/, '')}\n\n${appendedRaw}`).text;
  // 与既有章节同名被拒（路由守卫），此处标题全为新，定位必须落在新章节上
  const ids = locateSectionIds(combined, newSections.map((s) => s.title));
  const headingLines = combined.split('\n').filter((line: string) => /^(#{1,6})\s+/.test(line));
  assert.equal(headingLines.indexOf('## 商品管理'), headingLines.length - 2, '新章节在文档末尾');
  assert.deepEqual(ids, [`s-${headingLines.length - 1}`, `s-${headingLines.length}`], 's-N 从既有标题数之后续编');
  assert.notEqual(ids[0], 's-1');
});

test('derivePointsFromProtoRaw：按 ## 章节 1:1 推导需求点，正文清洗与表格展开与导入通道同口径', () => {
  const raw = [
    '# 概述',
    '',
    '文档级总述不产需求点。',
    '',
    '## 登录页',
    '',
    '**功能描述**：手机号 + 验证码登录。',
    '',
    '| 字段 | 规则 |',
    '| --- | --- |',
    '| 手机号 | 11 位必填 |',
    '',
    '### 登录-校验态',
    '',
    '深层标题留在描述里不拆点。',
    '',
    '## 订单列表',
    '',
    '正文 `代码` 与 **加粗** 清洗。',
  ].join('\n');
  const points = derivePointsFromProtoRaw(raw);
  assert.equal(points.length, 2);
  assert.equal(points[0].title, '登录页');
  // 表格展开为「字段：值」、行内 Markdown 清洗、深层标题保留
  assert.match(points[0].description, /字段：手机号；规则：11 位必填/);
  assert.match(points[0].description, /登录-校验态/);
  assert.equal(points[0].description.includes('**'), false);
  assert.equal(points[0].description.includes('`'), false);
  assert.equal(points[1].title, '订单列表');
  assert.match(points[1].description, /正文 代码 与 加粗 清洗/);
  // 无任何二级标题的原文不产需求点（迁移 081 跳过该文档）
  assert.deepEqual(derivePointsFromProtoRaw('# 只有总述\n\n正文'), []);
  assert.deepEqual(derivePointsFromProtoRaw(''), []);
});
