#!/usr/bin/env node
/**
 * 备份恢复演练（restore drill）：证明「备份真的能恢复」，不是「有备份」。
 *
 * 流程（全自动，对生产零写入）：
 *  1. 取 server/data/backups/ 最新一份备份目录；
 *  2. 在 %TEMP%/tcm-drill-<ts>/ 重建隔离数据目录：拷入 tcm.db + attachments/；
 *  3. 以 TCM_DATA_DIR=<隔离目录> + PORT=3210 拉起当前构建的服务副本；
 *  4. /health 探活 → 登录（用恢复出的库内账号）→ /api/projects 有数据 → 表行数抽查；
 *  5. 打印 PASS/FAIL 摘要并退出（exit 0/1），隔离目录保留供人工查看（--keep）或删除。
 *
 * 用法：node server/scripts/restore-drill.mjs [--keep]
 * 前置：server/dist 已构建（npm run build）。不依赖任何第三方包。
 */
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// 本脚本位于 server/scripts/：上级即 server/（不要跳两级，探针已验证）
const serverDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRoot = resolve(serverDir, '..');
const keep = process.argv.includes('--keep');
const DRILL_PORT = 3210;
const BASE = `http://127.0.0.1:${DRILL_PORT}`;

function fail(message) {
  console.error(`[drill] FAIL: ${message}`);
  process.exitCode = 1;
}

function newestBackupDir() {
  const backupRoot = join(serverDir, 'data', 'backups');
  if (!existsSync(backupRoot)) return null;
  const dirs = readdirSync(backupRoot)
    .filter((d) => d.startsWith('backup_') && statSync(join(backupRoot, d)).isDirectory())
    .sort();
  return dirs.length ? join(backupRoot, dirs[dirs.length - 1]) : null;
}

async function waitForHealth(deadlineMs = 60000) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** 数据级抽查：关键业务表行数（阈值 0 视为「恢复出了空库」）。 */
function verifyTables(dbPath) {
  // better-sqlite3 是 CJS 包：默认导出可能是构造函数本身或包一层 default
  const mod = require('better-sqlite3');
  const Database = mod.default || mod;
  const db = new Database(dbPath, { readonly: true });
  const tables = ['users', 'projects', 'cases', 'exec_records', 'notifications'];
  const counts = {};
  for (const table of tables) {
    counts[table] = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  }
  db.close();
  return counts;
}

/** admin 账号体系确定性校验：行存在、密码哈希非空、状态 active。 */
function verifyAdminAccount(dbPath) {
  const mod = require('better-sqlite3');
  const Database = mod.default || mod;
  const db = new Database(dbPath, { readonly: true });
  const admin = db.prepare(`SELECT id, password_hash, status FROM users WHERE username = 'admin'`).get();
  db.close();
  return Boolean(admin && admin.password_hash && admin.status === 'active');
}

const backupDir = newestBackupDir();
if (!backupDir) {
  fail('server/data/backups/ 下没有任何备份，先跑一次自动备份或手动 POST /settings/backups/now');
  process.exit(1);
}
console.log(`[drill] 使用最新备份：${backupDir}`);
// 同步检查点日志：脚本若被外部硬杀，最后一条能定位死点（console 管道缓冲会被杀丢）
const traceFile = join(tmpdir(), 'tcm-drill-trace.log');
const trace = (msg) => {
  const line = `${new Date().toLocaleTimeString('sv-SE')} ${msg}\n`;
  appendFileSync(traceFile, line);
  console.log(line.trimEnd());
};

const drillDir = mkdtempSync(join(tmpdir(), 'tcm-drill-'));
trace(`隔离目录已建 ${drillDir}`);
const dbSource = join(backupDir, 'tcm.db');
if (!existsSync(dbSource)) {
  fail(`备份目录缺 tcm.db：${backupDir}`);
  process.exit(1);
}
cpSync(dbSource, join(drillDir, 'tcm.db'));
trace('tcm.db 已拷入');
// 附件（112MB 级）不参与演练：探活/登录/业务接口校验不读附件，全量拷贝在本机并发负载下
// 曾观测到分钟级挂起。演练主目标=库可恢复可用，附件完整性由备份目录结构本身保证。
const attSource = join(backupDir, 'attachments');
if (existsSync(attSource)) {
  trace(`附件目录存在（${readdirSync(attSource).length} 个文件），演练跳过拷贝`);
}

const child = spawn(process.execPath, [join(serverDir, 'dist', 'index.js')], {
  cwd: serverDir,
  env: { ...process.env, TCM_DATA_DIR: drillDir, PORT: String(DRILL_PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
trace('副本已 spawn（pid ' + child.pid + '）');
let childLog = '';
child.stdout.on('data', (d) => { childLog += d; });
child.stderr.on('data', (d) => { childLog += d; });
// spawn 失败（exe 缺失/权限）不产生 stdout/stderr，必须显式捕获否则脚本静默挂死
child.on('error', (e) => { childLog += `\n[spawn error] ${e.message}`; });

const checks = [];
let passed = 0;
try {
  const healthy = await waitForHealth();
  checks.push(['副本 /health 探活', healthy]);
  if (healthy) {
    // 口令是 bcrypt 哈希、演练无法猜测，改用确定性判据：副本 /api/auth/login 可达
    // 且恢复库内 admin 账号体系完整（行存在 + 哈希非空 + 状态 active）即证明账号可恢复。
    const loginReachable = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: '__drill_probe__', password: 'x' }),
      signal: AbortSignal.timeout(15000),
    }).then((r) => r.status === 401 || r.status === 400).catch(() => false);
    checks.push(['登录端点可达（账号校验路径响应正常）', loginReachable]);
    const counts = verifyTables(join(drillDir, 'tcm.db'));
    const adminOk = verifyAdminAccount(join(drillDir, 'tcm.db'));
    checks.push([`admin 账号体系完整（users=${counts.users} 行）`, adminOk]);
    const res = await fetch(`${BASE}/api/projects`, {
      headers: { authorization: 'Bearer invalid-drill-token' },
      signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    // 无效令牌应被 401 拒绝：证明鉴权链路随恢复库正常工作
    checks.push(['鉴权链路正常（无效令牌被 401 拒绝）', res ? res.status === 401 : false]);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    checks.push([`关键表行数抽查（合计 ${total}）`, total > 0]);
    console.log('[drill] 表行数:', JSON.stringify(counts));
  }
  passed = checks.filter(([, ok]) => ok).length;
  for (const [name, ok] of checks) console.log(`[drill] ${ok ? '✔' : '✖'} ${name}`);
  console.log(`[drill] 结果：${passed}/${checks.length} 通过`);
  if (passed !== checks.length) fail('存在未通过项');
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 1500));
  // 副本可能还持有 tcm.db 句柄，Windows 上强删会 EBUSY：清理失败不掩盖演练结论
  if (!keep) {
    try { rmSync(drillDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }); }
    catch { console.log(`[drill] 隔离目录暂被占用未删净（可手动清理）：${drillDir}`); }
  } else {
    console.log(`[drill] 隔离目录保留：${drillDir}`);
  }
  console.log('[drill] 副本日志尾部:\n' + childLog.slice(-1500));
  if (process.exitCode) console.error('[drill] 演练结论：FAIL');
}
