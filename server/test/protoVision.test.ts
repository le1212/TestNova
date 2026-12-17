/**
 * 原型视觉 AI 服务与 Figma 连接器测试（批次二/三）。
 * LLM 与 Figma API 均通过 mock 全局 fetch 注入；测试在临时 cwd 下动态导入模块，
 * 让 src/db 的建库落在临时目录，绝不触碰真实 data/tcm.db。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-proto-vision-'));
process.chdir(workDir);

const { extractTestPointsFromProto, walkProtoConsistency, normalizeSectionGroups } = await import('../src/ai/protoVision.js');
const { parseFigmaFileKey, collectBoardNodes, fetchFigmaBoardsToDir } = await import('../src/modules/prototypes/services/figma.js');
const { setSetting } = await import('../src/db/index.js');

const DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

setSetting('ai.api_key', 'test-key');
setSetting('ai.base_url', 'https://ai.test/v1');
setSetting('ai.model', 'test-model');

/** 可编程 fetch mock：llmPayload 按「提示词包含标记」分流；figma 按 URL 前缀响应 */
function installFetchMock(options: { llm: (prompt: string) => unknown; figmaFile?: any; figmaImages?: Record<string, string> }): void {
  const impl = async (url: string | URL, init?: any): Promise<Response> => {
    const urlText = String(url);
    if (urlText.includes('/chat/completions')) {
      const body = JSON.parse(init?.body || '{}') as { messages: Array<{ content: unknown }> };
      const userPart = body.messages.find((m) => m.role === 'user');
      const prompt = typeof userPart?.content === 'string' ? userPart.content : JSON.stringify(userPart?.content || '');
      const payload = options.llm(prompt);
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(payload) }, finish_reason: 'stop' }] }), { status: 200 });
    }
    if (urlText.includes('api.figma.com/v1/files/')) {
      return new Response(JSON.stringify(options.figmaFile ?? {}), { status: 200 });
    }
    if (urlText.includes('api.figma.com/v1/images/')) {
      return new Response(JSON.stringify({ images: options.figmaImages ?? {} }), { status: 200 });
    }
    if (urlText.startsWith('https://cdn.figma.test/')) {
      return new Response(ONE_PX_PNG as unknown as BodyInit, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
  (globalThis as any).__origFetch = globalThis.fetch;
  globalThis.fetch = impl as typeof fetch;
}

function uninstallFetchMock(): void {
  const orig = (globalThis as any).__origFetch as typeof fetch | undefined;
  if (orig) globalThis.fetch = orig;
  delete (globalThis as any).__origFetch;
}

function group(index: number, marker: string) {
  return {
    section_id: `s-${index}`,
    section_title: `章节${index} ${marker}`,
    text: `章节${index}正文 ${marker}`,
    // 与真实前端一致：只送画板 id/name，图片由服务端从存储补齐
    boards: [
      { id: index * 10 + 1, name: '登录页' },
      { id: index * 10 + 2, name: '登录-校验态' },
    ],
  };
}

/** AI 服务层的输入是 buildVisionGroups 水合后的分组（带图）；归一化只收 id，测试里模拟服务端补图。 */
function hydrateImages(groups: ReturnType<typeof normalizeSectionGroups>) {
  return groups.map((g) => ({ ...g, imageDataUrls: g.boards.map(() => DATA_URL) }));
}

test('normalizeSectionGroups 只收合法画板 id（图片由服务端补齐）、截断超限画板', () => {
  const groups = normalizeSectionGroups([
    { section_id: 's-1', section_title: '有id', text: 'x'.repeat(9000), boards: [{ id: 1, name: 'A' }] },
    // 客户端传的 image_data_url 一律忽略（信任边界：图片来源=服务端存储），带非法图片的画板不再被误剔
    { section_id: 's-2', section_title: '带非法图', text: 'x', boards: [{ id: 2, name: 'B' }] },
    { section_id: 's-3', section_title: '空', text: 'x', boards: [] },
    { section_id: 's-4', section_title: '超限', text: 'x', boards: Array.from({ length: 9 }, (_, i) => ({ id: 40 + i, name: `B${i}` })) },
  ]);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].boards.length, 1);
  assert.equal(groups[0].boards[0].imageDataUrl, undefined);
  assert.equal(groups[0].text.length, 8000);
  assert.equal(groups[1].boards.length, 1, '图片字段不再是过滤条件');
  assert.equal(groups[2].boards.length, 6);
});

test('extractTestPointsFromProto 画板溯源映射 + 非法索引兜底 + 冲突告警 + 失败分组跳过', async () => {
  installFetchMock({
    llm: (prompt: string) => {
      if (prompt.includes('G2FAIL')) throw new Error('boom');
      return {
        points: [
          { point: '空密码登录被拒绝', category: '异常', detail: '方法：…；预期：…', board_index: 2 },
          { point: '登录页视觉布局正确', category: '功能', board_index: 99 },
        ],
        conflicts: [{ message: '原文 3 个字段，画板画了 5 个', board_index: 1 }],
      };
    },
  });
  try {
    const result = await extractTestPointsFromProto(1, hydrateImages(normalizeSectionGroups([group(1, 'ok'), group(2, 'G2FAIL')])));
    assert.equal(result.points.length, 2);
    assert.equal(result.points[0].board_id, 12);
    assert.equal(result.points[0].section_id, 's-1');
    assert.equal(result.points[1].board_id, null, '非法 board_index 应回退章节级溯源');
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /章节1/);
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0], /第 2\/2 组/);
  } finally {
    uninstallFetchMock();
  }
});

