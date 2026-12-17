#!/usr/bin/env node
/**
 * 暂存区敏感信息扫描（pre-commit 钩子调用，见 docs/agent-playbook.md §21.1）。
 *
 * 设计原则：
 *  - 只扫 `git diff --cached` 的新增行，不扫全仓、不扫历史，避免噪音与误伤存量。
 *  - 高置信度模式「阻断」；泛化赋值模式「告警」，不阻断，避免误杀正常配置代码。
 *  - 误报可用行内标记豁免：`secretscan: ignore`。豁免必须是有意为之。
 *
 * 退出码：0 通过（可含告警）；1 命中阻断模式。
 */
import { execFileSync } from 'node:child_process';

/** 高置信度：命中即阻断。 */
const BLOCKING = [
  { name: '私钥块', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub Token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: 'Slack Token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'Google API Key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: '本系统开放 API Key', re: /\btcm_[A-Za-z0-9]{24,}\b/ },
  { name: 'JWT 实值', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
];

/** 泛化：仅告警，需人判断。 */
const WARNING = [
  {
    name: '疑似硬编码凭据赋值',
    // 只认「键名像凭据 + 引号包裹 + 长度足够」的赋值，降低误报。
    // 左边界用 (?<![A-Za-z0-9_$]) 而非 \b：\b 在 snake_case 里不成立，会漏掉 db_password 这类键。
    re: /(?<![A-Za-z0-9_$])(?:password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|access[_-]?token)[A-Za-z0-9_$]*['"]?\s*[:=]\s*['"`][^'"`\s]{16,}['"`]/i,
  },
];

/** 明显的占位符/示例值，不算泄露。 */
const ALLOWLIST = [
  /change[-_]?me/i,
  /your[-_]?(?:key|secret|token|password)/i,
  /x{8,}/i,
  /\$\{[^}]*\}/,
  /<[^>]+>/,
  /process\.env\./,
  /tcm-local-secret/,
];

const IGNORE_MARK = /secretscan:\s*ignore/i;

function stagedDiff() {
  try {
    return execFileSync('git', ['diff', '--cached', '--unified=0', '--no-color', '--no-ext-diff'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return '';
  }
}

/** 从 unified diff 提取新增行及其来源文件。 */
function addedLines(diff) {
  const out = [];
  let currentFile = '';
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      currentFile = line.slice(4).replace(/^b\//, '');
      continue;
    }
    if (line.startsWith('diff --git')) {
      currentFile = '';
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      out.push({ file: currentFile, text: line.slice(1) });
    }
  }
  return out;
}

const diff = stagedDiff();
if (!diff.trim()) {
  console.log('[scan-secrets] 无暂存变更，跳过。');
  process.exit(0);
}

const lines = addedLines(diff);
const blockingHits = [];
const warningHits = [];

for (const { file, text } of lines) {
  if (IGNORE_MARK.test(text)) continue;
  const allowlisted = ALLOWLIST.some((re) => re.test(text));

  for (const rule of BLOCKING) {
    if (rule.re.test(text)) blockingHits.push({ file, rule: rule.name, text });
  }
  if (!allowlisted) {
    for (const rule of WARNING) {
      if (rule.re.test(text)) warningHits.push({ file, rule: rule.name, text });
    }
  }
}

function snippet(text) {
  const trimmed = text.trim();
  // 不打印整行原文，避免把疑似密钥本身写进终端/日志。
  return trimmed.length > 60 ? `${trimmed.slice(0, 30)}…[${trimmed.length} 字符]` : `${trimmed.slice(0, 30)}…`;
}

if (warningHits.length) {
  console.warn(`\n[scan-secrets] ⚠ 疑似凭据赋值 ${warningHits.length} 处（不阻断，请人工确认）：`);
  for (const hit of warningHits) console.warn(`  - ${hit.file}: ${snippet(hit.text)}`);
  console.warn('  确认安全后可加行内标记 `secretscan: ignore`；确属真实凭据请移出源码。\n');
}

if (blockingHits.length) {
  console.error(`\n[scan-secrets] ✖ 检测到 ${blockingHits.length} 处高置信度敏感信息，提交已阻断：`);
  for (const hit of blockingHits) console.error(`  - ${hit.file} [${hit.rule}]: ${snippet(hit.text)}`);
  console.error('\n处理方式：移除真实值、改用环境变量或 `data/` 下的运行时配置；确为测试固定值请替换为占位符。');
  console.error('详见 docs/agent-playbook.md §5.2。\n');
  process.exit(1);
}

console.log(`[scan-secrets] 通过（扫描 ${lines.length} 行新增）。`);
