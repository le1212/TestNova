/** 本地命令/脚本执行工具：Bash/PowerShell 子进程执行，需在设置中显式开启。 */
import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSetting, WORKSPACE_DIR } from '../db.js';
import { logAudit } from '../modules/platform/public.js';
import type { AgentTool, ToolResult, ToolContext } from './types.js';


export function shellToolsEnabled(): boolean {
  const v = getSetting('ai.allow_shell');
  return v === '1' || v === 'true';
}

export function shellDisabledMsg(): string {
  return '本地能力（命令/脚本/文件/后台任务）未开启：请在「设置 → AI 配置」中开启「允许 AI 执行本地命令 / 脚本」后重试';
}

const MAX_OUTPUT_CHARS = 30_000;
const MAX_OUTPUT_BYTES = MAX_OUTPUT_CHARS * 4;
const MAX_TIMEOUT_MS = 120_000;

function truncate(s: string): string {
  if (s.length <= MAX_OUTPUT_CHARS) return s;
  return s.slice(0, MAX_OUTPUT_CHARS) + `\n…（输出过长已截断，共 ${s.length} 字符）`;
}

function killProcessTree(pid: number) {
  try {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } catch {}
}

/** 输出解码：优先 UTF-8，失败（如中文 Windows cmd 的 GBK 输出）则按 GBK 解码 */
function decodeOutput(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch {
      return buf.toString('utf-8');
    }
  }
}

function collectOutput(
  child: ReturnType<typeof spawn>,
  timeoutMs: number,
  cwd: string,
  label: string,
  resolve: (r: ToolResult) => void,
  signal?: AbortSignal
) {
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let settled = false;
  const t0 = Date.now();
  let timer: ReturnType<typeof setTimeout>;
  const abort = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    killProcessTree(child.pid ?? 0);
    resolve({ success: false, error: `${label}已取消`, data: { 退出码: null, 标准输出: truncate(decodeOutput(Buffer.concat(stdoutChunks))), 错误输出: truncate(decodeOutput(Buffer.concat(stderrChunks))), 工作目录: cwd } });
  };
  if (signal?.aborted) {
    abort();
    return;
  }
  signal?.addEventListener('abort', abort, { once: true });
  timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    signal?.removeEventListener('abort', abort);
    killProcessTree(child.pid ?? 0);
    resolve({
      success: false,
      error: `${label}执行超时（${timeoutMs}ms），已强制终止进程树`,
      data: { 退出码: null, 标准输出: truncate(decodeOutput(Buffer.concat(stdoutChunks))), 错误输出: truncate(decodeOutput(Buffer.concat(stderrChunks))), 工作目录: cwd },
    });
  }, timeoutMs);
  child.stdout?.on('data', (d: Buffer) => {
    stdoutChunks.push(d);
    stdoutBytes += d.length;
    if (stdoutBytes > MAX_OUTPUT_BYTES) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        killProcessTree(child.pid ?? 0);
        resolve({
          success: false,
          error: `${label}输出量过大，已终止执行`,
          data: { 退出码: null, 标准输出: truncate(decodeOutput(Buffer.concat(stdoutChunks))), 错误输出: truncate(decodeOutput(Buffer.concat(stderrChunks))), 工作目录: cwd },
        });
      }
    }
  });
  child.stderr?.on('data', (d: Buffer) => {
    stderrChunks.push(d);
  });
  child.on('error', (e: Error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    resolve({ success: false, error: `${label}启动失败: ${e.message}` });
  });
  child.on('close', (code) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    resolve({
      success: code === 0,
      data: {
        退出码: code,
        标准输出: truncate(decodeOutput(Buffer.concat(stdoutChunks))),
        错误输出: truncate(decodeOutput(Buffer.concat(stderrChunks))),
        耗时毫秒: Date.now() - t0,
        工作目录: cwd,
      },
    });
  });
}

function runCommand(command: string, timeoutMs: number, cwd: string, signal?: AbortSignal): Promise<ToolResult> {
  return new Promise((resolve) => {
    // 与 node:child_process exec 的 Windows 实现保持一致：/s + 外层引号 + verbatim，
    // 避免 Node 默认转义把命令内引号变成 \" 后被 cmd /c 剥掉，导致带引号路径的命令必失败。
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${command}"`], { cwd, windowsHide: true, windowsVerbatimArguments: true, env: process.env });
    collectOutput(child, timeoutMs, cwd, '命令', resolve, signal);
  });
}

/** 后台执行 shell 命令（供 task_create 使用） */
export function runBackgroundCommand(command: string, timeoutMs: number, signal?: AbortSignal): Promise<ToolResult> {
  return runCommand(command, Math.min(300_000, timeoutMs), WORKSPACE_DIR, signal);
}

