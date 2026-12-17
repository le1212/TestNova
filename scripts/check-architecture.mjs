#!/usr/bin/env node
/**
 * 分层架构门禁：routes → services → repositories → db；模块化单体模块内 routes → services → domain → repositories。
 *
 * 规则（server/src 内；import 一律按相对路径解析后判定，避免正则误伤）：
 *  - routes/**                  只做 HTTP 适配：禁止 SQL、db.prepare、asyncDb、repositories 直接导入
 *  - services/**                只做用例编排：禁止 SQL、db.prepare、asyncDb.get/all/run（允许 asyncDb.tx）、禁止 import routes/**
 *  - repositories/**            只做数据访问：禁止导入 routes/**、services/** 与 koa
 *  - ai/mcpServer/bot/feishu/wecom/** 适配层：禁止 SQL 与 db.prepare
 *  - db/**                      基础设施层，允许 SQL
 *  - modules/<d>/routes*        同 routes 规则
 *  - modules/<d>/services/**    同 services 规则（允许 asyncDb.tx）
 *  - modules/<d>/domain/**      纯领域层：禁止 koa / db / asyncDb / repositories / services
 *  - modules/<d>/repositories/** 同 repositories 规则
 *  - modules/<d>/index.ts       模块 public API：必须存在、禁止 export *、禁止导出 routes、禁止被跨模块深路径导入
 *  - modules/<d>/public.ts      模块窄契约入口：与 index 同为合法跨模块目标；只允许转发本模块仓储/服务，禁止路由、跨模块与 SQL
 *  - server/src/index.ts        组合根：允许单点引入 modules/<d>/routes* 做 HTTP 路由装配（仅此文件）
 *
 * 存量迁移采用 ratchet：当前违规记录在 scripts/architecture-allowlist.json，
 * 新增违规立即失败；**按规则逐条比对**——已登记文件出现未登记的新规则同样失败。
 * 过渡转发器（TRANSITIONAL_FORWARDERS）允许转发模块深路径，只减不增。
 *
 * 用法：
 *   node scripts/check-architecture.mjs                 # 校验（CI/verify）
 *   node scripts/check-architecture.mjs --write-allowlist # 生成/覆盖基线（仅迁移开始时）
 *   node scripts/check-architecture.mjs --prune        # 移除已清零条目
 *   node scripts/check-architecture.mjs --report        # 只打印当前违规
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = join(process.cwd(), 'server', 'src');
const ALLOWLIST_PATH = join(process.cwd(), 'scripts', 'architecture-allowlist.json');
// 只匹配真实 SQL 形态：裸词 select 可能是业务动作（如自动化步骤 'select'），不能误判。
const SQL_RE = /\b(?:SELECT\b[\s\S]{0,200}?\bFROM\b|SELECT\s+\d|INSERT\s+INTO|UPDATE\s+[A-Za-z_][\w.]*\s+SET|DELETE\s+FROM)\b/i;
const EXPORT_STAR_RE = /export\s*\*\s*from/;

/**
 * 过渡转发器：存量调用方多、本轮不改调用点的旧文件，只做模块 public API 转发。
 * 只减不增；迁移完成后删除条目并把调用方改指 modules/<d>/index.js。
 */
const TRANSITIONAL_FORWARDERS = new Set([
  // 需求域（批次 4a）：旧路径单行转发到 modules/requirements，调用方暂不改点。
  'services/requirementPointMatch.ts',
  'services/requirements/protoPoints.ts',
  // 接口测试域（批次 5a）：旧路径单行转发到 modules/apitest。
  // 自动化域（批次 6a）：旧路径单行转发到 modules/automation。
  // 设置域（批次 7a）：旧路径单行转发到 modules/settings。
  // AI 域（批次 8a）：旧路径单行转发到 modules/ai。
]);

const FROM_RE = /\b(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const SIDE_EFFECT_IMPORT_RE = /^\s*import\s+['"]([^'"]+)['"]/gm;

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.name.endsWith('.ts')) files.push(full);
  }
  return files;
}

/** 去掉注释再匹配，避免文件头说明里的 SQL 关键词造成误报。 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function toPosix(p) {
  return p.split(sep).join('/');
}

/** 解析相对 import 说明符为相对 server/src 的 posix 路径；外部包返回 null。 */
function resolveSpecifier(importerRelPosix, spec) {
  if (!spec.startsWith('.')) return null;
  const dir = importerRelPosix.split('/').slice(0, -1);
  const stack = [...dir];
  for (const seg of spec.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') stack.pop();
    else stack.push(seg);
  }
  return stack.join('/').replace(/\.(ts|js)$/, '');
}

function importSpecifiers(code) {
  const specs = [];
  for (const re of [FROM_RE, DYNAMIC_IMPORT_RE, SIDE_EFFECT_IMPORT_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code)) !== null) if (m[1]) specs.push(m[1]);
  }
  return specs;
}

function moduleOf(relPosix) {
  const parts = relPosix.split('/');
  return parts[0] === 'modules' && parts.length > 2 ? parts[1] : null;
}

