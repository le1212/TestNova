/**
 * 本地文件系统工具
 * 用于定位问题场景：查看日志、读取配置文件、搜索关键字、写临时脚本等
 * 安全：统一受 ai.allow_shell 开关控制（设置 → AI 配置），每次操作写审计日志
 */
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { isAbsolute, join, resolve, relative, sep } from 'node:path';
import { logAudit } from '../modules/platform/public.js';
import { WORKSPACE_DIR } from '../db.js';
import type { AgentTool, ToolResult, ToolContext } from './types.js';

const MAX_FILE_BYTES = 5 * 1024 * 1024; // 读取上限 5MB
const MAX_SCAN_DEPTH = 12;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.cache', 'logs', 'data']);

export function safePath(p: string): { ok: boolean; path: string; error?: string } {
  if (!p || typeof p !== 'string') return { ok: false, path: '', error: '路径不能为空' };
  const workspace = resolve(WORKSPACE_DIR);
  const resolved = resolve(workspace, p);
  const rel = relative(workspace, resolved);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { ok: false, path: '', error: `路径必须位于 AI 工作区（${workspace}）内部，工作区外的路径一律拒绝` };
  }
  return { ok: true, path: resolved };
}

function decodeContent(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return buf.toString('utf-8');
  }
}

function isTextLike(name: string): boolean {
  return /\.(txt|log|md|json|yaml|yml|xml|csv|ini|cfg|conf|env|ts|tsx|js|jsx|mjs|cjs|py|java|go|c|cpp|h|sh|bat|ps1|sql|html|css|properties)$/i.test(name);
}

const readFileTool: AgentTool = {
  name: 'read_file',
  description:
    '读取本地文件内容（文本文件，最大 5MB）。用于查看日志、配置文件、脚本等排查问题。' +
    '支持按行号分段读取大文件。仅允许访问 AI 工作区（服务器 data/workspace）内部的路径。',
  inputSchema: {
    type: 'object',
    properties: {
      路径: { type: 'string', description: 'AI 工作区内的文件路径（绝对或相对工作区）' },
      起始行: { type: 'integer', description: '起始行号（从 1 开始，默认 1）' },
      条数上限: { type: 'integer', description: '读取行数上限（默认 500，最大 2000）' },
    },
    required: ['路径'],
  },
  isReadOnly: () => true,
  call(input: any, ctx: ToolContext): ToolResult {
    const sp = safePath(input['路径']);
    if (!sp.ok) return { success: false, error: sp.error };
    logAudit(ctx.userId || 'ai-agent', 'ai_file_read', sp.path, '');
    try {
      const st = statSync(sp.path);
      if (!st.isFile()) return { success: false, error: '路径不是文件' };
      if (st.size > MAX_FILE_BYTES) return { success: false, error: `文件超过 ${MAX_FILE_BYTES / 1024 / 1024}MB 限制` };
      const text = decodeContent(readFileSync(sp.path));
      const lines = text.split(/\r?\n/);
      const offset = Math.max(1, Number(input['起始行']) || 1);
      const limit = Math.min(2000, Math.max(1, Number(input['条数上限']) || 500));
      const start = offset - 1;
      const slice = lines.slice(start, start + limit);
      return {
        success: true,
        data: {
          路径: sp.path,
          总行数: lines.length,
          显示行数: slice.length,
          起始行: offset,
          内容: slice.join('\n'),
        },
      };
    } catch (e: any) {
      return { success: false, error: `读取失败: ${e.message}` };
    }
  },
};

const writeFileTool: AgentTool = {
  name: 'write_file',
  description: '写入本地文件（自动创建父目录）。用于生成临时脚本、配置、测试数据文件等。仅允许写入 AI 工作区（服务器 data/workspace）内部。',
  inputSchema: {
    type: 'object',
    properties: {
      路径: { type: 'string', description: 'AI 工作区内的文件路径（绝对或相对工作区）' },
      内容: { type: 'string', description: '文件内容' },
    },
    required: ['路径', '内容'],
  },
  call(input: any, ctx: ToolContext): ToolResult {
    const sp = safePath(input['路径']);
    if (!sp.ok) return { success: false, error: sp.error };
    logAudit(ctx.userId || 'ai-agent', 'ai_file_write', sp.path, `bytes=${String(input['内容'] || '').length}`);
    try {
      mkdirSync(join(sp.path, '..'), { recursive: true });
      writeFileSync(sp.path, String(input['内容'] ?? ''), 'utf-8');
      return { success: true, data: { 路径: sp.path, 字节数: String(input['内容'] ?? '').length } };
    } catch (e: any) {
      return { success: false, error: `写入失败: ${e.message}` };
    }
  },
};

const listDirTool: AgentTool = {
  name: 'list_dir',
  description: '列出目录内容（文件与子目录，含大小与类型）。用于探查目录结构。仅允许列出 AI 工作区（服务器 data/workspace）内部的目录。',
  inputSchema: {
    type: 'object',
    properties: {
      路径: { type: 'string', description: 'AI 工作区内的目录路径（绝对或相对工作区）' },
    },
    required: ['路径'],
  },
  isReadOnly: () => true,
  call(input: any, ctx: ToolContext): ToolResult {
    const sp = safePath(input['路径']);
    if (!sp.ok) return { success: false, error: sp.error };
    logAudit(ctx.userId || 'ai-agent', 'ai_file_list', sp.path, '');
    try {
      const st = statSync(sp.path);
      if (!st.isDirectory()) return { success: false, error: '路径不是目录' };
      const entries = readdirSync(sp.path, { withFileTypes: true })
        .slice(0, 500)
        .map((e) => {
          const full = join(sp.path, e.name);
          let size = 0;
          if (e.isFile()) {
            try {
              size = statSync(full).size;
            } catch {}
          }
          let type = '其他';
          if (e.isDirectory()) type = '目录';
          else if (e.isFile()) type = '文件';
          return { 名称: e.name, 类型: type, 大小: size };
        });
      return { success: true, data: { 路径: sp.path, 条目: entries } };
    } catch (e: any) {
      return { success: false, error: `读取失败: ${e.message}` };
    }
  },
};