/** 直接执行可执行文件（避免 cmd /c 对引号路径的剥离问题） */
function runFile(executable: string, file: string, args: string[], timeoutMs: number, cwd: string, signal?: AbortSignal): Promise<ToolResult> {
  return new Promise((resolve) => {
    const child = spawn(executable, [file, ...args], { cwd, windowsHide: true, env: process.env });
    collectOutput(child, timeoutMs, cwd, `${executable} 脚本`, resolve, signal);
  });
}

/** 运行本地命令（cmd 语法）：run_command */
const runCommandTool: AgentTool = {
  name: 'run_command',
  description:
    '在本地机器上执行命令行命令（Windows cmd 语法，可调用 python/node/npm/ping 等）。' +
    '用于排查本地环境问题：查看进程、检查端口占用、验证服务可用性、运行 python/node 命令等。' +
    '工作目录为服务器 data/workspace。注意：命令以服务进程权限执行，请使用谨慎、安全的命令。',
  inputSchema: {
    type: 'object',
    properties: {
      命令: { type: 'string', description: '要执行的命令，如: python --version / netstat -ano | findstr :3001 / tasklist' },
      超时毫秒: { type: 'integer', description: '超时毫秒，默认 30000，最大 120000' },
    },
    required: ['命令'],
  },
  call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const timeout = Math.min(MAX_TIMEOUT_MS, Number(input['超时毫秒']) || 30_000);
    const command = String(input['命令'] || '');
    logAudit(ctx.userId || 'ai-agent', 'ai_shell_command', 'workspace', command.slice(0, 500));
    return runCommand(command, timeout, WORKSPACE_DIR, ctx.signal).then((r) => {
      const data = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data as Record<string, unknown> : undefined;
      logAudit(ctx.userId || 'ai-agent', 'ai_shell_command_result', 'workspace', `exit=${r.success ? '0' : data?.['退出码'] ?? 'err'}`);
      return r;
    });
  },
};

/** 运行脚本（python / node）：run_script */
const runScriptTool: AgentTool = {
  name: 'run_script',
  description:
    '编写并运行一段脚本代码（python 或 node）。' +
    '用于执行多步逻辑、数据处理、接口探测等场景（如用 python 请求接口并打印响应、用 node 解析 JSON 等）。' +
    '脚本写入服务器 data/workspace 目录后执行，执行保留脚本文件并在结果中返回路径。注意：脚本以服务进程权限运行，请勿编写破坏性代码。',
  inputSchema: {
    type: 'object',
    properties: {
      语言: { type: 'string', enum: ['python', 'node'], description: '脚本语言' },
      代码: { type: 'string', description: '脚本代码，python 用 print 输出结果，node 用 console.log 输出结果' },
      参数: { type: 'string', description: '传给脚本的命令行参数（可选）' },
      超时毫秒: { type: 'integer', description: '超时毫秒，默认 60000，最大 120000' },
    },
    required: ['语言', '代码'],
  },
  call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const lang = String(input['语言'] || '');
    if (lang !== 'python' && lang !== 'node') return Promise.resolve({ success: false, error: '不支持的脚本语言，仅支持 python / node' });
    const ext = lang === 'python' ? '.py' : '.mjs';
    const file = join(WORKSPACE_DIR, `ai_script_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    try {
      writeFileSync(file, String(input['代码'] || ''), 'utf-8');
    } catch (e: any) {
      return Promise.resolve({ success: false, error: `脚本文件写入失败: ${e.message}` });
    }
    const timeout = Math.min(MAX_TIMEOUT_MS, Number(input['超时毫秒']) || 60_000);
    const args = String(input['参数'] || '').trim().split(/\s+/).filter(Boolean);
    logAudit(ctx.userId || 'ai-agent', 'ai_shell_script', file, `language=${lang}${args.length ? ` args=${args.join(' ')}` : ''}`);
    return runFile(lang, file, args, timeout, WORKSPACE_DIR, ctx.signal).then((r) => {
      if (r.data && typeof r.data === 'object' && !Array.isArray(r.data)) (r.data as Record<string, unknown>)['脚本文件'] = file;
      const data = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data as Record<string, unknown> : undefined;
      logAudit(ctx.userId || 'ai-agent', 'ai_shell_script_result', file, `exit=${r.success ? '0' : data?.['退出码'] ?? 'err'}`);
      return r;
    });
  },
};

/** 本地执行工具（需在设置中开启 ai.allow_shell 才注册） */
export function getShellTools(): AgentTool[] {
  return shellToolsEnabled() ? [runCommandTool, runScriptTool] : [];
}
