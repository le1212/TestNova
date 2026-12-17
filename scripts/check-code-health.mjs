#!/usr/bin/env node
/**
 * 代码健康门禁（见 AGENTS.md §2.11、docs/code-health.md）。
 *
 * 检查项：
 *  - 前端 / 后端 import 图循环依赖（新增环阻断，存量环进入棘轮 allowlist）
 *  - 重复定义模式：状态标签、开放缺陷状态、错误文案提取、剪贴板、权限判断、dayjs
 *  - 文件规模：页面 300、前端 feature/component 400、service/repository 600、route 300、AI 适配层 600
 *    （超限文件只减不增；允许 5 行容差，用于去重收口时新增 import 等小改动）
 *  - service 单文件导出函数 >30
 *
 * 用法：
 *   node scripts/check-code-health.mjs                  # 校验（verify 使用）
 *   node scripts/check-code-health.mjs --report         # 只打印当前状态，不阻断
 *   node scripts/check-code-health.mjs --write-allowlist # 生成/覆盖基线（仅迁移开始时）
 *   node scripts/check-code-health.mjs --prune          # 移除已清零条目
 *
 * 未使用 import/变量不在此脚本判定：需要 ESLint 或 tsc noUnusedLocals，
 * 当前 web tsconfig 明确关闭，后续单独接入。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const ALLOWLIST_PATH = path.join(ROOT, 'scripts', 'code-health-allowlist.json');

const FROM_RE = /\b(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g;
const DYN_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const SIDE_RE = /^\s*import\s+['"]([^'"]+)['"]/gm;

const PATTERNS = [
  ['status-label', /const\s+(STATUS_LABEL|STATUS_LABELS)\s*[:=]/g],
  ['open-defect-statuses', /const\s+OPEN_DEFECT_STATUSES\s*[:=]/g],
  ['clipboard-write-text', /navigator\.clipboard\.writeText/g],
  // 错误文案统一走 shared/lib/errorText；同时覆盖 .error 与 .message 两种历史写法。
  ['error-response-extraction', /response\?\.data\?\.(?:error|message)|response\.data\.(?:error|message)/g],
  // 系统管理员判定统一走 auth.isSystemAdminUser；只匹配真实布尔判定，避免类型字段/赋值误报。
  ['admin-role-check', /role\s*===\s*'admin'|\bis_system_admin\s*===\s*true/g],
  ['dayjs-format-call', /dayjs\([^)]+\)\.format\(/g],
];

const SIZE_RULES = [
  ['web/src/pages', 300],
  ['web/src/features', 400],
  ['web/src/components', 400],
  ['server/src/services', 600],
  ['server/src/repositories', 600],
  ['server/src/routes', 300],
  ['server/src/ai', 600],
  ['server/src/modules', 600],
];

/** 重复模式的事实源/协议例外：不参与"重复定义"计数。 */
const DUPLICATE_EXEMPT = new Set([
  'web/src/shared/api/client.ts', // 全局 axios 拦截器与上传错误出口（原 web/src/api.ts，现为转发入口）
  'web/src/pages/McpAuthorize.tsx', // OAuth error_description 协议字段
  'server/src/auth.ts', // 平台系统管理员判定唯一入口 isSystemAdminUser（其余文件必须调用它）
]);

function walk(dir, exts = ['.ts', '.tsx']) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, exts));
    else if (exts.includes(path.extname(entry.name))) out.push(full);
  }
  return out;
}

function stripExt(file) {
  return file.replace(/\.(ts|tsx|js|jsx)$/, '');
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

function specsOf(text) {
  const out = [];
  for (const re of [FROM_RE, DYN_RE, SIDE_RE]) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(text)) !== null) out.push(match[1]);
  }
  return out;
}

function buildGraph(files) {
  const known = new Set(files.map((file) => stripExt(path.resolve(file))));
  const graph = new Map();
  for (const file of files) {
    const node = stripExt(path.resolve(file));
    const deps = new Set();
    for (const spec of specsOf(fs.readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) continue;
      const base = stripExt(path.resolve(path.dirname(file), spec));
      const target = [base, `${base}/index`].find((candidate) => known.has(candidate));
      if (target && target !== node) deps.add(target);
    }
    graph.set(node, deps);
  }
  return graph;
}

