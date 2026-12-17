#!/usr/bin/env node
/**
 * 前端分层架构门禁（Feature-based / Feature-Sliced Design，见 AGENTS.md §2.10、docs/frontend-architecture.md、ADR-0003）。
 *
 * 规则（web/src 内，按路径归属层，违规即阻断「新增」；存量以 allowlist 作迁移基线）：
 *  - 反向 / 跨层跳跃 import：下层不得 import 上层（app > pages > widgets > features > entities > shared）
 *  - 同层跨切片深路径 import：features/a 直接 import features/b/ui/x（须经 b 的 index.ts public API）
 *  - 切片缺少 index.ts：features/entities/widgets 下每个切片必须有无 `export *` 的 public API
 *  - shared/** 依赖业务层：shared 只能向下（本身即最底层，实际表现为 import 任何业务层即违规）
 *  - 层内引用存量技术目录：pages/features/entities/widgets 引用 components/hooks/utils/services/根 api.ts/store.ts
 *  - 任意层内直接使用 http：数据访问必须收口到切片 api 段（pages 与 ui 段为硬违规）
 *  - pages 内联 setInterval 轮询（服务端状态收口到 model/ hook）
 *  - 切片 index.ts 使用 export *（public API 必须显式具名导出）
 *  - 禁止新建技术类型平铺目录（components / hooks / utils / services / modules）与新的顶层入口
 *  - 重复实现公共能力（errorText / clipboard / 标签映射）不作机器判定，留 /code-review（避免误报噪音）
 *
 * 存量迁移采用 ratchet：当前违规记录在 scripts/frontend-architecture-allowlist.json，
 * 新增违规立即失败；**按规则逐条比对**——已登记文件出现未登记的新规则同样失败。
 * 迁移完成的文件从 allowlist 移除后不可回潮。
 *
 * 用法：
 *   node scripts/check-frontend-architecture.mjs                  # 校验（CI/verify）
 *   node scripts/check-frontend-architecture.mjs --write-allowlist  # 生成/覆盖基线（仅迁移开始时）
 *   node scripts/check-frontend-architecture.mjs --prune          # 移除已清零条目
 *   node scripts/check-frontend-architecture.mjs --report         # 只打印当前违规
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = join(process.cwd(), 'web', 'src');
const ALLOWLIST_PATH = join(process.cwd(), 'scripts', 'frontend-architecture-allowlist.json');

/** 层 → 秩（秩越大越靠上，只能向下 import：srcRank >= tgtRank）。 */
const LAYERS = { app: 6, pages: 5, widgets: 4, features: 3, entities: 2, shared: 1 };
/** React.lazy 的默认导出目标（懒加载必须 default），在扫描前预计算。 */
const LAZY_TARGETS = new Set();
/** 有「切片」概念、需做同层跨切片隔离的层。 */
const SLICED_LAYERS = new Set(['features', 'entities', 'widgets']);
const ALL_SLICED_LAYERS = ['features', 'entities', 'widgets'];
/** 禁止新建的技术类型平铺目录（存量作基线，新增即违规）。 */
const FORBIDDEN_DIRS = new Set(['components', 'hooks', 'utils', 'services', 'modules']);
/** 允许存在的存量顶层入口（不在五层内，但迁移期不阻断；新名字一律拒绝）。 */
const LEGACY_ROOTS = new Set([
  'App.tsx', 'main.tsx', 'api.ts', 'store.ts', 'global.css', 'vite-env.d.ts',
  'styles', 'vendor', 'components', 'hooks', 'utils', 'services', 'modules',
]);
/** 层内禁止引用的存量技术落点（其余 legacy 目标如 styles/vendor 放行）。 */
const LEGACY_TARGET_RE = /^(?:components|hooks|utils|services|modules)\/|^(?:api|store)$/;

const HTTP_CALL_RE = /\bhttp\s*\.\s*(get|post|put|patch|delete)\s*\(/;
const SET_INTERVAL_RE = /\bsetInterval\s*\(/;
const EXPORT_STAR_RE = /export\s*\*\s*from/;
/** shared/ui 只允许具名导入 public API（index），默认导入一律阻断。 */
const SHARED_UI_DEFAULT_IMPORT_RE = /\bimport\s+(?:type\s+)?[A-Za-z_$][\w$]*\s*(?:,\s*\{[^}]*\}\s*)?from\s*['"][^'"]*shared\/ui(?:\/index)?['"]/;
/** shared/ui 组件统一具名导出，禁止再引入默认导出。 */
const EXPORT_DEFAULT_RE = /^\s*export\s+default\s/m;
/** 抓取模块说明符：`import/export ... from 'x'`、动态 `import('x')`、副作用 `import 'x'`。 */
const FROM_RE = /\b(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const SIDE_EFFECT_IMPORT_RE = /^\s*import\s+['"]([^'"]+)['"]/gm;

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(full);
  }
  return files;
}