function walk(dir: string, depth: number, out: string[]): void {
  if (depth > MAX_SCAN_DEPTH) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(full, depth + 1, out);
    } else if (e.isFile()) {
      out.push(full);
    }
  }
}

/* glob 简易匹配：支持 **、*、?（** 后跟 / 时可匹配零个或多个目录层级） */
function globMatch(pattern: string, path: string): boolean {
  let re = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  re = re.replace(/\*\*/g, '\u0000');
  re = re.replace(/\*/g, '[^/]*');
  re = re.replace(/\u0000\//g, '(?:[^/]*/)*');
  re = re.replace(/\u0000/g, '.*');
  re = re.replace(/\?/g, '[^/]');
  return new RegExp(`^${re}$`).test(path);
}

const globFilesTool: AgentTool = {
  name: 'glob_files',
  description:
    '按模式匹配查找文件（支持 ** / * / ? 通配符，如 **/*.log、**/config*.json）。' +
    '自动跳过 node_modules / .git / dist 等目录，返回相对路径。用于定位配置文件、日志文件位置。',
  inputSchema: {
    type: 'object',
    properties: {
      匹配模式: { type: 'string', description: 'glob 模式，如 **/*.log 或 **/config*.json' },
      搜索根目录: { type: 'string', description: '搜索根目录（默认 AI 工作区；仅允许工作区内部）' },
      条数上限: { type: 'integer', description: '结果上限（默认 100）' },
    },
    required: ['匹配模式'],
  },
  isReadOnly: () => true,
  call(input: any, ctx: ToolContext): ToolResult {
    const base = input['搜索根目录'] ? safePath(input['搜索根目录']) : { ok: true, path: WORKSPACE_DIR };
    if (!base.ok) return { success: false, error: base.error };
    logAudit(ctx.userId || 'ai-agent', 'ai_file_glob', `${String(input['匹配模式'])} @ ${base.path}`, '');
    try {
      const files: string[] = [];
      walk(base.path, 0, files);
      const limit = Math.min(200, Math.max(1, Number(input['条数上限']) || 100));
      const pattern = String(input['匹配模式'] || '').replace(/\\/g, '/');
      const matched = files
        .map((f) => relative(base.path, f).split(sep).join('/'))
        .filter((p) => globMatch(pattern, p))
        .slice(0, limit);
      return { success: true, data: { 搜索根目录: base.path, 匹配模式: pattern, 匹配文件: matched } };
    } catch (e: any) {
      return { success: false, error: `搜索失败: ${e.message}` };
    }
  },
};

const grepFilesTool: AgentTool = {
  name: 'grep_files',
  description:
    '在目录中按关键字/正则搜索文件内容，返回命中的文件与行号。' +
    '用于在日志、配置、代码中定位问题（如查找报错关键字 "ERROR"、"Exception"）。' +
    '自动跳过二进制与超大文件。',
  inputSchema: {
    type: 'object',
    properties: {
      搜索内容: { type: 'string', description: '搜索的正则表达式，如 ERROR|Exception 或 500' },
      搜索根目录: { type: 'string', description: '搜索根目录（默认 AI 工作区；仅允许工作区内部）' },
      区分大小写: { type: 'boolean', description: '是否区分大小写（默认 false）' },
      条数上限: { type: 'integer', description: '结果上限（默认 100）' },
    },
    required: ['搜索内容'],
  },
  isReadOnly: () => true,
  call(input: any, ctx: ToolContext): ToolResult {
    const base = input['搜索根目录'] ? safePath(input['搜索根目录']) : { ok: true, path: WORKSPACE_DIR };
    if (!base.ok) return { success: false, error: base.error };
    logAudit(ctx.userId || 'ai-agent', 'ai_file_grep', `${String(input['搜索内容'])} @ ${base.path}`, '');
    let re: RegExp;
    try {
      re = new RegExp(String(input['搜索内容']), input['区分大小写'] ? '' : 'i');
    } catch (e: any) {
      return { success: false, error: `正则表达式无效: ${e.message}` };
    }
    try {
      const files: string[] = [];
      walk(base.path, 0, files);
      const limit = Math.min(200, Math.max(1, Number(input['条数上限']) || 100));
      const results: { 文件: string; 行号: number; 内容: string }[] = [];
      for (const f of files) {
        if (results.length >= limit) break;
        if (!isTextLike(f)) continue;
        let st;
        try {
          st = statSync(f);
        } catch {
          continue;
        }
        if (st.size > MAX_FILE_BYTES) continue;
        let text: string;
        try {
          text = decodeContent(readFileSync(f));
        } catch {
          continue;
        }
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length && results.length < limit; i++) {
          if (re.test(lines[i])) {
            results.push({ 文件: relative(base.path, f).split(sep).join('/'), 行号: i + 1, 内容: lines[i].slice(0, 300) });
          }
        }
      }
      return { success: true, data: { 搜索根目录: base.path, 搜索内容: String(input['搜索内容']), 命中条数: results.length, 搜索结果: results } };
    } catch (e: any) {
      return { success: false, error: `搜索失败: ${e.message}` };
    }
  },
};

/** 文件系统工具注册表 */
export function getFileTools(): AgentTool[] {
  return [readFileTool, writeFileTool, listDirTool, globFilesTool, grepFilesTool];
}

