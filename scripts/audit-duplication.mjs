/**
 * 重复定义 / 重复引用审计（只读，不修改代码）。
 *
 * 解决分层迁移中最容易留下的四类问题：
 * 1. 同一层跨文件重复导出同名函数（两套实现并存）；
 * 2. 相同 SQL 在多个仓储函数里复制粘贴（应合并为一个查询函数）；
 * 3. 相同函数体跨文件复制（复制式搬迁而非下沉）；
 * 4. 未使用的 import 与同文件重复 import（迁移后遗留引用）。
 *
 * 用法：
 *   node scripts/audit-duplication.mjs            # 报告
 *   node scripts/audit-duplication.mjs --strict   # 有阻断项时退出码 1
 */
import { createRequire } from 'node:module';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const require = createRequire(import.meta.url);
const ts = require('../server/node_modules/typescript/lib/typescript.js');

const ROOT = 'server/src';
const STRICT = process.argv.includes('--strict');
const SQL_KEYWORDS = /\b(select|insert\s+into|update|delete\s+from|with\s+[a-z_]+\s+as)\b/i;
const MIN_SQL_LENGTH = 40;
const MIN_BODY_LENGTH = 200;

function walk(dir) {
  const result = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) result.push(...walk(full));
    else if (entry.isFile() && full.endsWith('.ts') && !full.endsWith('.d.ts')) result.push(full);
  }
  return result;
}

function layerOf(rel) {
  const [first] = rel.split(sep);
  return first;
}

function enclosingName(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionDeclaration(current) && current.name) return current.name.text;
    if (ts.isMethodDeclaration(current) && current.name) return current.name.getText();
    if (ts.isPropertyDeclaration(current) && current.name) return current.name.getText();
    if (ts.isVariableDeclaration(current) && current.name) return current.name.getText();
  }
  return '<top>';
}

function normalizeSql(text) {
  return text
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeBody(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();
}

const exportedNames = new Map(); // name -> [{file, kind}]
const sqlIndex = new Map(); // normalized sql -> [{file, fn}]
const bodyIndex = new Map(); // hash -> [{file, fn, length}]
const unusedImports = [];
const duplicateImports = [];

for (const file of walk(ROOT)) {
  const rel = relative(ROOT, file);
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const identifierUses = new Map();

  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      identifierUses.set(node.text, (identifierUses.get(node.text) || 0) + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  const moduleImports = new Map();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const moduleName = statement.moduleSpecifier.text;
    const bindings = [];
    const clause = statement.importClause;
    if (clause?.name) bindings.push(clause.name.text);
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) bindings.push(element.name.text);
    }
    const namespaceImport = Boolean(clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings));
    const previous = moduleImports.get(moduleName);
    if (previous && !previous.typeOnly && !clause?.isTypeOnly && !previous.namespaceImport && !namespaceImport) {
      duplicateImports.push({ file: rel, moduleName, bindings, previous });
    } else if (!previous) {
      moduleImports.set(moduleName, { bindings, typeOnly: Boolean(clause?.isTypeOnly), namespaceImport });
    }

    for (const name of bindings) {
      // 标识符总出现次数为 1 时说明只在 import 子句出现，未被引用。
      if ((identifierUses.get(name) || 0) <= 1 && name !== 'default') {
        unusedImports.push({ file: rel, moduleName, name });
      }
    }
  }

  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && hasExportModifier(statement)) {
      recordExport(statement.name.text, rel, 'function');
    }
    if (ts.isVariableStatement(statement) && hasExportModifier(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) recordExport(declaration.name.text, rel, 'const');
      }
    }
    if ((ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) && hasExportModifier(statement)) {
      recordExport(statement.name.text, rel, ts.isInterfaceDeclaration(statement) ? 'interface' : 'type');
    }
  }

  const visitLiterals = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      collectSql(node.text, rel, enclosingName(node), node.getStart(source));
    } else if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      for (const span of node.templateSpans) text += ' ? ' + span.literal.text;
      collectSql(text, rel, enclosingName(node), node.getStart(source));
    }
    ts.forEachChild(node, visitLiterals);
  };
  visitLiterals(source);

  // 导出函数体完全相同的跨文件复制
  const scanBodies = (node) => {
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body) {
      const raw = normalizeBody(node.body.getText(source));
      if (raw.length >= MIN_BODY_LENGTH) {
        const name = node.name ? node.name.getText(source) : '<anonymous>';
        const crypto = require('node:crypto');
        const hash = crypto.createHash('sha256').update(raw).digest('hex');
        const list = bodyIndex.get(hash) || [];
        list.push({ file: rel, fn: name, length: raw.length });
        bodyIndex.set(hash, list);
      }
    }
    ts.forEachChild(node, scanBodies);
  };
  scanBodies(source);
}

