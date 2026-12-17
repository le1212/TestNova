#!/usr/bin/env node
/**
 * 提交信息校验（commit-msg 钩子调用，见 docs/agent-playbook.md §12.1、§21.1）。
 *
 * 设计取舍：本仓库既有提交习惯是中文自由格式（如「路由层异步化（批次 1）：…」），
 * 强行改判为英文 Conventional Commits 会打断团队既有节奏，属于破坏性流程变更。
 * 因此本校验分两档：
 *
 *  阻断（硬性，防垃圾提交）：
 *   - 去掉注释行后为空；
 *   - 首行有效字符 > 72（中文按 1 字符计）。
 *
 *  提示（软性，引导规范，不阻断）：
 *   - 首行既不是 `type(scope): …` 也不是 `主题：摘要`，建议补结构化分隔符。
 *
 * 明确豁免：`fixup!` / `squash!` / `Merge ` / `Revert ` 等自动生成信息。
 *
 * 退出码：0 通过（可含提示）；1 阻断。
 */
import { readFileSync } from 'node:fs';

/** 推荐类型（采用英文前缀时必须命中；中文前缀不受此约束）。 */
const TYPES = ['feat', 'fix', 'refactor', 'perf', 'test', 'docs', 'build', 'chore', 'style'];
const AUTO_PREFIX = /^(?:fixup!|squash!|Merge |Revert )/;
/** 英文 Conventional Commits：`type(scope)!: 摘要` 或 `type: 摘要`。 */
const CONVENTIONAL_RE = /^(?<type>[a-z]+)(?:\((?<scope>[^()\r\n]+)\))?!?: .+$/;
/** 中文/通用语义式：冒号前是 1–30 字符的主题，冒号后是摘要（允许全角/半角冒号）。 */
const TOPIC_RE = /^[^\r\n]{1,30}[:：]\s*\S/;

const MAX_HEADER = 72;

const path = process.argv[2];
if (!path) {
  console.error('[check-commit-msg] 缺少提交信息文件路径参数。');
  process.exit(1);
}

const raw = readFileSync(path, 'utf8');
// 去掉注释行（git commit -v 会附带），取第一条非空非注释行作为首行。
const message = raw
  .split(/\r?\n/)
  .filter((line) => !line.startsWith('#'))
  .join('\n')
  .trim();

if (!message) {
  console.error('\n[check-commit-msg] ✖ 提交信息为空，已阻断。');
  console.error('  至少要写一句说明本次改动；格式建议见 docs/agent-playbook.md §12.1。\n');
  process.exit(1);
}

const header = message.split(/\r?\n/, 1)[0];

if (AUTO_PREFIX.test(header)) {
  process.exit(0);
}

if ([...header].length > MAX_HEADER) {
  console.error(`\n[check-commit-msg] ✖ 提交首行 ${[...header].length} 字符，超过 ${MAX_HEADER} 上限，已阻断。`);
  console.error(`  当前首行：${header}`);
  console.error('  请把细节移到正文（首行后空一行再写动机 / 影响面 / 验证）。\n');
  process.exit(1);
}

const isConventional = CONVENTIONAL_RE.test(header);
if (isConventional) {
  const { type } = CONVENTIONAL_RE.exec(header).groups;
  if (!TYPES.includes(type)) {
    // 以英文单词开头说明用户有意图用 Conventional，类型不在白名单时值得提醒。
    console.warn(`\n[check-commit-msg] ⚠ 英文类型前缀 "${type}" 不在推荐白名单内（${TYPES.join(' / ')}）。`);
    console.warn('  不阻断提交；若有意为之可忽略，否则请改用白名单类型。\n');
  }
  process.exit(0);
}

if (TOPIC_RE.test(header)) {
  process.exit(0);
}

// 既非 Conventional 也非「主题：摘要」——只要长度合规就放行，仅提示。
// 依据 docs/agent-playbook.md §12.1：结构化格式是建议，不是硬门禁。
console.warn('\n[check-commit-msg] ⚠ 首行未采用结构化格式（不阻断）。');
console.warn(`  当前首行：${header}`);
console.warn('  推荐任选其一，便于历史检索：');
console.warn('    · Conventional：fix(cases): 用例导入空行导致行号错位');
console.warn('    · 主题式：修复：用例导入空行导致行号错位');
  console.warn('  详见 docs/agent-playbook.md §12.1。\n');
process.exit(0);
