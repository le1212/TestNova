#!/usr/bin/env node
/**
 * 门禁总入口（见 docs/agent-playbook.md §8.2、§21.1）：两端类型检查 + 全量服务端测试 + 两端构建。
 *
 * 用法：`npm run verify`（根目录）。退出码 0 表示全通过，否则为首个失败步骤的退出码。
 *
 * 实现说明：
 *  - 传单一命令字符串 + shell:true：Windows 的 npm.cmd 才能在 shell 中执行，
 *    同时避免「args 数组 + shell」在 Node 22+ 的 DEP0190 警告。
 *  - 命令串里的每个路径都显式加引号，兼容仓库路径含空格/中文。
 *  - tsc 直接指向子包内 typescript 的 bin 脚本，用当前 node 执行，不依赖 npx。
 *  - 步骤串行，任一失败立即中止。
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const node = `"${process.execPath}"`;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const tscBin = [
  join('server', 'node_modules', 'typescript', 'bin', 'tsc'),
  join('web', 'node_modules', 'typescript', 'bin', 'tsc'),
].find((rel) => existsSync(rel));

if (!tscBin) {
  console.error('[verify] ✖ 未找到 typescript 编译器，请先执行 `npm run setup` 安装依赖。');
  process.exit(1);
}

const tsc = (project) => `${node} "${tscBin}" -p "${project}" --noEmit`;

const steps = [
  { name: '服务端类型检查', command: tsc('server/tsconfig.json') },
  { name: '前端类型检查', command: tsc('web/tsconfig.json') },
  { name: '分层架构检查', command: `${node} "scripts/check-architecture.mjs"` },
  { name: '仓储同步 SQL 检查', command: `${node} "scripts/check-repository-sync-sql.mjs"` },
  { name: '重复定义检查', command: `${node} "scripts/audit-duplication.mjs" --strict` },
  { name: '未使用变量检查', command: `${node} "scripts/check-unused-vars.mjs"` },
  { name: '前端分层架构检查', command: `${node} "scripts/check-frontend-architecture.mjs"` },
  { name: '迁移内容指纹检查', command: `${node} "scripts/check-migration-checksums.mjs"` },
  { name: '代码健康检查', command: `${node} "scripts/check-code-health.mjs"` },
  { name: '服务端全量测试', command: `${npm} --prefix server test` },
  { name: '服务端构建', command: `${npm} --prefix server run build` },
  { name: '前端构建', command: `${npm} --prefix web run build` },
];

const overallStart = process.hrtime.bigint();

for (const [index, step] of steps.entries()) {
  process.stdout.write(`\n▶ [${index + 1}/${steps.length}] ${step.name}\n  ${step.command}\n`);
  const started = Date.now();
  const result = spawnSync(step.command, { stdio: 'inherit', shell: true });
  const cost = ((Date.now() - started) / 1000).toFixed(1);

  if (result.error) {
    console.error(`\n✖ ${step.name} 启动失败：${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`\n✖ ${step.name} 失败（退出码 ${result.status}，耗时 ${cost}s）。门禁中止。`);
    process.exit(result.status ?? 1);
  }
  console.log(`✔ ${step.name} 通过（${cost}s）`);
}

const totalMs = Number((process.hrtime.bigint() - overallStart) / 1_000_000n);
console.log(`\n✔ 全部门禁通过（总耗时 ${(totalMs / 1000).toFixed(1)}s）。`);