/** 去掉注释再匹配，避免文件头说明里的关键词造成误报。 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function toPosix(p) {
  return p.split(sep).join('/');
}

/** 把文件相对路径（posix）归入层：返回 { layer, rank, slice } 或 legacy。 */
function classify(relPosix) {
  const parts = relPosix.split('/');
  const layer = parts[0];
  if (LAYERS[layer] === undefined) return { legacy: true, parts };
  return { legacy: false, layer, rank: LAYERS[layer], slice: parts[1] || '', parts };
}

/** 解析相对 import 说明符为相对 src 根的 posix 路径；外部包/别名返回 null。 */
function resolveSpecifier(importerRelPosix, spec) {
  if (!spec.startsWith('.')) return null;
  const dir = importerRelPosix.split('/').slice(0, -1);
  const stack = [...dir];
  for (const seg of spec.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') stack.pop();
    else stack.push(seg);
  }
  return stack.join('/').replace(/\.(ts|tsx|js|jsx)$/, '');
}

/** 抽出一个文件所有内部模块说明符。 */
function importSpecifiers(code) {
  const specs = [];
  for (const re of [FROM_RE, DYNAMIC_IMPORT_RE, SIDE_EFFECT_IMPORT_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code)) !== null) if (m[1]) specs.push(m[1]);
  }
  return specs;
}

/** 切片是否已有 public API（index.ts / index.tsx）。 */
function hasSliceIndex(fileSet, layer, slice) {
  return fileSet.has(`${layer}/${slice}/index.ts`) || fileSet.has(`${layer}/${slice}/index.tsx`);
}

/** 判定一个文件的违规规则集合。 */
function violationsOf(relPosix, rawText, fileSet) {
  const src = classify(relPosix);
  const code = stripComments(rawText);
  const rules = new Set();

  // 顶层入口只允许存量白名单；技术平铺目录内的新增文件同样阻断
  if (src.legacy && !LEGACY_ROOTS.has(src.parts[0])) rules.add('unknown-top-level');
  if (FORBIDDEN_DIRS.has(src.parts[0])) rules.add('forbidden-dir');

  // 页面 / ui 段：禁止直接 http、禁止 setInterval 轮询
  const inUiSegment = src.parts.includes('ui');
  if (src.layer === 'pages' || inUiSegment) {
    if (HTTP_CALL_RE.test(code)) rules.add('http-in-ui-or-page');
  }
  if (src.layer === 'pages' && SET_INTERVAL_RE.test(code)) rules.add('page-setinterval');

  // 切片 public API 禁止 export *，且必须是具名导出（禁止默认导出）。
  // 例外：pages/** 的 index 是 React.lazy 的默认导出目标；vendor/** 是原样引入的第三方代码。
  const baseName = (src.parts[src.parts.length - 1] || '').replace(/\.(ts|tsx)$/, '');
  const lazyEntry = relPosix.startsWith('pages/') || LAZY_TARGETS.has(`${src.layer}/${src.slice}`);
  const vendored = relPosix.startsWith('vendor/');
  if (baseName === 'index' && !lazyEntry && !vendored) {
    if (EXPORT_STAR_RE.test(code)) rules.add('index-export-star');
    if (EXPORT_DEFAULT_RE.test(code) || /export\s*\{\s*default\s*\}\s*(?:from|;)/.test(code)) rules.add('index-default-export');
  }

  // shared/ui：只经 index 具名导入；组件统一具名导出
  const inSharedUi = relPosix.startsWith('shared/ui/');
  if (!inSharedUi && SHARED_UI_DEFAULT_IMPORT_RE.test(code)) rules.add('shared-ui-default-import');
  if (inSharedUi && baseName !== 'index' && EXPORT_DEFAULT_RE.test(code)) {
    rules.add('shared-ui-default-export');
  }

  // 切片必须存在 index.ts（public API）
  if (!src.legacy && SLICED_LAYERS.has(src.layer) && src.slice && !hasSliceIndex(fileSet, src.layer, src.slice)) {
    rules.add('slice-missing-index');
  }

  // 层内数据访问：除 api 段外一律不得直接调用 http（pages 由 http-in-ui-or-page 覆盖）
  if (!src.legacy && src.layer !== 'pages' && HTTP_CALL_RE.test(code) && !src.parts.includes('api')) {
    rules.add('http-outside-api');
  }

  // import 依赖方向
  if (!src.legacy) {
    for (const spec of importSpecifiers(code)) {
      const resolved = resolveSpecifier(relPosix, spec);
      if (resolved === null) continue; // 外部包
      const tgt = classify(resolved);
      if (tgt.legacy) {
        // 层内引用存量技术目录 / 根 api、store：迁移期基线，新增即阻断
        if (LEGACY_TARGET_RE.test(resolved)) rules.add('legacy-layer-import');
        continue;
      }

      // shared/ui 深路径导入：一律走 ../shared/ui public API
      if (!inSharedUi && resolved.startsWith('shared/ui/') && resolved !== 'shared/ui/index') {
        rules.add('shared-ui-deep-import');
      }

      // 反向 / 跨层跳跃：下层 import 上层
      if (src.rank < tgt.rank) {
        rules.add('import-upward');
        continue;
      }

      // 跨切片深路径：无论同层还是跨层，进别家切片一律走对方 index.ts（public API）
      const tgtSliced = SLICED_LAYERS.has(tgt.layer) && Boolean(tgt.slice);
      const sameSlice = SLICED_LAYERS.has(src.layer) && src.layer === tgt.layer && src.slice === tgt.slice;
      if (tgtSliced && !sameSlice) {
        const sliceRoot = `${tgt.layer}/${tgt.slice}`;
        const viaIndex = resolved === sliceRoot || resolved === `${sliceRoot}/index`;
        if (!viaIndex) rules.add('slice-cross-deep');
      }
    }
  }

  return [...rules];
}

