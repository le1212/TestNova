/** 定时备份 SQLite 数据库和附件，并按保留策略清理旧备份；审计写入已下沉 modules/platform。 */
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DATABASE_DRIVER, db, DATA_DIR, ATTACH_DIR, BACKUP_DIR } from '../../../db.js';
import { logAudit } from '../../platform/public.js';

const MAX_BACKUPS = 7;

/** setInterval 的延迟是 32 位有符号整数：超过约 24.8 天会被 Node 截成 1ms，退化成疯狂空转（实测会拖垮服务）。 */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;
const DEFAULT_INTERVAL_HOURS = 24;

/** 自动备份间隔：非法或非正值回退默认值，超出定时器上限时钳制到上限。 */
export function resolveBackupIntervalMs(rawHours: string | undefined): number {
  const hours = Number(rawHours ?? DEFAULT_INTERVAL_HOURS);
  const safeHours = Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_INTERVAL_HOURS;
  return Math.min(safeHours * 3600 * 1000, MAX_TIMER_DELAY_MS);
}

/** 备份体积文案：跨 KB/MB 可读，审计留痕与备份列表共用同一口径。 */
export function formatBackupSize(size: number): string {
  const kb = size / 1024;
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb.toFixed(1)} KB`;
}

/** 备份目录总体积（递归）：目录内含 attachments 子目录，只累加顶层文件会漏掉大半体积。 */
export function backupDirectorySize(dir: string): number {
  let size = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    try {
      size += entry.isDirectory() ? backupDirectorySize(join(dir, entry.name)) : statSync(join(dir, entry.name)).size;
    } catch {}
  }
  return size;
}

export function createBackup(): { file: string; size: number } | null {
  if (DATABASE_DRIVER === 'mysql') {
    // 文件级备份只对 SQLite 成立；MySQL 备份必须走 mysqldump/物理备份（见切换清单）。
    console.error('[backup] MySQL 驱动下不支持 SQLite 文件备份，请使用 mysqldump');
    return null;
  }
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '_');
    const dir = join(BACKUP_DIR, `backup_${stamp}`);
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(DATA_DIR, 'tcm.db'), join(dir, 'tcm.db'));
    const attDir = join(dir, 'attachments');
    mkdirSync(attDir, { recursive: true });
    for (const f of readdirSync(ATTACH_DIR)) {
      try { copyFileSync(join(ATTACH_DIR, f), join(attDir, f)); } catch {}
    }
    pruneOld();
    return { file: `backup_${stamp}`, size: backupDirectorySize(dir) };
  } catch (e: any) {
    console.error('[backup] 备份失败:', e.message);
    return null;
  }
}

export function pruneOld() {
  const dirs = readdirSync(BACKUP_DIR)
    .filter((d) => d.startsWith('backup_'))
    .sort();
  while (dirs.length > MAX_BACKUPS) {
    const old = dirs.shift()!;
    rmSync(join(BACKUP_DIR, old), { recursive: true, force: true });
  }
}

export function listBackups() {
  return readdirSync(BACKUP_DIR)
    .filter((d) => d.startsWith('backup_'))
    .sort()
    .reverse()
    .map((d) => ({
      name: d,
      size: backupDirectorySize(join(BACKUP_DIR, d)),
      time: d.replace('backup_', '').replace(/_/g, ' '),
    }));
}

export function startAutoBackup() {
  const interval = resolveBackupIntervalMs(process.env.BACKUP_INTERVAL_HOURS);
  const configured = Number(process.env.BACKUP_INTERVAL_HOURS ?? DEFAULT_INTERVAL_HOURS);
  if (configured * 3600 * 1000 > MAX_TIMER_DELAY_MS) {
    console.warn(`[backup] BACKUP_INTERVAL_HOURS=${process.env.BACKUP_INTERVAL_HOURS} 超出定时器上限，已按 ${(MAX_TIMER_DELAY_MS / 3600000).toFixed(1)} 小时执行`);
  }
  const timer = setInterval(() => {
    const result = createBackup();
    if (result) logAudit('system', 'auto_backup', result.file, `自动备份完成（${formatBackupSize(result.size)}）`);
  }, interval);
  timer.unref?.();
  console.log(`[backup] 自动备份已启用（每 ${(interval / 3600000).toFixed(1)} 小时，保留最近 ${MAX_BACKUPS} 份）`);
}
