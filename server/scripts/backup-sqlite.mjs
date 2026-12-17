/**
 * SQLite 冷备（迁移前基线）：必须用 SQLite 在线备份 API，不能直接 copyFileSync。
 *
 * WAL 模式下 -wal 文件里可能有尚未 checkpoint 的已提交事务（本库当前 7.6MB），
 * 直接复制主文件会得到「缺少最新事务」甚至不一致的快照。
 * db.backup() 由 SQLite 内部保证一致性，备份期间源库仍可读写。
 *
 * 用法（在仓库根目录）：
 *   node server/scripts/backup-sqlite.mjs [源库路径] [输出目录]
 * 默认：server/data/tcm.db → server/data/backups-migration/tcm-pre-mysql-<时间戳>.db
 *
 * 退出码：0 = 备份且校验通过；1 = 校验失败（integrity_check 非 ok 或表数量不一致）。
 */
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const sourcePath = resolve(process.argv[2] || join(process.cwd(), 'server/data/tcm.db'));
const outDir = resolve(process.argv[3] || join(process.cwd(), 'server/data/backups-migration'));
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
const destPath = join(outDir, `tcm-pre-mysql-${stamp}.db`);

mkdirSync(outDir, { recursive: true });
// 备份文件是迁移回滚的最后一道保险，已存在时拒绝覆盖而不是静默替换。
if (existsSync(destPath)) {
  console.error(`备份文件已存在，拒绝覆盖：${destPath}`);
  process.exit(1);
}

const source = new Database(sourcePath, { readonly: true });
const sourceTables = source.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n;
await source.backup(destPath);
source.close();

const copy = new Database(destPath, { readonly: true });
const integrity = copy.pragma('integrity_check', { simple: true });
const copyTables = copy.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n;
copy.close();

const sizeMb = Number((statSync(destPath).size / 1024 / 1024).toFixed(1));
const ok = integrity === 'ok' && copyTables === sourceTables;
console.log(JSON.stringify({
  ok,
  source: sourcePath,
  backup: destPath,
  size_mb: sizeMb,
  integrity,
  tables: { source: sourceTables, backup: copyTables },
}, null, 2));
if (!ok) process.exitCode = 1;