const files = walk(ROOT);
const fileSet = new Set(files.map((full) => toPosix(relative(ROOT, full))));

// 预计算 React.lazy 目标：这些切片 index 必须保留默认导出，不算违规。
for (const full of files) {
  const relPosix = toPosix(relative(ROOT, full));
  const code = stripComments(readFileSync(full, 'utf8'));
  for (const match of code.matchAll(/\blazy\(\s*\(\s*\)\s*=>\s*import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const resolved = resolveSpecifier(relPosix, match[1]);
    if (resolved) LAZY_TARGETS.add(resolved);
  }
}

const violations = new Map();
for (const full of files) {
  const relPosix = toPosix(relative(ROOT, full));
  const rules = violationsOf(relPosix, readFileSync(full, 'utf8'), fileSet);
  if (rules.length) violations.set(relPosix, rules);
}

const mode = process.argv[2];
if (mode === '--report') {
  for (const [file, rules] of violations) console.log(`${file}: ${rules.join(', ')}`);
  const byRule = new Map();
  for (const rules of violations.values()) for (const r of rules) byRule.set(r, (byRule.get(r) || 0) + 1);
  console.log(`\n[frontend-arch] 当前违规文件 ${violations.size} 个`);
  for (const [rule, count] of [...byRule.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${rule}: ${count}`);
  process.exit(0);
}

if (mode === '--write-allowlist') {
  const payload = {
    generatedAt: new Date().toISOString(),
    note: '前端分层迁移基线：迁完一个文件就从 files 中删除；新增违规不得加入本表。规则见 AGENTS.md §2.10。',
    files: Object.fromEntries([...violations.entries()].sort(([a], [b]) => a.localeCompare(b))),
  };
  writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[frontend-arch] 已写入基线：${violations.size} 个文件，${ALLOWLIST_PATH}`);
  process.exit(0);
}

if (mode === '--prune') {
  const payload = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'));
  const removed = Object.keys(payload.files ?? {}).filter((file) => !violations.has(file));
  for (const file of removed) delete payload.files[file];
  payload.generatedAt = new Date().toISOString();
  writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[frontend-arch] 已移除 ${removed.length} 个已清零条目；剩余 ${Object.keys(payload.files ?? {}).length} 个文件。`);
  process.exit(0);
}

if (!existsSync(ALLOWLIST_PATH)) {
  console.error(`[frontend-arch] 缺少基线 ${ALLOWLIST_PATH}，先执行 --write-allowlist。`);
  process.exit(1);
}
const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8')).files ?? {};
const untracked = [];
let trackedCount = 0;
for (const [file, rules] of violations) {
  const recorded = allowlist[file];
  if (!recorded) {
    untracked.push([file, rules]);
    continue;
  }
  trackedCount += 1;
  // 逐规则棘轮：已登记文件出现未登记的新规则 = 新增违规
  const added = rules.filter((rule) => !recorded.includes(rule));
  if (added.length) untracked.push([`${file}（已登记规则外新增）`, added]);
}

if (untracked.length) {
  console.error('[frontend-arch] 发现基线外的新增违规（违反 AGENTS.md §2.10 前端分层架构）：');
  for (const [file, rules] of untracked) console.error(`  ${file}: ${rules.join(', ')}`);
  console.error('\n修复指引：依赖只能上层→下层；跨切片走对方 index.ts；数据访问收口到切片 api/，');
  console.error('服务端状态（轮询/重试/缓存）收口到 model/ hook；shared 不放业务；pages 只装配。');
  console.error('不得把新增文件或新增规则加入 allowlist。详见 docs/frontend-architecture.md。');
  process.exit(1);
}

const stale = Object.keys(allowlist).filter((file) => !violations.has(file));
console.log(`[frontend-arch] 通过：基线内待迁移 ${trackedCount} 个文件${stale.length ? `，可移除 ${stale.length} 个已清零条目` : ''}。`);
if (stale.length) {
  console.log(`  可删基线（已清零，跑 --prune 或手动删除）：${stale.slice(0, 12).join(', ')}${stale.length > 12 ? ' …' : ''}`);
}