function moduleKind(relPosix) {
  const parts = relPosix.split('/');
  if (parts[0] !== 'modules' || parts.length < 3) return null;
  const seg = parts[2];
  if (seg === 'routes.ts' || seg === 'routes') return 'routes';
  if (seg === 'services') return 'services';
  if (seg === 'domain') return 'domain';
  if (seg === 'repositories') return 'repositories';
  if (seg === 'index.ts') return 'index';
  if (seg === 'public.ts') return 'public';
  return 'other';
}

const isRoutesTarget = (t) => t.startsWith('routes/') || /^modules\/[^/]+\/routes(\/|$)/.test(t) || /^modules\/[^/]+\/routes\.ts$/.test(t);
const isServicesTarget = (t) => t.startsWith('services/') || /^modules\/[^/]+\/services(\/|$)/.test(t);
const isRepositoriesTarget = (t) => t.startsWith('repositories/') || /^modules\/[^/]+\/repositories(\/|$)/.test(t);
const isDbTarget = (t) => t === 'db' || t.startsWith('db/');

function violationsOf(relPosix, text, moduleDirs) {
  const parts = relPosix.split('/');
  const area = parts[0];
  const content = stripComments(text);
  const rules = [];
  if (area === 'db') return rules;

  const hasSql = SQL_RE.test(content);
  const hasPrepare = /db\.prepare/.test(content);
  const hasAsyncRead = /asyncDb\.(get|all|run)\b/.test(content);
  const hasAsyncAny = /asyncDb\.(get|all|run|tx)\b/.test(content);
  const importsKoa = /from\s+['"]koa['"]/.test(content) || /\brequire\(\s*['"]koa['"]\s*\)/.test(content);

  const targets = importSpecifiers(content)
    .map((spec) => resolveSpecifier(relPosix, spec))
    .filter((target) => target !== null);
  const importsRepositories = targets.some(isRepositoriesTarget);
  const importsRoutes = targets.some(isRoutesTarget);
  const importsServices = targets.some(isServicesTarget);
  const importsDb = targets.some(isDbTarget);
  const usesAsyncDb = /asyncDb\./.test(content);

  const moduleName = moduleOf(relPosix);
  if (moduleName) {
    const kind = moduleKind(relPosix);

    // 模块必须有唯一 public API
    if (!moduleDirs.get(moduleName)) rules.push('modules.missing-index');

    // 跨模块只允许经对方 index.ts
    for (const target of targets) {
      const targetModule = moduleOf(target);
      if (!targetModule || targetModule === moduleName) continue;
      if (target !== `modules/${targetModule}/index` && target !== `modules/${targetModule}/public`) rules.push('modules.cross-import');
    }

    // 非模块文件（转发器除外）不得深路径导入模块内部
    // 模块 public API 不导出路由：HTTP 装配归组合根，避免 barrel 急切加载 routes 造成环。
    if (kind === 'index') {
      if (EXPORT_STAR_RE.test(content)) rules.push('modules.index-export-star');
      if (importsRoutes) rules.push('modules.index.routes-import');
    }

    if (kind === 'routes') {
      if (hasSql) rules.push('modules.routes.sql');
      if (hasPrepare) rules.push('modules.routes.prepare');
      if (hasAsyncAny) rules.push('modules.routes.async-db');
      if (importsRepositories) rules.push('modules.routes.repository-import');
    } else if (kind === 'services') {
      if (hasSql) rules.push('modules.services.sql');
      if (hasPrepare) rules.push('modules.services.prepare');
      if (hasAsyncRead) rules.push('modules.services.async-db-read');
      if (importsRoutes) rules.push('modules.services.routes-import');
    } else if (kind === 'repositories') {
      if (importsRoutes) rules.push('modules.repositories.routes-import');
      if (importsServices) rules.push('modules.repositories.services-import');
      if (importsKoa) rules.push('modules.repositories.koa-import');
    } else if (kind === 'public') {
      if (hasSql) rules.push('modules.public.sql');
      if (importsRoutes) rules.push('modules.public.routes-import');
      for (const target of targets) {
        const targetModule = moduleOf(target);
        if (targetModule && targetModule !== moduleName) rules.push('modules.public.cross-import');
      }
    } else if (kind === 'domain') {
      if (importsKoa) rules.push('modules.domain.koa-import');
      if (importsDb) rules.push('modules.domain.db-import');
      if (usesAsyncDb) rules.push('modules.domain.async-db');
      if (importsRepositories) rules.push('modules.domain.repository-import');
      if (importsServices) rules.push('modules.domain.service-import');
    }
    return rules;
  }

  // 非 modules 的存量区域
  if (area === 'routes') {
    if (hasSql) rules.push('routes.sql');
    if (hasPrepare) rules.push('routes.prepare');
    if (hasAsyncAny) rules.push('routes.async-db');
    if (importsRepositories) rules.push('routes.repository-import');
  } else if (area === 'services') {
    if (hasSql) rules.push('services.sql');
    if (hasPrepare) rules.push('services.prepare');
    if (hasAsyncRead) rules.push('services.async-db-read');
    if (importsRoutes) rules.push('services.routes-import');
  } else if (area === 'repositories') {
    if (importsRoutes) rules.push('repositories.routes-import');
    if (importsServices) rules.push('repositories.services-import');
    if (importsKoa) rules.push('repositories.koa-import');
  } else if (['ai', 'mcpServer', 'bot', 'feishu', 'wecom'].includes(area)) {
    if (hasSql) rules.push(`${area}.sql`);
    if (hasPrepare) rules.push(`${area}.prepare`);
    if (hasAsyncRead) rules.push(`${area}.async-db-read`);
  }

  // 转发器例外：允许其从 modules 深路径转发（否则按模块 public API 规则阻断）
  if (TRANSITIONAL_FORWARDERS.has(relPosix)) {
    return rules.filter((rule) => !rule.startsWith('modules.'));
  }

  // 非模块文件引用模块内部（合法入口只有 modules/<d>/index）
  // 说明：上面模块分支已 return；这里仅处理全局 routes/services/repositories/adapters。
  for (const target of targets) {
    const targetModule = moduleOf(target);
    if (!targetModule) continue;
    const isCompositionRouter = relPosix === 'index.ts' && new RegExp('^modules/[^/]+/routes(?:/|$)').test(target);
    if (isCompositionRouter) continue;
    if (target !== `modules/${targetModule}/index` && target !== `modules/${targetModule}/public`) rules.push('modules.deep-import');
  }
  return rules;
}

const files = walk(ROOT);
const fileSet = new Set(files.map((full) => toPosix(relative(ROOT, full))));
const moduleNames = new Set();
for (const relPosix of fileSet) {
  const parts = relPosix.split('/');
  if (parts[0] === 'modules' && parts.length > 2) moduleNames.add(parts[1]);
}
const moduleDirs = new Map([...moduleNames].map((name) => [name, fileSet.has(`modules/${name}/index.ts`)]));

const violations = new Map();
for (const full of files) {
  const relPosix = toPosix(relative(ROOT, full));
  const rules = violationsOf(relPosix, readFileSync(full, 'utf8'), moduleDirs);
  if (rules.length) violations.set(relPosix, rules);
}

const mode = process.argv[2];
if (mode === '--report') {
  for (const [file, rules] of violations) console.log(`${file}: ${rules.join(', ')}`);
  const byRule = new Map();
  for (const rules of violations.values()) for (const r of rules) byRule.set(r, (byRule.get(r) || 0) + 1);
  console.log(`\n[architecture] 当前违规文件 ${violations.size} 个`);
  for (const [rule, count] of [...byRule.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${rule}: ${count}`);
  process.exit(0);
}

if (mode === '--write-allowlist') {
  const payload = {
    generatedAt: new Date().toISOString(),
    note: '存量迁移基线：迁完一个文件就从 files 中删除；新增违规不得加入本表。',
    files: Object.fromEntries([...violations.entries()].sort(([a], [b]) => a.localeCompare(b))),
  };
  writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[architecture] 已写入基线：${violations.size} 个文件，${ALLOWLIST_PATH}`);
  process.exit(0);
}

if (mode === '--prune') {
  const payload = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'));
  const removed = Object.keys(payload.files ?? {}).filter((file) => !violations.has(file));
  for (const file of removed) delete payload.files[file];
  payload.generatedAt = new Date().toISOString();
  writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[architecture] 已移除 ${removed.length} 个已清零条目；剩余 ${Object.keys(payload.files ?? {}).length} 个文件。`);
  process.exit(0);
}

if (!existsSync(ALLOWLIST_PATH)) {
  console.error(`[architecture] 缺少基线 ${ALLOWLIST_PATH}，先执行 --write-allowlist。`);
  process.exit(1);
}
const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8')).files ?? {};
const untracked = [];
const tracked = [];
for (const [file, rules] of violations) {
  const recorded = allowlist[file];
  if (!recorded) {
    untracked.push([file, rules]);
    continue;
  }
  tracked.push([file, rules]);
  const added = rules.filter((rule) => !recorded.includes(rule));
  if (added.length) untracked.push([`${file}（已登记规则外新增）`, added]);
}

if (untracked.length) {
  console.error('[architecture] 发现基线外的新增违规（禁止新增 SQL/数据访问到错误层）：');
  for (const [file, rules] of untracked) console.error(`  ${file}: ${rules.join(', ')}`);
  console.error('\n请把数据访问下沉到 repositories/，业务编排放到 services/；模块内按 routes → services → domain → repositories；');
  console.error('跨模块只经 modules/<domain>/index.ts。不得把新增文件或新增规则加入 allowlist。');
  process.exit(1);
}

const stale = Object.keys(allowlist).filter((file) => !violations.has(file));
console.log(`[architecture] 通过：基线内待迁移 ${tracked.length} 个文件${stale.length ? `，可移除 ${stale.length} 个已清零条目` : ''}。`);
if (stale.length) {
  console.log(`  已清零：${stale.slice(0, 12).join(', ')}${stale.length > 12 ? ' …' : ''}`);
}
