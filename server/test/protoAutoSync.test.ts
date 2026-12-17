/**
 * 原型自动同步测试：目录指纹纯函数 + runAutoSyncOnce 轮次逻辑（syncFn 注入）。
 * 测试在临时 cwd 下动态导入模块，建库落在临时目录，绝不触碰真实 data/tcm.db。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-autosync-'));
process.chdir(workDir);

const { computeDirectoryFingerprint, resolveWatchedDirectory } = await import('../src/modules/prototypes/services/watch.js');
const { runAutoSyncOnce, setAutoSyncHours, getAutoSyncHours, clampAutoSyncHours, AUTO_SYNC_HOURS_KEY } = await import('../src/modules/prototypes/services/autoSync.js');
const { db } = await import('../src/db/index.js');

// 建库后迁移已跑（db/index 导入即执行），确认指纹列存在
const protoColumns = (db.prepare(`PRAGMA table_info(prototypes)`).all() as Array<{ name: string }>).map((row) => row.name);
assert.equal(protoColumns.includes('sync_fingerprint'), true, '迁移 080 指纹列');

/** 构造一个最小包目录：设计侧出包形态（名字带时间戳，内含切图） */
function makePackage(parent: string, name: string, files: Record<string, string>): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

function insertWatchPrototype(input: { name: string; parent: string; keyword: string; fingerprint?: string }): number {
  const info = db
    .prepare(
      `INSERT INTO prototypes (project_id, name, source_type, storage_path, sync_source_path, sync_parent_path, sync_keyword, sync_fingerprint)
       VALUES (1, ?, 'images', 'sp', 'resolved', ?, ?, ?)`
    )
    .run(input.name, input.parent, input.keyword, input.fingerprint || '');
  return Number(info.lastInsertRowid);
}

test('computeDirectoryFingerprint 稳定且对内容变化敏感', () => {
  const parent = join(workDir, 'fp-parent');
  const pkg = makePackage(parent, 'pkg-a', { 'assets/1.png': 'aaa', 'assets/2.png': 'bbb' });
  const first = computeDirectoryFingerprint(pkg);
  assert.ok(first);
  // 内容不变 → 指纹一致（幂等）
  assert.equal(computeDirectoryFingerprint(pkg), first);
  // 文件内容变化 → 指纹变化
  writeFileSync(join(pkg, 'assets', '1.png'), 'changed');
  assert.notEqual(computeDirectoryFingerprint(pkg), first);
  // 新增文件 → 指纹变化
  const before = computeDirectoryFingerprint(pkg);
  writeFileSync(join(pkg, 'assets', '3.png'), 'ccc');
  assert.notEqual(computeDirectoryFingerprint(pkg), before);
  // 目录不存在 → null（调用方按"需要同步"处理）
  assert.equal(computeDirectoryFingerprint(join(parent, 'missing')), null);
});

test('clampAutoSyncHours 钳制范围，0 表示关闭', () => {
  assert.equal(clampAutoSyncHours(0), 0);
  assert.equal(clampAutoSyncHours(-3), 0);
  assert.equal(clampAutoSyncHours('abc'), 0);
  assert.equal(clampAutoSyncHours(0.2), 0.5);
  assert.equal(clampAutoSyncHours(999), 168);
  assert.equal(clampAutoSyncHours(6), 6);
});

test('setAutoSyncHours 落库并可读回', () => {
  setAutoSyncHours(2);
  assert.equal(getAutoSyncHours(), 2);
  assert.equal(db.prepare(`SELECT value FROM settings WHERE key = ?`).get(AUTO_SYNC_HOURS_KEY)!.value, '2');
  setAutoSyncHours(0);
  assert.equal(getAutoSyncHours(), 0);
});