/** Tarjan SCC：返回长度 >1 或自环的环。 */
function findCycles(graph) {
  let index = 0;
  const stack = [];
  const onStack = new Set();
  const indices = new Map();
  const low = new Map();
  const result = [];

  function visit(node) {
    indices.set(node, index);
    low.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);

    for (const dep of graph.get(node) || []) {
      if (!indices.has(dep)) {
        visit(dep);
        low.set(node, Math.min(low.get(node), low.get(dep)));
      } else if (onStack.has(dep)) {
        low.set(node, Math.min(low.get(node), indices.get(dep)));
      }
    }

    if (low.get(node) !== indices.get(node)) return;
    const component = [];
    let item;
    do {
      item = stack.pop();
      onStack.delete(item);
      component.push(item);
    } while (item !== node);
    if (component.length > 1 || (graph.get(node) || new Set()).has(node)) result.push(component);
  }

  for (const node of graph.keys()) if (!indices.has(node)) visit(node);
  return result;
}

function sizeLimit(relPath) {
  // 模块内路由适配层沿用 route 阈值 300；模块其他文件默认 600。
  if (relPath.startsWith('server/src/modules/')) {
    const parts = relPath.split('/');
    if (parts[4] === 'routes' || parts[4] === 'routes.ts') return 300;
    return 600;
  }
  for (const [prefix, limit] of SIZE_RULES) {
    if (relPath === prefix || relPath.startsWith(`${prefix}/`)) return limit;
  }
  return 600;
}

function collect() {
  const frontendFiles = walk(path.join(ROOT, 'web/src'));
  const backendFiles = [
    ...walk(path.join(ROOT, 'server/src/services')),
    ...walk(path.join(ROOT, 'server/src/repositories')),
    ...walk(path.join(ROOT, 'server/src/modules')),
  ];

  const cycles = [];
  for (const [scope, files] of [['frontend', frontendFiles], ['backend', backendFiles]]) {
    for (const component of findCycles(buildGraph(files))) {
      const names = component.map((file) => rel(file)).sort();
      cycles.push({ scope, key: `${scope}|${names.join('|')}`, files: names });
    }
  }

  const sourceFiles = [
    ...frontendFiles,
    ...walk(path.join(ROOT, 'server/src')),
    ...walk(path.join(ROOT, 'scripts'), ['.mjs']),
  ];

  const duplicateFiles = sourceFiles.filter((file) => {
    const relPath = rel(file);
    return !relPath.startsWith('web/src/shared/lib/') && !DUPLICATE_EXEMPT.has(relPath);
  });
  const duplicates = {};
  for (const [name, regex] of PATTERNS) {
    const hits = {};
    for (const file of duplicateFiles) {
      const text = fs.readFileSync(file, 'utf8');
      const matches = text.match(new RegExp(regex.source, 'g'));
      if (matches?.length) hits[rel(file)] = matches.length;
    }
    if (Object.keys(hits).length) duplicates[name] = hits;
  }

  const oversized = {};
  for (const file of sourceFiles) {
    const relPath = rel(file);
    const lines = fs.readFileSync(file, 'utf8').split('\n').length;
    const limit = sizeLimit(relPath);
    if (lines > limit) oversized[relPath] = { lines, limit };
  }

  const serviceExports = {};
  for (const file of [...walk(path.join(ROOT, 'server/src/services'), ['.ts']), ...walk(path.join(ROOT, 'server/src/modules'), ['.ts'])]) {
    const relPath = rel(file);
    const parts = relPath.split('/');
    const isGlobalTopLevel = relPath.startsWith('server/src/services/') && parts.length === 4;
    const isModuleService = relPath.startsWith('server/src/modules/') && parts.length === 6 && parts[4] === 'services';
    if (!isGlobalTopLevel && !isModuleService) continue;
    const text = fs.readFileSync(file, 'utf8');
    const count = (text.match(/^export\s+(async\s+)?function\s+/gm) || []).length;
    if (count > 30) serviceExports[relPath] = count;
  }

  return { cycles, duplicates, oversized, serviceExports };
}

