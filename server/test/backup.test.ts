import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { backupDirectorySize, formatBackupSize, resolveBackupIntervalMs } from '../src/modules/settings/services/backup.js';

/** setInterval 的延迟上限（32 位有符号整数） */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

test('自动备份间隔：非法或非正值回退 24 小时，不再退化成 1ms 空转', () => {
  // 现场教训：BACKUP_INTERVAL_HOURS=999 → 3.6e9 ms 超出 32 位上限，Node 把延迟截成 1ms，
  // 自动备份变成每毫秒做一次 wal_checkpoint + 全量拷贝，直接把服务拖垮
  assert.equal(resolveBackupIntervalMs(undefined), 24 * 3600 * 1000);
  assert.equal(resolveBackupIntervalMs(''), 24 * 3600 * 1000);
  assert.equal(resolveBackupIntervalMs('abc'), 24 * 3600 * 1000);
  assert.equal(resolveBackupIntervalMs('0'), 24 * 3600 * 1000);
  assert.equal(resolveBackupIntervalMs('-5'), 24 * 3600 * 1000);
  assert.equal(resolveBackupIntervalMs('NaN'), 24 * 3600 * 1000);
});

test('自动备份间隔：正常值保留，超大值钳制到定时器上限', () => {
  assert.equal(resolveBackupIntervalMs('2'), 2 * 3600 * 1000);
  assert.equal(resolveBackupIntervalMs('0.5'), 0.5 * 3600 * 1000);
  assert.equal(resolveBackupIntervalMs('999'), MAX_TIMER_DELAY_MS);
  assert.equal(resolveBackupIntervalMs('1e9'), MAX_TIMER_DELAY_MS);
  assert.ok(resolveBackupIntervalMs('999') <= MAX_TIMER_DELAY_MS, '超限值绝不能直接交给 setInterval');
});

test('备份体积文案：KB 与 MB 分档，不再把 245MB 显示成二十多万 KB', () => {
  assert.equal(formatBackupSize(0), '0.0 KB');
  assert.equal(formatBackupSize(512), '0.5 KB');
  assert.equal(formatBackupSize(1023 * 1024), '1023.0 KB');
  assert.equal(formatBackupSize(1024 * 1024), '1.0 MB');
  assert.equal(formatBackupSize(245 * 1024 * 1024), '245.0 MB');
});

test('备份目录体积递归统计：attachments 子目录同样计入', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tcm-backup-size-'));
  try {
    writeFileSync(join(dir, 'tcm.db'), Buffer.alloc(2048));
    mkdirSync(join(dir, 'attachments'));
    writeFileSync(join(dir, 'attachments', 'a.bin'), Buffer.alloc(4096));
    mkdirSync(join(dir, 'attachments', 'nested'));
    writeFileSync(join(dir, 'attachments', 'nested', 'b.bin'), Buffer.alloc(1024));
    assert.equal(backupDirectorySize(dir), 2048 + 4096 + 1024, '顶层数据库 + 二级/三级附件都要算进来');
    assert.equal(backupDirectorySize(join(dir, 'attachments')), 4096 + 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
