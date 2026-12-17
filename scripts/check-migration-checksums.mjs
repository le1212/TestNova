#!/usr/bin/env node
/**
 * 迁移内容指纹门禁：把每个迁移文件的字节指纹固化到 `server/src/db/migrations/checksums.ts`。
 *
 * 为什么不用运行时 `up.toString()`：开发用 tsx（esbuild）转译、生产用 tsc 编译，
 * 同一函数的 toString 文本不同（引号、空白、命名空间调用形态都会变），
 * 同一数据库被两种运行时先后打开时会误报「迁移已变更」并拒绝启动。
 * 文件字节指纹（CRLF 归一）与转译方式无关，且能真正发现「已发布迁移被编辑」。
 *
 * 用法：
 *   node scripts/check-migration-checksums.mjs           # 校验（verify 门禁）
 *   node scripts/check-migration-checksums.mjs --write   # 新增/编辑未发布迁移后重算
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const DIR = join(process.cwd(), 'server', 'src', 'db', 'migrations');
const OUT = join(DIR, 'checksums.ts');
const WRITE = process.argv.includes('--write');

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const entries = readdirSync(DIR)
  .filter((file) => /^\d{3}-[a-z0-9-]+\.ts$/.test(file))
  .sort()
  .map((file) => {
    const source = readFileSync(join(DIR, file), 'utf8').replace(/\r\n/g, '\n');
    const version = Number(source.match(/\bversion:\s*(\d+)/)?.[1]);
    if (!Number.isInteger(version) || version <= 0) {
      throw new Error(`无法从 ${file} 解析 version`);
    }
    return { file, version, checksum: sha256(source) };
  });

const seen = new Map();
for (const entry of entries) {
  const duplicate = seen.get(entry.version);
  if (duplicate) throw new Error(`迁移版本重复：${entry.version}（${duplicate} 与 ${entry.file}）`);
  seen.set(entry.version, entry.file);
}

const expected = `/**
 * 迁移内容指纹表：由 scripts/check-migration-checksums.mjs --write 生成，禁止手改。
 * 指纹 = 迁移文件字节的 sha256（CRLF 归一），与 tsx/tsc 转译差异无关。
 */
export const MIGRATION_CHECKSUMS: Readonly<Record<number, string>> = {
${entries.map(({ version, checksum }) => `  ${version}: '${checksum}',`).join('\n')}
};
`;

if (WRITE) {
  writeFileSync(OUT, expected);
  console.log(`[migrations] 已写入 ${relative(process.cwd(), OUT)}（${entries.length} 个迁移）。`);
  process.exit(0);
}

let actual = '';
try {
  actual = readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n');
} catch {
  console.error(`[migrations] ✖ 缺少 ${relative(process.cwd(), OUT)}，请执行：node scripts/check-migration-checksums.mjs --write`);
  process.exit(1);
}

if (actual !== expected) {
  const stale = [];
  for (const entry of entries) {
    if (!actual.includes(`'${entry.checksum}'`)) stale.push(`${entry.file}（v${entry.version}）`);
  }
  console.error('[migrations] ✖ 迁移指纹与文件不一致：');
  if (!stale.length) {
    console.error('  - 指纹表包含已不存在的迁移条目或格式已变化');
  }
  for (const item of stale.slice(0, 20)) console.error(`  - ${item}`);
  if (stale.length > 20) console.error(`  … 另有 ${stale.length - 20} 个`);
  console.error('  已发布迁移禁止编辑；确属未发布迁移的新增/修正，请执行：node scripts/check-migration-checksums.mjs --write');
  process.exit(1);
}

console.log(`[migrations] ✔ ${entries.length} 个迁移指纹校验通过。`);