function writeAllowlist(current) {
  const payload = {
    generatedAt: new Date().toISOString(),
    note: '代码健康迁移基线：环/重复/超限只减不增；新增违规不得加入本表。规则见 AGENTS.md §2.11、docs/code-health.md。',
    cycles: Object.fromEntries(current.cycles.map((cycle) => [cycle.key, cycle.files])),
    duplicates: current.duplicates,
    oversized: current.oversized,
    serviceExports: current.serviceExports,
  };
  fs.writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[code-health] 已写入基线：${ALLOWLIST_PATH}`);
}

function report(current) {
  console.log(`[code-health] 前端/后端环：${current.cycles.length}`);
  for (const cycle of current.cycles) console.log(`  ${cycle.key}`);
  for (const [name, hits] of Object.entries(current.duplicates)) {
    console.log(`[code-health] 重复模式 ${name}：${Object.keys(hits).length} 文件`);
  }
  console.log(`[code-health] 超限文件：${Object.keys(current.oversized).length}`);
  console.log(`[code-health] service 导出 >30：${Object.keys(current.serviceExports).length}`);
}

function main() {
  const current = collect();
  const mode = process.argv[2];

  if (mode === '--report') {
    report(current);
    return;
  }
  if (mode === '--write-allowlist') {
    writeAllowlist(current);
    return;
  }
  if (mode === '--prune') {
    const payload = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
    const cycleKeys = new Set(current.cycles.map((cycle) => cycle.key));
    payload.cycles = Object.fromEntries(Object.entries(payload.cycles || {}).filter(([key]) => cycleKeys.has(key)));
    payload.duplicates = Object.fromEntries(
      Object.entries(payload.duplicates || {})
        .map(([name, hits]) => [name, Object.fromEntries(Object.entries(hits).filter(([file]) => current.duplicates[name]?.[file]))])
        .filter(([, hits]) => Object.keys(hits).length),
    );
    payload.oversized = Object.fromEntries(
      Object.entries(payload.oversized || {}).filter(([file]) => current.oversized[file]),
    );
    payload.serviceExports = Object.fromEntries(
      Object.entries(payload.serviceExports || {}).filter(([file]) => current.serviceExports[file]),
    );
    fs.writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(`[code-health] 已清理清零条目：${ALLOWLIST_PATH}`);
    return;
  }

  if (!fs.existsSync(ALLOWLIST_PATH)) {
    console.error(`[code-health] 缺少基线 ${ALLOWLIST_PATH}，先执行 --write-allowlist。`);
    process.exit(1);
  }
  const allowlist = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
  const failures = [];

  const allowedCycles = allowlist.cycles || {};
  for (const cycle of current.cycles) {
    if (!allowedCycles[cycle.key]) failures.push(`新增循环依赖：${cycle.key}`);
  }

  for (const [name, hits] of Object.entries(current.duplicates)) {
    const allowed = allowlist.duplicates?.[name] || {};
    for (const [file, count] of Object.entries(hits)) {
      if (!allowed[file]) failures.push(`新增重复定义（${name}）：${file}`);
      else if (count > allowed[file]) failures.push(`重复定义增加（${name}）：${file} ${allowed[file]} -> ${count}`);
    }
  }

  for (const [file, info] of Object.entries(current.oversized)) {
    const allowed = allowlist.oversized?.[file];
    if (!allowed) {
      if (info.lines > info.limit + 5) failures.push(`新增超限文件：${file} ${info.lines} 行（阈值 ${info.limit}）`);
    } else if (info.lines > allowed.lines + 5) failures.push(`超限文件继续增长：${file} ${allowed.lines} -> ${info.lines} 行`);
  }

  for (const [file, count] of Object.entries(current.serviceExports)) {
    const allowed = allowlist.serviceExports?.[file];
    if (!allowed) failures.push(`新增 service 导出超限：${file} ${count} 个（阈值 30）`);
    else if (count > allowed) failures.push(`service 导出继续增长：${file} ${allowed} -> ${count}`);
  }

  if (failures.length) {
    console.error('[code-health] 发现基线外的新增问题（违反 AGENTS.md §2.11）：');
    for (const failure of failures) console.error(`  ${failure}`);
    console.error('\n修复指引：禁止新增循环依赖；重复定义先复用已有事实源；超限文件只减不增。');
    process.exit(1);
  }

  console.log(
    `[code-health] 通过：环 ${current.cycles.length}（基线内）、重复模式 ${Object.keys(current.duplicates).length} 类、超限文件 ${Object.keys(current.oversized).length} 个、service 导出超限 ${Object.keys(current.serviceExports).length} 个。`,
  );
}

main();
