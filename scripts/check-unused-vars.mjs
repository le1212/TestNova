/**
 * 未使用变量检查（棘轮门禁）：TypeScript AST 判定 const/let/var 绑定、函数参数与 catch 变量是否被引用。
 *
 * 口径：
 * - 只扫 web/src 与 server/src；跳过 node_modules/dist/.d.ts；
 * - `_` 前缀参数、导出变量（public API）不计；
 * - 同一标识符在类型位置出现也算引用（保守，避免误报）；
 * - 基线 scripts/unused-vars-allowlist.json 只减不增：新增文件或单文件计数上升即阻断。
 *
 * 用法：node scripts/check-unused-vars.mjs [--report|--write-allowlist|--prune]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = process.cwd();
const require = createRequire(import.meta.url);
const ts = require(path.join(ROOT, 'server', 'node_modules', 'typescript'));

const ALLOWLIST_PATH = path.join(ROOT, 'scripts', 'unused-vars-allowlist.json');
const TARGETS = ['web/src', 'server/src'];
const EXCLUDE_DIRS = new Set(['node_modules', 'dist', '.git']);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
      continue;
    }
    if (!/\.tsx?$/.test(entry.name) || entry.name.endsWith('.d.ts')) continue;
    out.push(path.join(dir, entry.name));
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

function isExported(node) {
  let current = node.parent;
  while (current) {
    if (ts.isVariableStatement(current)) {
      return Boolean(current.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
    }
    if (ts.isExpressionStatement(current) || ts.isBlock(current)) return false;
    current = current.parent;
  }
  return false;
}

/** 返回该文件里未被引用的变量名（保持声明顺序，去重）。 */
function findUnused(file, text) {
  const scriptKind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind);

  const declarations = [];
  const references = [];

  function visit(node) {
    if (ts.isIdentifier(node)) {
      // 跳过声明自身的 name 节点由下一步过滤（位置比对）
      references.push(node);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      declarations.push(node.name);
    }
    if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      // 构造器参数属性（public/private/protected/readonly）是类字段的一部分，
      // 赋值由 TS 隐式生成，不能按普通参数判定未使用。
      const modifiers = node.modifiers || [];
      const isPropertyParameter = modifiers.some((m) => [
        ts.SyntaxKind.PublicKeyword,
        ts.SyntaxKind.PrivateKeyword,
        ts.SyntaxKind.ProtectedKeyword,
        ts.SyntaxKind.ReadonlyKeyword,
      ].includes(m.kind));
      if (!isPropertyParameter) declarations.push(node.name);
    }
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) {
      declarations.push(node.name);
    }
    if (ts.isCatchClause(node) && node.variableDeclaration && ts.isIdentifier(node.variableDeclaration.name)) {
      declarations.push(node.variableDeclaration.name);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);

  const unused = [];
  const seen = new Set();
  for (const nameNode of declarations) {
    const name = nameNode.text;
    if (!name || name.startsWith('_') || name === 'this') continue;
    if (seen.has(name)) continue;
    if (isExported(nameNode)) continue;
    const used = references.some((ref) => ref.text === name && ref.pos !== nameNode.pos);
    if (!used) {
      seen.add(name);
      unused.push(name);
    }
  }
  return unused;
}

const mode = process.argv[2];
const results = new Map();

for (const target of TARGETS) {
  for (const file of walk(path.join(ROOT, target))) {
    const text = fs.readFileSync(file, 'utf8');
    const unused = findUnused(file, text);
    if (unused.length) results.set(rel(file), unused);
  }
}

const total = [...results.values()].reduce((sum, names) => sum + names.length, 0);

if (mode === '--report') {
  for (const [file, names] of results) console.log(`${file}: ${names.length}（${names.join(', ')}）`);
  console.log(`[unused-vars] 共 ${results.size} 个文件、${total} 处未使用绑定。`);
  process.exit(0);
}

if (mode === '--write-allowlist') {
  const payload = {
    generatedAt: new Date().toISOString(),
    note: '未使用变量迁移基线：只减不增；新增文件或单文件计数上升即阻断。规则见 AGENTS.md §2.11。',
    files: Object.fromEntries([...results.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([file, names]) => [file, names.length])),
  };
  fs.writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[unused-vars] 已写入基线：${results.size} 个文件、${total} 处。`);
  process.exit(0);
}

if (!fs.existsSync(ALLOWLIST_PATH)) {
  console.error('[unused-vars] 缺少基线 scripts/unused-vars-allowlist.json，先执行 --write-allowlist。');
  process.exit(1);
}

const allowlist = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));

if (mode === '--prune') {
  const next = { ...allowlist, generatedAt: new Date().toISOString(), files: {} };
  let removed = 0;
  for (const [file, count] of Object.entries(allowlist.files)) {
    const current = results.get(file)?.length ?? 0;
    if (current > 0) next.files[file] = Math.min(count, current);
    else removed += 1;
  }
  fs.writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  console.log(`[unused-vars] 已清理 ${removed} 个已清零条目。`);
  process.exit(0);
}

const violations = [];
for (const [file, names] of results) {
  const allowed = allowlist.files[file];
  if (allowed === undefined) {
    violations.push(`新增未使用变量：${file}（${names.join(', ')}）`);
  } else if (names.length > allowed) {
    violations.push(`未使用变量增加：${file} ${allowed} -> ${names.length}（${names.join(', ')}）`);
  }
}

if (violations.length) {
  console.error('[unused-vars] 发现基线外的新增未使用变量：');
  for (const line of violations) console.error(`  ${line}`);
  console.error('清理后重跑；禁止把新增项加入 scripts/unused-vars-allowlist.json。');
  process.exit(1);
}

console.log(`[unused-vars] 通过：${results.size} 个文件、${total} 处，均在基线内。`);