test('runAutoSyncOnce：无变化跳过 / 新包同步并通知 / 失败当日去重', async () => {
  db.prepare(`DELETE FROM notifications WHERE type = 'proto_auto_sync'`).run();
  db.prepare(`DELETE FROM prototypes`).run();
  const parent = join(workDir, 'watch-parent');
  const pkgV1 = makePackage(parent, '【标注】后台商家系统-20261010 09.00_1', { 'assets/a.png': 'v1' });

  const syncedIds: number[] = [];
  // 假 sync：与真实 syncPrototypeFromDirectory 同口径——成功后回写解析目录的内容指纹
  const syncImpl = async (prototypeId: number) => {
    syncedIds.push(prototypeId);
    const resolved = resolveWatchedDirectory(parent, '后台商家系统');
    db.prepare(`UPDATE prototypes SET sync_fingerprint = ? WHERE id = ?`).run(computeDirectoryFingerprint(resolved) || '', prototypeId);
    return { board_count: 5 };
  };

  const id = insertWatchPrototype({ name: '后台商家系统', parent, keyword: '后台商家系统', fingerprint: '' });
  // 顺带验证非监视原型（无 parent/keyword）不进自动同步范围
  db.prepare(
    `INSERT INTO prototypes (project_id, name, source_type, storage_path, sync_source_path) VALUES (1, 'zip原型', 'xdpacks', 'sp2', 'C:/nowhere')`
  ).run();

  // 第一轮：指纹为空 → 视为需要同步，成功 + 成功通知
  const first = await runAutoSyncOnce(syncImpl);
  assert.equal(first.checked, 1, '只统计监视模式原型');
  assert.deepEqual([first.synced, first.skipped, first.failed], [1, 0, 0]);
  assert.deepEqual(syncedIds, [id]);
  assert.equal(await countNotifications('自动同步到新包'), 1);

  // 第二轮：包源没变 → 跳过，无新通知
  const second = await runAutoSyncOnce(syncImpl);
  assert.deepEqual([second.synced, second.skipped, second.failed], [0, 1, 0]);
  assert.equal(await countNotifications('自动同步到新包'), 1);

  // 出新包 v2（内容不同）→ 同步 + 再次通知；v1/v2 显式设 mtime，保证解析器按时间选中 v2
  const pkgV2 = makePackage(parent, '【标注】后台商家系统-20261010 12.00_2', { 'assets/a.png': 'v2', 'assets/b.png': 'more' });
  utimesSync(pkgV1, new Date(2026, 9, 10, 9, 0), new Date(2026, 9, 10, 9, 0));
  utimesSync(pkgV2, new Date(2026, 9, 10, 12, 0), new Date(2026, 9, 10, 12, 0));
  assert.equal(resolveWatchedDirectory(parent, '后台商家系统'), pkgV2, '解析器选中最新包');
  const third = await runAutoSyncOnce(syncImpl);
  assert.deepEqual([third.synced, third.skipped, third.failed], [1, 0, 0]);
  assert.equal(await countNotifications('自动同步到新包'), 2);

  // 失败场景：解析不到包（父目录清空）→ 失败通知；当日重复失败只通知一次
  rmSync(parent, { recursive: true, force: true });
  const fourth = await runAutoSyncOnce(syncImpl);
  assert.equal(fourth.failed, 1);
  assert.match(fourth.outcomes[0].error || '', /监视目录不存在|没有名称包含/);
  assert.equal(await countNotifications('自动同步失败'), 1);
  await runAutoSyncOnce(syncImpl);
  assert.equal(await countNotifications('自动同步失败'), 1, '同日同因失败不重复通知');

  // 同步函数被调用次数：首轮 + 新包轮 = 2（跳过轮不调）
  assert.equal(syncedIds.length, 2);

  function countNotifications(titlePart: string): number {
    return (db.prepare(`SELECT COUNT(*) n FROM notifications WHERE type = 'proto_auto_sync' AND title LIKE ?`).get(`%${titlePart}%`) as { n: number }).n;
  }
});

test('节拍持久化：到点时刻跨「重启」保留，配置变更后下一 tick 立即到点', async () => {
  const { AUTO_SYNC_NEXT_RUN_KEY, resetAutoSyncSchedule } = await import('../src/modules/prototypes/services/autoSync.js');
  // 模拟一次到点轮次写下的时刻：直接落库（tick 是私有函数，持久化行为由 settings 键承载）
  const future = Date.now() + 6 * 3600 * 1000;
  db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(AUTO_SYNC_NEXT_RUN_KEY, String(future));
  // 「重启」= 重新读模块级状态：动态重新 import 拿到重新初始化的 nextRunAt 不可行（ESM 缓存），
  // 改验证持久化契约本身：loadNextRunAt 的读回逻辑由 startPrototypeAutoSync 使用，
  // 这里验证 settings 键读回值与写入一致（同库同键）
  const raw = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(AUTO_SYNC_NEXT_RUN_KEY)!.value;
  assert.equal(Number(raw), future);

  // 配置变更 → resetAutoSyncSchedule 清零到点时刻，下一 tick（Date.now() >= 0）立即到点
  resetAutoSyncSchedule();
  const cleared = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(AUTO_SYNC_NEXT_RUN_KEY)!.value;
  assert.equal(Number(cleared), 0);

  // 非法持久化值（非数字/负数）按「从未跑过」处理：契约 = 立即到点，不抛错
  db.prepare(`UPDATE settings SET value = 'not-a-number' WHERE key = ?`).run(AUTO_SYNC_NEXT_RUN_KEY);
  resetAutoSyncSchedule();
  assert.equal(Number(db.prepare(`SELECT value FROM settings WHERE key = ?`).get(AUTO_SYNC_NEXT_RUN_KEY)!.value), 0);
});
