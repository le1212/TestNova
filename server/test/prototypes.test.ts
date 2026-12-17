/**
 * 原型模块安全与数据完整性测试：
 * 1. zip 条目路径校验（zip-slip / 绝对路径 / 盘符）与解压白名单、解压炸弹拦截；
 * 2. XDpacks data.js JSONP 剥壳与画板解析；
 * 3. 迁移 076–078：原型表结构与级联行为（原型删 → 画板/绑定级联；画板删 → 绑定 board_id 置空保留）、
 *    同步来源列、监视模式列，以及监视目录解析（mtime 最新 + 关键词命中）。
 * 解压测试用例 zip 由测试内自建（STORE 方法最小 zip），不依赖外部包与网络。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { prototypes } from '../src/db/migrations/076-prototypes.js';
import { prototypeSyncColumns } from '../src/db/migrations/077-prototype-sync-columns.js';
import { prototypeSyncWatch } from '../src/db/migrations/078-prototype-sync-watch.js';
import { prototypeDocPointsBackfill } from '../src/db/migrations/081-proto-doc-points-backfill.js';
import { protoConsistencyPerPrototype } from '../src/db/migrations/082-proto-consistency-per-prototype.js';
import { PROTO_DOC_DESCRIPTION } from '../src/services/requirements/protoPoints.js';
import { safeZipEntryName, extractZipSafely, listDirectoryFiles, ZipSafetyError, PACKAGE_FILE_EXTENSIONS, IMAGE_FILE_EXTENSIONS } from '../src/modules/prototypes/services/zip.js';
import { resolveWatchedDirectory } from '../src/modules/prototypes/services/watch.js';
import { prepareFromExtracted } from '../src/modules/prototypes/services/index.js';
import { unwrapXdpacksJsonp, parseXdpacksPackage, XdpacksParseError } from '../src/modules/prototypes/services/xdpacks.js';

test('safeZipEntryName 拒绝穿越、绝对路径与盘符', () => {
  assert.equal(safeZipEntryName('../evil.txt'), null);
  assert.equal(safeZipEntryName('a/../../evil.txt'), null);
  assert.equal(safeZipEntryName('/abs/path.txt'), null);
  assert.equal(safeZipEntryName('C:/win/system32.txt'), null);
  // 内部 .. 会被 normalize 解析：能落在目标目录内的视为安全，越出目标目录的返回带 .. 的路径
  assert.equal(safeZipEntryName('a\\..\\evil.txt'), 'evil.txt');
  assert.equal(safeZipEntryName('assets\\data.js'), 'assets/data.js');
});

test('XDpacks JSONP 剥壳与画板解析', () => {
  const raw = 'xdpacks_com({"name":"灵犀百货-小程序-20260915  19.06","guid":"f1029ec9","x":-16798,"y":-1716,"w":15792,"h":5893,"artboards":[{"n":"首页-初始-概要","id":"259a2499-deb4","w":720,"h":812,"v":812,"x":-16551,"y":-1716,"children":[{"type":"Group","i":"a1b00ca8"}]},{"id":"no-name-board","w":720,"h":812},{"n":"无 guid"}]})';
  const doc = unwrapXdpacksJsonp(raw) as { name: string; artboards: unknown[] };
  assert.equal(doc.name, '灵犀百货-小程序-20260915  19.06');
  const pack = parseXdpacksPackage(raw);
  assert.equal(pack.name, '灵犀百货-小程序-20260915  19.06');
  assert.equal(pack.artboards.length, 2);
  assert.equal(pack.artboards[0].name, '首页-初始-概要');
  assert.equal(pack.artboards[0].width, 720);
  assert.equal(pack.artboards[1].name, '画板 2');
  assert.throws(() => parseXdpacksPackage('{"name":"not jsonp"}'), XdpacksParseError);
  assert.throws(() => parseXdpacksPackage('xdpacks_com({"name":"x"})'), XdpacksParseError);
  assert.throws(() => parseXdpacksPackage('xdpacks_com({"name":"x","artboards":[]})'), XdpacksParseError);
});

/* ---------- 测试用最小 zip 构建（STORE 方法，无压缩） ---------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function buildZip(entries: Array<{ name: string; data: Buffer; declaredUncomp?: number }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    // declaredUncomp 用于伪造头部声明（解压炸弹场景）：真实数据照写，头部声明写小值
    const declared = entry.declaredUncomp ?? entry.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(declared, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, entry.data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(declared, 20);
    central.writeUInt32LE(declared, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + entry.data.length;
  }
  const centralSize = centrals.reduce((sum, buf) => sum + buf.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'tcm-proto-test-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('extractZipSafely 正常解压且过滤目录条目', () => withTempDir(async (dir) => {
  const zip = buildZip([
    { name: 'index.html', data: Buffer.from('<html></html>') },
    { name: 'assets/data.js', data: Buffer.from('xdpacks_com({"name":"t","artboards":[]})') },
    { name: 'assets/abc.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  ]);
  const zipPath = join(dir, 'pack.zip');
  writeFileSync(zipPath, zip);
  const out = join(dir, 'out');
  mkdirSync(out, { recursive: true });
  const result = await extractZipSafely(zipPath, out, PACKAGE_FILE_EXTENSIONS);
  assert.equal(result.fileCount, 3);
  assert.equal(readFileSync(join(out, 'assets', 'abc.png')).length, 4);
}));

test('extractZipSafely 拦截 zip-slip 与白名单外后缀', () => withTempDir(async (dir) => {
  const zipPath = join(dir, 'evil.zip');
  writeFileSync(zipPath, buildZip([{ name: '../evil.txt', data: Buffer.from('x') }]));
  const out = join(dir, 'out1');
  mkdirSync(out, { recursive: true });
  // 双防线：yauzl 自身拒绝非法相对路径，本模块的 safeZipEntryName 是第二道防线；任一层拦截都算拒绝
  await assert.rejects(() => extractZipSafely(zipPath, out, PACKAGE_FILE_EXTENSIONS), /invalid relative path|不安全路径/);
  assert.equal(existsSync(join(dir, 'evil.txt')), false);

  const exeZip = join(dir, 'exe.zip');
  writeFileSync(exeZip, buildZip([{ name: 'malware.exe', data: Buffer.from('MZ') }]));
  await assert.rejects(() => extractZipSafely(exeZip, join(dir, 'out2'), PACKAGE_FILE_EXTENSIONS), /不允许的文件类型/);
}));

test('extractZipSafely 拦截解压总量超限（解压炸弹）', () => withTempDir(async (dir) => {
  // 头部声明 500MB、实际数据很小：总量上限按声明值累计，超 400MB 即拒绝
  const zipPath = join(dir, 'bomb.zip');
  writeFileSync(zipPath, buildZip([{ name: 'big.txt', data: Buffer.from('tiny'), declaredUncomp: 500 * 1024 * 1024 }]));
  const out = join(dir, 'out3');
  mkdirSync(out, { recursive: true });
  await assert.rejects(() => extractZipSafely(zipPath, out, PACKAGE_FILE_EXTENSIONS), /超过 400MB/);
}));

test('listDirectoryFiles 只收白名单后缀并按序返回相对路径', () => withTempDir((dir) => {
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '');
  writeFileSync(join(dir, 'assets', 'a.png'), '');
  writeFileSync(join(dir, 'assets', 'b.exe'), '');
  const files = listDirectoryFiles(dir, IMAGE_FILE_EXTENSIONS);
  assert.deepEqual(files, ['assets/a.png']);
}));

test('迁移 076 建表且级联行为符合设计', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  prototypes.up(db);
  db.prepare(`INSERT INTO projects(id, name) VALUES (1, 'P')`).run();
  db.prepare(`INSERT INTO requirements(id, project_id, name) VALUES (1, 1, 'R')`).run();
  db.prepare(
    `INSERT INTO prototypes(id, project_id, name, source_type, storage_path) VALUES (10, 1, '包A', 'xdpacks', 'p-a')`
  ).run();
  db.prepare(
    `INSERT INTO prototype_boards(id, prototype_id, name, image_path) VALUES (100, 10, '首页', 'assets/100.png'), (101, 10, '分类', 'assets/101.png')`
  ).run();
  db.prepare(
    `INSERT INTO requirement_board_links(id, requirement_id, prototype_id, board_id, board_name, section_id, section_title)
     VALUES (1000, 1, 10, 100, '首页', 's-1', '一、首页'), (1001, 1, 10, 101, '分类', 's-2', '二、分类')`
  ).run();

  // 画板删除：绑定不消失（board_id 置空），供版本更替迁移与人工修复
  db.prepare(`DELETE FROM prototype_boards WHERE id = 100`).run();
  const kept = db.prepare(`SELECT board_id, board_name, drifted FROM requirement_board_links WHERE id = 1000`).get() as any;
  assert.equal(kept.board_id, null);
  assert.equal(kept.board_name, '首页');

  // 原型删除：画板与绑定整体级联
  db.prepare(`DELETE FROM prototypes WHERE id = 10`).run();
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM prototype_boards`).get()!.n, 0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM requirement_board_links`).get()!.n, 0);
  db.close();
});

test('迁移 077 落同步列与测试点画板溯源列', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  prototypes.up(db);
  prototypeSyncColumns.up(db);
  const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name);
  for (const column of ['sync_source_path', 'sync_status', 'synced_at', 'sync_error']) {
    assert.equal(columns('prototypes').includes(column), true, column);
  }
  assert.equal(columns('test_points').includes('prototype_board_id'), true);
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(test_points)`).all() as Array<{ table: string; to: string }>;
  assert.equal(foreignKeys.some((fk) => fk.table === 'prototype_boards' && fk.to === 'id'), true);
  db.close();
});

test('迁移 078 落监视模式列（父级目录 + 关键词）', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  prototypes.up(db);
  prototypeSyncColumns.up(db);
  prototypeSyncWatch.up(db);
  const columns = (db.prepare(`PRAGMA table_info(prototypes)`).all() as Array<{ name: string }>).map((row) => row.name);
  assert.equal(columns.includes('sync_parent_path'), true);
  assert.equal(columns.includes('sync_keyword'), true);
  db.close();
});

test('迁移 081 为存量原型草稿文档回填需求点（描述标记精确识别 + 端归属 + 已有点不回填）', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  // 按生产顺序落全量迁移：raw_content（007）、绑定表（076）等前置列/表由真实迁移序保证，
  // 手工挑迁移会漏依赖；081 幂等（零需求点条件），重复执行无副作用
  runMigrations(db);

  prototypeDocPointsBackfill.up(db);
  db.prepare(`INSERT INTO projects(id, name) VALUES (1, 'P')`).run();
  db.prepare(`INSERT INTO project_endpoints(id, project_id, endpoint_key, name, sort) VALUES (5, 1, 'miniapp', '小程序端', 0)`).run();
  db.prepare(`INSERT INTO users(id, username, password_hash, display_name) VALUES (7, 'u1', 'x', '用户一')`).run();
  db.prepare(`INSERT INTO prototypes(id, project_id, name, source_type, storage_path, uploaded_by_user_id) VALUES (10, 1, '灵犀百货-小程序', 'xdpacks', 'p-a', 7)`).run();
  db.prepare(`INSERT INTO prototype_boards(id, prototype_id, name, image_path) VALUES (100, 10, '首页', 'assets/100.png')`).run();
  const rawContent = '## 登录页\n\n手机号登录正文\n\n## 商品分类\n\n分类正文';
  // 待回填：原型草稿描述标记 + 零需求点 + 有原文 + 绑定了原型（端归属源）
  db.prepare(`INSERT INTO requirements(id, project_id, name, description, created_by, raw_content) VALUES (1, 1, 'R1', ?, '用户一', ?)`).run(PROTO_DOC_DESCRIPTION, rawContent);
  db.prepare(
    `INSERT INTO requirement_board_links(id, requirement_id, prototype_id, board_id, board_name, section_id, section_title, bound_by_user_id)
     VALUES (1000, 1, 10, 100, '首页', 's-1', '登录页', 7)`
  ).run();
  // 不回填一：已有需求点的原型草稿文档（无法与人工内容区分）
  db.prepare(`INSERT INTO requirements(id, project_id, name, description, created_by, raw_content) VALUES (2, 1, 'R2', ?, '用户一', ?)`).run(PROTO_DOC_DESCRIPTION, rawContent);
  db.prepare(`INSERT INTO requirement_points(id, requirement_id, title, sort) VALUES (900, 2, '已有需求点', 1)`).run();
  // 不回填二：描述标记不符的普通文档
  db.prepare(`INSERT INTO requirements(id, project_id, name, description, created_by, raw_content) VALUES (3, 1, 'R3', '手工导入', '用户一', ?)`).run(rawContent);
  // 不回填三：无原文
  db.prepare(`INSERT INTO requirements(id, project_id, name, description, created_by) VALUES (4, 1, 'R4', ?, '用户一')`).run(PROTO_DOC_DESCRIPTION);

  prototypeDocPointsBackfill.up(db);

  const points = db.prepare(`SELECT requirement_id, title, endpoint_id FROM requirement_points WHERE id != 900 ORDER BY id`).all() as Array<{ requirement_id: number; title: string; endpoint_id: number | null }>;
  assert.equal(points.length, 2, '只有 R1 被回填两个章节需求点');
  assert.deepEqual(points.map((p) => p.title), ['登录页', '商品分类']);
  assert.equal(points[0].endpoint_id, 5, '端归属从绑定原型名「灵犀百货-小程序」受控匹配到小程序端');
  assert.equal(points[1].endpoint_id, 5);
  // 幂等：重复执行不重复插入
  prototypeDocPointsBackfill.up(db);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM requirement_points`).get() as { n: number }).n, 3);
  db.close();
});

test('迁移 082 走查行按原型收口：单原型文档唯一回填、跨原型/零绑定置 NULL、原型删除级联清行', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  // 076 建 prototypes/prototype_boards/requirement_board_links（回填依赖）；走查行表按 082 之前的 079 形态手造
  prototypes.up(db);
  db.exec(`
    CREATE TABLE legacy_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source_hash TEXT NOT NULL DEFAULT '',
      diffs_json TEXT NOT NULL DEFAULT '[]',
      warnings_json TEXT NOT NULL DEFAULT '[]',
      failures_json TEXT NOT NULL DEFAULT '[]',
      group_count INTEGER NOT NULL DEFAULT 0,
      board_count INTEGER NOT NULL DEFAULT 0,
      model TEXT NOT NULL DEFAULT '',
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    )
  `);
  db.exec(`ALTER TABLE legacy_runs RENAME TO proto_consistency_runs`);
  db.prepare(`INSERT INTO projects(id, name) VALUES (1, 'P')`).run();
  db.prepare(`INSERT INTO requirements(id, project_id, name) VALUES (1, 1, '单原型'), (2, 1, '跨原型'), (3, 1, '零绑定')`).run();
  db.prepare(`INSERT INTO prototypes(id, project_id, name, source_type, storage_path) VALUES (10, 1, '原型A', 'xdpacks', 'a'), (11, 1, '原型B', 'xdpacks', 'b')`).run();
  db.prepare(
    `INSERT INTO prototype_boards(id, prototype_id, name, image_path) VALUES (100, 10, '首页', 'i100'), (101, 10, '分类', 'i101'), (102, 10, '页A', 'i102'), (103, 11, '页B', 'i103')`
  ).run();
  db.prepare(
    `INSERT INTO requirement_board_links(requirement_id, prototype_id, board_id, board_name, section_id, section_title)
     VALUES (1, 10, 100, '首页', 's-1', '一、首页'), (1, 10, 101, '分类', 's-2', '二、分类'),
            (2, 10, 102, '页A', 's-1', '一'), (2, 11, 103, '页B', 's-2', '二')`
  ).run();
  for (const requirementId of [1, 2, 3]) {
    db.prepare(`INSERT INTO proto_consistency_runs(requirement_id, project_id, group_count, board_count) VALUES (?, 1, 1, 1)`).run(requirementId);
  }

  protoConsistencyPerPrototype.up(db);

  const backfilled = db.prepare(`SELECT requirement_id, prototype_id, walk_snapshot FROM proto_consistency_runs ORDER BY id`).all() as Array<{ requirement_id: number; prototype_id: number | null; walk_snapshot: string }>;
  assert.equal(backfilled[0].prototype_id, 10, '单原型文档唯一回填');
  assert.equal(backfilled[1].prototype_id, null, '跨原型文档无法判定归属，置 NULL');
  assert.equal(backfilled[2].prototype_id, null, '零绑定文档置 NULL');
  for (const row of backfilled) assert.equal(row.walk_snapshot, '', '存量行走查快照为空串默认值');

  // 幂等：重复执行不改回填结果（须在级联删除前校验——原型删除会连带改变绑定形态，那是数据变化不是迁移不幂等）
  protoConsistencyPerPrototype.up(db);
  const rerun = db.prepare(`SELECT requirement_id, prototype_id FROM proto_consistency_runs ORDER BY id`).all() as Array<{ requirement_id: number; prototype_id: number | null }>;
  assert.deepEqual(rerun.map((r) => r.prototype_id), [10, null, null]);

  // 新行走库写 prototype_id + walk_snapshot；原型删除级联清行走查缓存
  db.prepare(`INSERT INTO proto_consistency_runs(requirement_id, project_id, prototype_id, walk_snapshot, group_count, board_count) VALUES (1, 1, 10, '[]', 1, 1)`).run();
  db.prepare(`DELETE FROM prototypes WHERE id = 10`).run();
  const remaining = db.prepare(`SELECT requirement_id FROM proto_consistency_runs ORDER BY id`).all() as Array<{ requirement_id: number }>;
  assert.deepEqual(remaining.map((r) => r.requirement_id), [2, 3], '原型 10 删除后其走查行级联清理');
  db.close();
});

test('resolveWatchedDirectory 取关键词命中的最新子目录并跳过文件', async () => {
  await withTempDir(async (dir) => {
    const oldPkg = join(dir, '【标注】后台商家系统-20260915 11.25_111');
    const newPkg = join(dir, '【标注】后台商家系统-20260917 11.25_222');
    const otherPkg = join(dir, '【标注】小程序-20260918 09.00_333');
    mkdirSync(oldPkg, { recursive: true });
    mkdirSync(newPkg, { recursive: true });
    mkdirSync(otherPkg, { recursive: true });
    writeFileSync(join(dir, '后台商家系统.txt'), '同名文件不算目录');
    // 旧包比新包晚创建（复制顺序），用 mtime 明确设出新包最新——模拟设计侧「出新包目录」场景
    utimesSync(oldPkg, new Date(2026, 8, 15), new Date(2026, 8, 15));
    utimesSync(newPkg, new Date(2026, 8, 17), new Date(2026, 8, 17));
    assert.equal(resolveWatchedDirectory(dir, '后台商家系统'), newPkg);
    // 关键词大小写不敏感
    assert.equal(resolveWatchedDirectory(dir, '后台商家系统'.toUpperCase()), newPkg);
    // 无命中报明确错误
    assert.throws(() => resolveWatchedDirectory(dir, '不存在的系统'), /没有名称包含/);
  });
});

test('prepareFromExtracted 嵌套包的画板路径以实际落盘位置为准（历史 404 缺陷回归）', async () => {
  // index.js 导入会初始化 cwd 上的数据库：切到临时目录动态导入，避免触碰真实库
  const importDir = mkdtempSync(join(tmpdir(), 'tcm-proto-prepare-'));
  const prevCwd = process.cwd();
  process.chdir(importDir);
  try {
    const { prepareFromExtracted: prepare } = await import('../src/modules/prototypes/services/index.js');
    await withTempDir(async (dir) => {
      // 来源根目录套了一层包目录（监视模式解析出的包、或父级目录里的多个包之一）
      const pkg = join(dir, '【标注】灵犀百货-后台商家系统-20260917 11.25_1791600127657');
      mkdirSync(join(pkg, 'assets'), { recursive: true });
      writeFileSync(join(pkg, 'index.html'), '<!DOCTYPE html><html></html>');
      writeFileSync(join(pkg, 'assets', 'data.js'), 'xdpacks_com({"name":"嵌套包","guid":"g0","artboards":[{"n":"登录页","id":"guid-1","w":720,"h":812}]})');
      writeFileSync(join(pkg, 'assets', 'guid-1.png'), Buffer.from('png'));
      writeFileSync(join(pkg, 'assets', 'guid-1-icon.png'), Buffer.from('icon'));
      const prepared = await prepare(dir);
      assert.equal(prepared.kind, 'xdpacks');
      assert.equal(prepared.boards.length, 1);
      const { imagePath, thumbPath } = prepared.boards[0];
      assert.match(imagePath, /^【标注】.+\/assets\/guid-1\.png$/, '路径必须带包子目录前缀且为 posix 分隔');
      assert.equal(existsSync(join(dir, imagePath)), true, 'image_path 必须能在存储根目录下找到实际文件');
      assert.equal(existsSync(join(dir, thumbPath)), true, 'thumb_path 同口径');
    });
  } finally {
    process.chdir(prevCwd);
    // 动态导入的 db 连接不会自动释放，显式关闭后临时目录才能删除
    try {
      const { db } = await import('../src/modules/prototypes/services/index.js') as { db: { close(): void } };
      db.close();
    } catch { /* 已关闭 */ }
    try { rmSync(importDir, { recursive: true, force: true }); } catch { /* 句柄未释放时留给系统临时目录清理 */ }
  }
});
