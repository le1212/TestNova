/**
 * 工具结果落盘句柄：超过行内配额的工具输出写入 data/ai-tool-results，
 * 模型拿到「句柄 + 预览」，用 read_tool_result 按偏移分段读取或按关键词定位，
 * 避免大结果撑爆上下文。句柄文件只服务 agent 运行内的补读，24 小时过期、超量淘汰最旧。
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AI_TOOL_RESULT_DIR } from '../db.js';

const HANDLE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_HANDLE_FILES = 100;
/** 单次读取窗口与关键词命中上限：保证 read_tool_result 自身永不超出行内配额 */
export const READ_WINDOW_CHARS = 6000;
const KEYWORD_MATCH_CAP = 8;
const KEYWORD_CONTEXT_CHARS = 200;

export function isValidHandle(handle: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(handle);
}

export function saveToolResult(toolName: string, output: string): { handle: string } {
  pruneExpiredHandles();
  const handle = randomUUID();
  writeFileSync(
    join(AI_TOOL_RESULT_DIR, `${handle}.json`),
    JSON.stringify({ tool: toolName, created_at: new Date().toISOString(), output }),
    'utf8'
  );
  return { handle };
}

export function loadToolResult(handle: string): { tool: string; output: string } | null {
  if (!isValidHandle(handle)) return null;
  try {
    const raw = JSON.parse(readFileSync(join(AI_TOOL_RESULT_DIR, `${handle}.json`), 'utf8'));
    if (typeof raw?.output !== 'string') return null;
    return { tool: String(raw.tool || ''), output: raw.output };
  } catch {
    return null;
  }
}

/** 关键词检索：返回带前后文的命中片段（上限 KEYWORD_MATCH_CAP 处） */
export function searchToolResult(output: string, keyword: string): { position: number; context: string }[] {
  const hits: { position: number; context: string }[] = [];
  let from = 0;
  while (hits.length < KEYWORD_MATCH_CAP) {
    const at = output.indexOf(keyword, from);
    if (at < 0) break;
    hits.push({
      position: at,
      context: output.slice(Math.max(0, at - KEYWORD_CONTEXT_CHARS), at + keyword.length + KEYWORD_CONTEXT_CHARS),
    });
    from = at + keyword.length;
  }
  return hits;
}

function pruneExpiredHandles(): void {
  let files: string[];
  try {
    files = readdirSync(AI_TOOL_RESULT_DIR).filter((f) => f.endsWith('.json'));
  } catch {
    return;
  }
  const now = Date.now();
  const entries = files
    .map((file) => {
      try {
        return { file, mtimeMs: statSync(join(AI_TOOL_RESULT_DIR, file)).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((e): e is { file: string; mtimeMs: number } => e !== null)
    .sort((a, b) => a.mtimeMs - b.mtimeMs);
  // +1：本次即将新增一个句柄文件，超出上限的部分连本号一起从最旧开始删
  const overflow = Math.max(0, entries.length + 1 - MAX_HANDLE_FILES);
  entries.forEach((e, i) => {
    const expired = now - e.mtimeMs > HANDLE_TTL_MS;
    if (expired || i < overflow) {
      try {
        unlinkSync(join(AI_TOOL_RESULT_DIR, e.file));
      } catch {
        /* 已被并发清理时忽略 */
      }
    }
  });
}
