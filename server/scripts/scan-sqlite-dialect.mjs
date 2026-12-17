#!/usr/bin/env node
/**
 * SQLite → MySQL 方言改写清单扫描器（MySQL 迁移阶段 2）。
 *
 * 只读扫描 server/src 的 SQL 字符串，按构造统计待改写点，输出 Markdown 清单。
 * 阶段 2 每改完一类构造，重跑本脚本核对数字，禁止凭印象宣称"改完了"。
 *
 * 用法：
 *   node server/scripts/scan-sqlite-dialect.mjs           # 打印到 stdout
 *   node server/scripts/scan-sqlite-dialect.mjs --write   # 写入 docs/mysql-dialect-inventory.md
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'src');
const OUTPUT = join(ROOT, '..', 'docs', 'mysql-dialect-inventory.md');

const RUNTIME_MANUAL = [
  { label: 'RETURNING（MySQL 不支持）', re: /\bRETURNING\b/gi },
  { label: 'GLOB（→ REGEXP，大小写敏感差异需核对）', re: /\bGLOB\b/g },
  { label: 'LENGTH( 字符/字节语义差异（SQLite 字符 vs MySQL 字节）', re: /\bLENGTH\s*\(/gi },
];

const PATTERNS = [
  { key: 'on_conflict', label: 'ON CONFLICT（→ ON DUPLICATE KEY UPDATE）', re: /ON\s+CONFLICT/gi },
  { key: 'insert_or_replace', label: 'INSERT OR REPLACE（→ REPLACE INTO / upsert）', re: /INSERT\s+OR\s+REPLACE/gi },
  { key: 'insert_or_ignore', label: 'INSERT OR IGNORE（→ INSERT IGNORE 或 ON DUPLICATE KEY）', re: /INSERT\s+OR\s+IGNORE/gi },
  { key: 'returning', label: 'RETURNING（MySQL 不支持，改 lastInsertId 或回查）', re: /\bRETURNING\b/gi },
  { key: 'json_each', label: 'json_each（→ JSON_TABLE）', re: /\bjson_each\s*\(/gi },
  { key: 'json_extract', label: 'json_extract（→ JSON_EXTRACT / ->>）', re: /\bjson_extract\s*\(/gi },
  { key: 'datetime_now', label: "datetime('now',…)（→ NOW() / CURRENT_TIMESTAMP）", re: /datetime\s*\(\s*'now'/gi },
  { key: 'strftime', label: "strftime(（→ DATE_FORMAT）", re: /\bstrftime\s*\(/gi },
  { key: 'autoincrement', label: 'AUTOINCREMENT（→ AUTO_INCREMENT）', re: /\bAUTOINCREMENT\b/gi },
  { key: 'pragma', label: 'PRAGMA（MySQL 无对应，逐条人工处理）', re: /\bPRAGMA\b/gi },
  { key: 'collate_nocase', label: 'COLLATE NOCASE（→ 大小写不敏感排序规则或 LOWER()）', re: /COLLATE\s+NOCASE/gi },
  { key: 'without_rowid', label: 'WITHOUT ROWID（→ 普通 InnoDB 表）', re: /WITHOUT\s+ROWID/gi },
  { key: 'glob', label: 'GLOB（→ REGEXP / LIKE BINARY）', re: /\bGLOB\b/g },
  { key: 'last_insert_rowid', label: 'lastInsertRowid 回查（MySQL 冲突更新路径不可靠，逐点核对）', re: /\blastInsertRowid\b/g },
];

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(path));
    else if (entry.name.endsWith('.ts')) files.push(path);
  }
  return files;
}

const files = walk(SRC);
const results = PATTERNS.map((pattern) => ({ ...pattern, total: 0, hits: [] }));

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const result of results) {
    result.re.lastIndex = 0;
    let match;
    let count = 0;
    while ((match = result.re.exec(text))) {
      count += 1;
    }
    if (count) {
      result.total += count;
      result.hits.push({ file: relative(SRC, file).replaceAll('\\', '/'), count });
    }
  }
}

/** 运行时清单按真实代码统计：先剥离行注释与块注释，避免把说明文字当成待改点。 */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

