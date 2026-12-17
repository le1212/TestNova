/**
 * Xmind 用例导入解析器单测：
 * - parseXmindContent 纯函数：正常树拍平（叶子=用例、祖先=模块路径）、空 sheet 丢弃、
 *   titleUnedited 占位跳过、优先级/类型从标题提取并剥离
 * - parseXmindBuffer 真实 zip：用最小 zip 夹具（content.json 条目）走 yauzl 全链路
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-xmind-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

await import('../src/db/index.js');
const { parseXmindContent, parseXmindBuffer } = await import('../src/services/xmindImport.js');

/** 构造 xmind zen 格式树：{title, titleUnedited?, children:{attached:[...]}} */
function topic(title: string, children: any[] = [], extra: Record<string, unknown> = {}): any {
  return { id: `t-${Math.random().toString(36).slice(2, 8)}`, class: 'topic', title, ...(children.length ? { children: { attached: children } } : {}), ...extra };
}

/** 用 PowerShell/zip 命令构造最小 zip 夹具（zip 内仅 content.json），供 parseXmindBuffer 全链路。 */
function makeXmindZip(json: unknown): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'tcm-xmind-zip-'));
  writeFileSync(join(dir, 'content.json'), JSON.stringify(json));
  const zipPath = join(dir, 'case.xmind');
  // Windows Git Bash 无 zip：用 PowerShell Compress-Archive 后改名
  execFileSync('powershell', ['-NoProfile', '-Command',
    `Compress-Archive -Path '${join(dir, 'content.json').replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}.zip' -Force`]);
  execFileSync('powershell', ['-NoProfile', '-Command',
    `Move-Item -Path '${zipPath.replace(/'/g, "''")}.zip' -Destination '${zipPath.replace(/'/g, "''")}' -Force`]);
  return readFileSync(zipPath);
}

test('parseXmindContent：叶子=用例、祖先=模块路径、优先级/类型从标题提取', () => {
  const tree = [
    {
      id: 'sheet-1', class: 'sheet', title: '首页搜索脑图',
      rootTopic: topic('星测商城_用户端_搜索', [
        topic('核心功能测试（P0/P1核心）', [
          topic('页面入口与基础交互', [
            topic('首页点击搜索框正常进入搜索页'),
            topic('[P1] 首尾空格自动清除'),
          ]),
          topic('输入框规则校验', [
            topic('字符数限制：50字符上限'),
          ]),
        ]),
        topic('性能测试', [
          topic('千人并发搜索响应达标'),
        ]),
      ]),
    },
    { id: 'sheet-2', class: 'sheet', title: '画布 2', rootTopic: topic('中心主题', [topic('分支主题')], { titleUnedited: true }) },
  ];
  const parsed = parseXmindContent(JSON.stringify(tree));
  // 优先级继承：叶子无标记时继承祖先分支（L1「核心功能测试（P0/P1核心）」→ P0）；
  // 「性能测试」分支自身无 P 标记 → 其叶子无继承值，保留「未识别」提示
  const priorityWarnings = parsed.errors.filter((item) => item.message.includes('未识别到优先级标记'));
  assert.equal(priorityWarnings.length, 1, '只有性能分支的叶子无标记');
  assert.ok(priorityWarnings[0].message.includes('千人并发搜索响应达标'));
  assert.equal(parsed.rawRows.length, 4, '叶子节点数 = 用例数');
  const first = parsed.rawRows[0];
  assert.equal(first['用例标题'], '首页点击搜索框正常进入搜索页');
  assert.ok(['P0', 'P1'].includes(first['优先级']), `从祖先继承优先级：${first['优先级']}`);
  assert.equal(first['用例类型'], '功能');
  // [P1] 前缀被剥离（叶子显式标记优先于继承）
  assert.equal(parsed.rawRows[1]['用例标题'], '首尾空格自动清除');
  assert.equal(parsed.rawRows[1]['优先级'], 'P1');
  // 性能类型识别
  assert.equal(parsed.rawRows[3]['用例类型'], '性能');
  // 空 sheet（全 titleUnedited）被丢弃并进 sheetInfo
  assert.ok(parsed.sheetInfo.some((line) => line.includes('画布 2') && line.includes('已跳过')), parsed.sheetInfo.join('；'));
});