function hasExportModifier(node) {
  return Boolean(ts.getModifiers?.(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))
    || Boolean(node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword));
}

function recordExport(name, file, kind) {
  const list = exportedNames.get(name) || [];
  list.push({ file, kind });
  exportedNames.set(name, list);
}

function collectSql(text, file, fn, position) {
  if (!SQL_KEYWORDS.test(text)) return;
  const normalized = normalizeSql(text);
  if (normalized.length < MIN_SQL_LENGTH) return;
  const list = sqlIndex.get(normalized) || [];
  list.push({ file, fn, position });
  sqlIndex.set(normalized, list);
}

/* ---------- 报告 ---------- */

let blocking = 0;
const duplicateExports = [...exportedNames.entries()].filter(([, list]) =>
  list.filter((item) => layerOf(item.file) === 'repositories').length > 1);
const duplicateServiceExports = [...exportedNames.entries()].filter(([, list]) =>
  list.filter((item) => layerOf(item.file) === 'services').length > 1);

console.log('== 跨文件重复导出的仓储函数（提示：同名不同义不算重复） ==');
if (!duplicateExports.length) console.log('无');
for (const [name, list] of duplicateExports) {
  console.log(`- ${name}: ${list.map((item) => item.file).join(' | ')}`);
}

console.log('\n== 跨文件重复导出的服务函数（提示：转发壳/同名不同义不算重复） ==');
if (!duplicateServiceExports.length) console.log('无');
for (const [name, list] of duplicateServiceExports) {
  const services = list.filter((item) => layerOf(item.file) === 'services');
  console.log(`- ${name}: ${services.map((item) => item.file).join(' | ')}`);
}

console.log('\n== 相同 SQL 出现在多个仓储文件（阻断项） ==');
const duplicateSql = [...sqlIndex.entries()].filter(([, list]) => {
  const files = new Set(list.map((item) => item.file));
  return files.size > 1;
});
const repoSqlDuplicates = duplicateSql.filter(([, list]) =>
  list.every((item) => layerOf(item.file) === 'repositories'));
const mixedSqlDuplicates = duplicateSql.filter(([, list]) =>
  !list.every((item) => layerOf(item.file) === 'repositories'));
if (!repoSqlDuplicates.length) console.log('无');
for (const [sql, list] of repoSqlDuplicates.slice(0, 40)) {
  const locations = [...new Set(list.map((item) => `${item.file}:${item.fn}`))];
  console.log(`- (${locations.length} 处) ${sql.slice(0, 110)}...`);
  for (const location of locations) console.log(`    ${location}`);
  blocking += 1;
}
if (repoSqlDuplicates.length > 40) console.log(`... 另有 ${repoSqlDuplicates.length - 40} 组`);

console.log('\n== 相同 SQL 跨层重复（提示，不阻断） ==');
console.log(`共 ${mixedSqlDuplicates.length} 组：多为仓储与 db/ 基础设施或迁移文件之间的同形查询（db 层允许 SQL），迁移不改变其语义。`);

console.log('\n== 跨文件完全相同的函数体 ==');
const duplicateBodies = [...bodyIndex.entries()].filter(([, list]) => new Set(list.map((item) => item.file)).size > 1);
if (!duplicateBodies.length) console.log('无');
for (const [, list] of duplicateBodies.slice(0, 30)) {
  const locations = [...new Set(list.map((item) => `${item.file}:${item.fn}`))];
  console.log(`- (${list[0].length} 字符) ${locations.join(' | ')}`);
  blocking += 1;
}
if (duplicateBodies.length > 30) console.log(`... 另有 ${duplicateBodies.length - 30} 组`);

console.log('\n== 未使用的 import（阻断项） ==');
if (!unusedImports.length) console.log('无');
for (const item of unusedImports.slice(0, 60)) {
  console.log(`- ${item.file}: ${item.name} <- ${item.moduleName}`);
  blocking += 1;
}
if (unusedImports.length > 60) console.log(`... 另有 ${unusedImports.length - 60} 条`);

console.log('\n== 同一文件重复 import 同一模块（阻断项） ==');
if (!duplicateImports.length) console.log('无');
for (const item of duplicateImports) {
  console.log(`- ${item.file}: ${item.moduleName}`);
  blocking += 1;
}

console.log(`\n汇总（阻断项：仓储重复 SQL ${repoSqlDuplicates.length} 组、重复函数体 ${duplicateBodies.length} 组、重复 import ${duplicateImports.length} 条、未使用 import ${unusedImports.length} 条）：`);
console.log(`仓储同名导出 ${duplicateExports.length}（提示），服务同名导出 ${duplicateServiceExports.length}（提示），未迁移层重复 SQL ${mixedSqlDuplicates.length} 组（提示）`);

if (STRICT && blocking > 0) process.exit(1);