test('extractTestPointsFromProto 全部分组失败时抛出明确错误', async () => {
  installFetchMock({ llm: () => { throw new Error('boom'); } });
  try {
    await assert.rejects(() => extractTestPointsFromProto(1, hydrateImages(normalizeSectionGroups([group(1, 'x')]))), /未能从画板提取出测试点/);
  } finally {
    uninstallFetchMock();
  }
});

test('walkProtoConsistency 差异分类校验：非法 kind 丢弃、severity 兜底', async () => {
  installFetchMock({
    llm: () => ({
      diffs: [
        { kind: 'field_missing', severity: 'high', message: '原文有手机号字段，画板没有', board_index: 1 },
        { kind: 'not_a_kind', severity: 'high', message: '无效分类应被丢弃', board_index: 1 },
        { kind: 'copy_mismatch', message: '按钮文案不一致', board_index: 2 },
      ],
      conflicts: [],
    }),
  });
  try {
    const result = await walkProtoConsistency(1, hydrateImages(normalizeSectionGroups([group(1, 'ok')])));
    assert.equal(result.diffs.length, 2);
    assert.equal(result.diffs[0].kind, 'field_missing');
    assert.equal(result.diffs[0].board_id, 11);
    assert.equal(result.diffs[1].severity, 'medium', '缺省 severity 兜底为 medium');
    assert.equal(result.diffs[1].board_id, 12);
  } finally {
    uninstallFetchMock();
  }
});

test('parseFigmaFileKey 支持设计链路与裸 key', () => {
  const key = 'AbC123XYZxyz0123456789';
  assert.equal(parseFigmaFileKey(`https://www.figma.com/design/${key}/文件名?node-id=1-2`), key);
  assert.equal(parseFigmaFileKey(`https://www.figma.com/file/${key}/文件名`), key);
  assert.equal(parseFigmaFileKey(key), key);
  assert.equal(parseFigmaFileKey('not a key!'), null);
  assert.equal(parseFigmaFileKey(''), null);
});

test('collectBoardNodes 默认收页面顶层画板，指定节点收其子级', () => {
  const doc = {
    document: {
      id: '0:0',
      children: [
        { id: '0:1', type: 'CANVAS', children: [
          { id: '1:1', type: 'FRAME', name: '登录页' },
          { id: '1:2', type: 'TEXT', name: '说明文字' },
          { id: '1:3', type: 'GROUP', name: '首页组' },
        ] },
        { id: '0:2', type: 'CANVAS', children: [
          { id: '2:1', type: 'COMPONENT', name: '订单页' },
        ] },
      ],
    },
  };
  assert.deepEqual(collectBoardNodes(doc).map((b) => b.id), ['1:1', '1:3', '2:1'], '文本等叶子节点跳过');
  assert.deepEqual(collectBoardNodes(doc, '0:1').map((b) => b.id), ['1:1', '1:3']);
  assert.throws(() => collectBoardNodes(doc, '9:9'), /未找到节点/);
});

test('fetchFigmaBoardsToDir 导出画板图并去重命名，无画板时明确报错', async () => {
  installFetchMock({
    figmaFile: { document: { id: '0:0', children: [
      { id: '0:1', type: 'CANVAS', children: [
        { id: '1:1', type: 'FRAME', name: '登录页' },
        { id: '1:2', type: 'FRAME', name: '登录页' },
        { id: '1:3', type: 'FRAME', name: '订单页' },
      ] },
    ] } },
    // 1:3 缺导出映射 = Figma 导出失败语义，画板跳过
    figmaImages: { '1:1': 'https://cdn.figma.test/a.png', '1:2': 'https://cdn.figma.test/b.png' },
  });
  try {
    const dir = join(workDir, 'figma-out');
    mkdirSync(dir, { recursive: true });
    const exported = await fetchFigmaBoardsToDir({ fileKey: 'AbC123xyz', pat: 'pat', tmpDir: dir });
    assert.equal(exported, 2, '缺图/下载失败的画板跳过');
    const files = readdirSync(join(dir, 'boards')).sort();
    assert.deepEqual(files, ['登录页-2.png', '登录页.png']);
    assert.equal(readFileSync(join(dir, 'boards', '登录页.png')).length, ONE_PX_PNG.length);
  } finally {
    uninstallFetchMock();
    rmSync(join(workDir, 'figma-out'), { recursive: true, force: true });
  }
});

test('fetchFigmaBoardsToDir 无画板文件明确报错', async () => {
  installFetchMock({ figmaFile: { document: { id: '0:0', children: [] } } });
  try {
    const emptyDir = join(workDir, 'figma-out2');
    mkdirSync(emptyDir, { recursive: true });
    await assert.rejects(
      () => fetchFigmaBoardsToDir({ fileKey: 'AbC123xyz', pat: 'pat', tmpDir: emptyDir }),
      /没有可导出的画板/
    );
  } finally {
    uninstallFetchMock();
    rmSync(join(workDir, 'figma-out2'), { recursive: true, force: true });
  }
});

test.after?.(() => {
  try { rmSync(workDir, { recursive: true, force: true }); } catch { /* 进程退出前可能仍持有句柄 */ }
});