test('parseXmindContent：无叶子/坏结构报错不抛异常', () => {
  // 根自身为默认占位节点 → 0 行产出，触发「无可导入用例」报错
  const placeholderRoot = parseXmindContent(JSON.stringify([{ title: '空画布', rootTopic: topic('中心主题', [], { titleUnedited: true }) }]));
  assert.ok(placeholderRoot.errors.length >= 1, '全占位树必须报错');
  const empty = parseXmindContent(JSON.stringify([{ title: '空画布', rootTopic: topic('中心主题', [topic('分支主题', [], { titleUnedited: true })]) }]));
  assert.ok(empty.errors.length >= 1, '分支全占位也必须报错');
  const bad = parseXmindContent('not-json');
  assert.equal(bad.rawRows.length, 0);
  assert.ok(bad.errors[0].message.includes('解析失败'));
});

test('标题标记提取：中文优先级（高）、组合括号剥离后无残留', () => {
  const tree = [
    { title: 's', rootTopic: topic('根', [
      topic('模块A', [topic('登录校验（高）'), topic('登录校验（P0核心）'), topic('[接口] 登录页可达')]),
    ]) },
  ];
  const parsed = parseXmindContent(JSON.stringify(tree));
  const rows = parsed.rawRows;
  // 中文优先级标记（高）→ P0 且从标题剥离（与 xlsx 管线口径一致）
  assert.equal(rows[0]['优先级'], 'P0');
  assert.equal(rows[0]['用例标题'], '登录校验');
  // 组合括号（P0核心）剥掉 P0 后空壳清理，标题无「（核心）」残留
  assert.equal(rows[1]['优先级'], 'P0');
  assert.equal(rows[1]['用例标题'], '登录校验（核心）');
  // 类型标记 [接口] 不剥离（v1 类型只识别不剥），但类型正确命中
  assert.equal(rows[2]['用例类型'], '接口');
});

test('parseXmindBuffer：真实 zip 全链路（content.json 条目读取）', async () => {
  const zipBuffer = makeXmindZip([
    { id: 's1', class: 'sheet', title: '冒烟', rootTopic: topic('根', [topic('登录模块', [topic('正确密码登录成功'), topic('[P0] 连续错误锁定账号')])]) },
  ]);
  const parsed = await parseXmindBuffer(zipBuffer);
  assert.equal(parsed.rawRows.length, 2);
  assert.equal(parsed.rawRows[1]['优先级'], 'P0');
  assert.equal(parsed.rawRows[1]['用例标题'], '连续错误锁定账号');
  // 坏 zip
  const broken = await parseXmindBuffer(Buffer.from('not-a-zip'));
  assert.ok(broken.errors[0].message.includes('不是有效的 xmind 文件'));
});

test('parseXmindBuffer：缺 content.json 报可读原因', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tcm-xmind-nojson-'));
  writeFileSync(join(dir, 'other.json'), '{}');
  const zipPath = join(dir, 'case.xmind');
  execFileSync('powershell', ['-NoProfile', '-Command',
    `Compress-Archive -Path '${join(dir, 'other.json').replace(/'/g, "''")}' -DestinationPath '${zipPath}.zip' -Force`]);
  execFileSync('powershell', ['-NoProfile', '-Command', `Move-Item -Path '${zipPath}.zip' -Destination '${zipPath}' -Force`]);
  const parsed = await parseXmindBuffer(readFileSync(zipPath));
  assert.ok(parsed.errors[0].message.includes('content.json'), parsed.errors[0].message);
});
