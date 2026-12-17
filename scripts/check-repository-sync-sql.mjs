#!/usr/bin/env node
/**
 * 仓储层同步 SQL 棘轮门禁（MySQL 迁移阶段 2）。
 *
 * 目标：把 server/src/repositories 与 server/src/modules/<domain>/repositories 里的
 * 同步 better-sqlite3 访问逐步清零。MySQL 驱动下 `db` 是抛错代理，任何残留的
 * `.prepare()` 都会在实际调用时 500，因此数量必须只减不增。
 *
 * 统计口径（剥注释后按文件计数）：
 * - prepare:      `.prepare(`
 * - transaction:  `.transaction(`
 * - defaultParam: `: Database = db` / `BetterSqliteDatabase = db` / `defaultDb`
 * - syncExport:   `export function xxxSync`（async 函数不计）
 * - raw:          `.raw`（逃生舱，最终必须为 0）
 *
 * 用法：
 *   node scripts/check-repository-sync-sql.mjs                 # 校验（基线外新增/增长即失败）
 *   node scripts/check-repository-sync-sql.mjs --report        # 只打印当前统计
 *   node scripts/check-repository-sync-sql.mjs --write-allowlist # 初始建基线（仅初始化用）
 *   node scripts/check-repository-sync-sql.mjs --prune         # 把基线降到当前值（只降不升）
 *   node scripts/check-repository-sync-sql.mjs --expect-decrease # 本批总量必须严格下降
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'server', 'src');
const REPOS = join(SRC, 'repositories');
const MODULES = join(SRC, 'modules');
const ALLOWLIST = join(ROOT, 'scripts', 'repository-sync-sql-allowlist.json');

const METRICS = [
  { key: 'prepare', label: 'prepare', re: /\.prepare\s*\(/g },
  { key: 'transaction', label: 'transaction', re: /\.transaction\s*\(/g },
  { key: 'defaultParam', label: '默认同步参数', re: /:\s*(?:BetterSqliteDatabase|Database)\s*=\s*(?:db|defaultDb)\b/g },
  { key: 'syncExport', label: '同步导出', re: /export\s+function\s+\w*Sync\b/g },
  { key: 'raw', label: 'raw 逃生舱', re: /\.raw\b/g },
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function listTsFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function moduleRepositoryDirs() {
  if (!existsSync(MODULES)) return [];
  const dirs = [];
  for (const entry of readdirSync(MODULES)) {
    const dir = join(MODULES, entry, 'repositories');
    if (existsSync(dir) && statSync(dir).isDirectory()) dirs.push(dir);
  }
  return dirs;
}

function scan() {
  const files = {};
  const totals = Object.fromEntries(METRICS.map((metric) => [metric.key, 0]));
  const roots = [REPOS, ...moduleRepositoryDirs()];
  for (const root of roots) {
    for (const file of listTsFiles(root)) {
      const rel = relative(SRC, file).replaceAll('\\', '/');
      const source = stripComments(readFileSync(file, 'utf8'));
      const counts = {};
      let dirty = false;
      for (const metric of METRICS) {
        const count = (source.match(metric.re) || []).length;
        counts[metric.key] = count;
        totals[metric.key] += count;
        if (count > 0) dirty = true;
      }
      if (dirty) files[rel] = counts;
    }
  }
  return { files, totals };
}

function readAllowlist() {
  if (!existsSync(ALLOWLIST)) {
    console.error('[repo-sync-sql] 缺少基线文件 scripts/repository-sync-sql-allowlist.json；先执行 --write-allowlist');
    process.exit(1);
  }
  return JSON.parse(readFileSync(ALLOWLIST, 'utf8'));
}

function writeAllowlist(data) {
  writeFileSync(ALLOWLIST, `${JSON.stringify(data, null, 2)}\n`);
}

function sortedFiles(files) {
  return Object.keys(files).sort((a, b) => files[b].prepare - files[a].prepare || a.localeCompare(b));
}

function printReport({ files, totals }) {
  console.log(`[repo-sync-sql] 当前：${Object.keys(files).length} 个文件，` + METRICS.map((m) => `${m.label}=${totals[m.key]}`).join('，'));
  for (const file of sortedFiles(files).slice(0, 20)) {
    const counts = files[file];
    const detail = METRICS.filter((m) => counts[m.key] > 0).map((m) => `${m.label}=${counts[m.key]}`).join(' ');
    console.log(`  ${file}  ${detail}`);
  }
}

const args = new Set(process.argv.slice(2));
const current = scan();

if (args.has('--write-allowlist')) {
  writeAllowlist({
    generatedAt: new Date().toISOString(),
    note: '仓储同步 SQL 棘轮基线：只减不增；迁移完成后应清空。禁止把新增文件或新增计数写入本表。',
    totals: current.totals,
    files: current.files,
  });
  console.log(`[repo-sync-sql] 已写入基线：${Object.keys(current.files).length} 文件，` + METRICS.map((m) => `${m.label}=${current.totals[m.key]}`).join('，'));
  process.exit(0);
}

if (args.has('--report')) {
  printReport(current);
  process.exit(0);
}

const baseline = readAllowlist();

if (args.has('--prune')) {
  for (const file of Object.keys(current.files)) {
    const counts = { ...current.files[file] };
    const previous = baseline.files[file];
    if (previous) {
      for (const metric of METRICS) {
        if ((counts[metric.key] || 0) > (previous[metric.key] || 0)) {
          console.error(`[repo-sync-sql] 拒绝 prune：${file} 的 ${metric.label} 从 ${previous[metric.key]} 增长到 ${counts[metric.key]}`);
          process.exit(1);
        }
      }
    }
  }
  baseline.generatedAt = new Date().toISOString();
  baseline.files = current.files;
  baseline.totals = current.totals;
  writeAllowlist(baseline);
  console.log('[repo-sync-sql] 基线已降到当前值');
  printReport(current);
  process.exit(0);
}

const violations = [];
for (const file of Object.keys(current.files)) {
  const counts = current.files[file];
  const previous = baseline.files[file];
  if (!previous) {
    violations.push(`${file}：基线外新增文件（${METRICS.filter((m) => counts[m.key] > 0).map((m) => `${m.label}=${counts[m.key]}`).join(' ')}）`);
    continue;
  }
  for (const metric of METRICS) {
    const before = previous[metric.key] || 0;
    const now = counts[metric.key] || 0;
    if (now > before) violations.push(`${file}：${metric.label} ${before} → ${now}`);
  }
}
for (const metric of METRICS) {
  if (current.totals[metric.key] > (baseline.totals[metric.key] || 0)) {
    violations.push(`总量 ${metric.label}：${baseline.totals[metric.key] || 0} → ${current.totals[metric.key]}`);
  }
}
if (args.has('--expect-decrease')) {
  const before = baseline.totals.prepare || 0;
  if ((current.totals.prepare || 0) >= before) {
    violations.push(`--expect-decrease：prepare 总量未下降（${before} → ${current.totals.prepare}）`);
  }
}
if (violations.length) {
  console.error('[repo-sync-sql] 发现基线外新增或增长（仓储同步 SQL 只减不增）：');
  for (const violation of violations) console.error(`  - ${violation}`);
  console.error('请把数据访问改为 await database.get/all/run，事务改 asyncDb.tx；不得把新增计数写入基线。');
  process.exit(1);
}

printReport(current);
console.log('[repo-sync-sql] 通过：基线未增长。');