const runtimeRows = RUNTIME_MANUAL.map((pattern) => ({ ...pattern, total: 0, hits: [] }));
for (const file of files) {
  if (file.includes('migrations')) continue;
  const text = stripComments(readFileSync(file, 'utf8'));
  for (const result of runtimeRows) {
    result.re.lastIndex = 0;
    let match;
    let count = 0;
    while ((match = result.re.exec(text))) count += 1;
    if (count) {
      result.total += count;
      result.hits.push({ file: relative(SRC, file).split('\\').join('/'), count });
    }
  }
}

const lines = [];
lines.push('# SQLite → MySQL 方言改写清单');
lines.push('');
lines.push('> 由 `server/scripts/scan-sqlite-dialect.mjs` 自动生成，请勿手改。');
lines.push('> 阶段 2 每完成一类构造的改写，重跑扫描器核对；数字归零并配合真实 MySQL 联调后才算完成。');
lines.push('');
lines.push('## 总览');
lines.push('');
lines.push('| 构造 | 出现次数 | 涉及文件数 |');
lines.push('| --- | ---: | ---: |');
for (const result of results) {
  lines.push(`| ${result.label} | ${result.total} | ${result.hits.length} |`);
}
lines.push('');
lines.push('## 明细（按次数倒序）');
for (const result of results) {
  if (!result.total) continue;
  lines.push('');
  lines.push(`### ${result.label}`);
  lines.push('');
  lines.push('| 文件 | 次数 |');
  lines.push('| --- | ---: |');
  for (const hit of [...result.hits].sort((a, b) => b.count - a.count || a.file.localeCompare(b.file))) {
    lines.push(`| \`${hit.file}\` | ${hit.count} |`);
  }
}
lines.push('');
lines.push('## 运行时人工改写（不含 migrations）');
lines.push('');
lines.push("> 这些构造无法在适配层安全翻译，切 MySQL 前必须逐点改写。`julianday`/`date`/`json_each`/`datetime('now')`/`ON CONFLICT`/`INSERT OR IGNORE` 已由 `src/db/mysqlDialect.ts` 覆盖，并有 `scripts/mysql-schema-smoke.ts` 集成验证。");
lines.push('');
lines.push('| 构造 | 出现次数 | 涉及文件数 |');
lines.push('| --- | ---: | ---: |');
for (const result of runtimeRows) lines.push(`| ${result.label} | ${result.total} | ${result.hits.length} |`);
for (const result of runtimeRows) {
  if (!result.total) continue;
  lines.push('');
  lines.push(`### ${result.label}`);
  lines.push('');
  lines.push('| 文件 | 次数 |');
  lines.push('| --- | ---: |');
  for (const hit of [...result.hits].sort((a, b) => b.count - a.count || a.file.localeCompare(b.file))) {
    lines.push(`| \`${hit.file}\` | ${hit.count} |`);
  }
}
lines.push('');
lines.push('## 已知全局约束');
lines.push('');
lines.push('- 占位符：SQLite 与 mysql2 都用 `?`，无需改。');
lines.push('- `changes` 口径：连接池必须开启 FOUND_ROWS，同值 UPDATE 才按匹配行数返回（见 `src/db/mysql.ts`）。');
lines.push('- `lastInsertRowid`：MySQL 仅在普通 INSERT 后可靠；upsert 冲突更新禁止回查（AGENTS.md 既有禁令）。');
lines.push('- 触发器：SQLite 触发器（含 RAG 脏队列）需按 MySQL 语法重写，且 MySQL 触发器不能修改同表。');
lines.push('- 时间：SQLite 存本地时间字符串；MySQL 会话时区需统一 +08:00，DATETIME 按 `dateStrings` 读回。');
lines.push('- 唯一索引大小写：库排序规则为 `utf8mb4_general_ci`（大小写不敏感），迁移前需扫描 projects.code / users.username 等唯一键的存量重复。');
lines.push('- 本清单按源码文本统计，包含注释与字符串字面量；改写前按文件人工复核，避免把说明文字当 SQL。');
lines.push('');

const markdown = lines.join('\n');
if (process.argv.includes('--write')) {
  writeFileSync(OUTPUT, markdown);
  console.log(`[sqlite-dialect] 已写入 ${relative(ROOT, OUTPUT)}`);
} else {
  process.stdout.write(markdown);
}
