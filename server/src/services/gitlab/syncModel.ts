/** GitLab 推送事实的日期/分支/提交/文件规范化（纯函数）。 */
import type { GitLabCommit, GitLabDiff, GitLabEvent } from './client.js';
import { matchesGlob } from '../regression/glob.js';

const MAX_FILES_PER_PUSH = 500;

export function nowIso(date?: Date): string {
  return (date || new Date()).toISOString();
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86400000);
}

export function datePart(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function toIso(value: unknown): string | null {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function normalizeRef(ref: unknown): string {
  return String(ref || '').replace(/^refs\/heads\//, '').trim();
}

export function parseBranchPatterns(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed.map((item) => String(item).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function branchAllowed(ref: string, defaultBranch: string | null, patterns: string[]): boolean {
  if (!ref) return false;
  if (patterns.length) return patterns.some((pattern) => pattern === ref || matchesGlob(ref, pattern));
  return defaultBranch ? ref === defaultBranch : true;
}

export function isPushEvent(event: GitLabEvent): boolean {
  const push = event.push_data;
  if (!push) return false;
  const action = String(event.action_name || '');
  return action.startsWith('pushed') || Boolean(push.action);
}

export function pushEventKey(event: GitLabEvent): string {
  if (event.id !== undefined && event.id !== null) return `evt:${event.id}`;
  const push = event.push_data || {};
  return `push:${normalizeRef(push.ref)}:${push.commit_to || ''}:${event.created_at || ''}:${push.action || ''}`;
}

export function isZeroSha(value: string | null | undefined): boolean {
  return !value || /^0+$/.test(String(value));
}

export function normalizeCommit(commit: GitLabCommit): {
  sha: string;
  title: string;
  message: string;
  author_name: string;
  author_email: string;
  committed_at: string | null;
} {
  const message = String(commit.message || '');
  const title = String(commit.title || message.split('\n')[0] || '').trim();
  return {
    sha: String(commit.id || '').trim(),
    title: title.slice(0, 500),
    message: message.slice(0, 10000),
    author_name: String(commit.author_name || '').slice(0, 200),
    author_email: String(commit.author_email || '').slice(0, 200),
    committed_at: toIso(commit.committed_date || commit.created_at),
  };
}

export function countDiffLines(diff: string | undefined): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of String(diff || '').split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions++;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
  }
  return { additions, deletions };
}

/** 从完整 diff 中抽取可读摘要：hunk 头 + 增删行，限 40 行/900 字符，避免整段 diff 入库。 */
export function buildDiffExcerpt(diff: string | undefined): { excerpt: string | null; truncated: boolean } {
  const text = String(diff || '');
  if (!text) return { excerpt: null, truncated: false };
  const picked: string[] = [];
  let chars = 0;
  for (const line of text.split('\n')) {
    const meaningful = line.startsWith('@@')
      || (line.startsWith('+') && !line.startsWith('+++'))
      || (line.startsWith('-') && !line.startsWith('---'));
    if (!meaningful) continue;
    const clipped = line.length > 220 ? `${line.slice(0, 220)}…` : line;
    if (picked.length >= 40 || chars + clipped.length > 900) {
      return { excerpt: picked.join('\n'), truncated: true };
    }
    picked.push(clipped);
    chars += clipped.length + 1;
  }
  return { excerpt: picked.length ? picked.join('\n') : null, truncated: false };
}

export function normalizeDiff(diff: GitLabDiff): { path: string; old_path: string; change_type: string; additions: number; deletions: number; incomplete: boolean; excerpt: string | null; complete: boolean } | null {
  const path = String(diff.new_path || diff.old_path || '').trim();
  if (!path) return null;
  const changeType = diff.new_file ? 'added' : diff.deleted_file ? 'deleted' : diff.renamed_file ? 'renamed' : 'modified';
  const counts = countDiffLines(diff.diff);
  const excerpt = buildDiffExcerpt(diff.diff);
  const incomplete = Boolean(diff.too_large || diff.collapsed);
  return {
    path,
    old_path: String(diff.old_path || path),
    change_type: changeType,
    additions: counts.additions,
    deletions: counts.deletions,
    incomplete,
    excerpt: excerpt.excerpt,
    complete: !incomplete && !excerpt.truncated,
  };
}

export function dedupeFiles(files: Array<NonNullable<ReturnType<typeof normalizeDiff>>>): { files: Array<NonNullable<ReturnType<typeof normalizeDiff>>>; truncated: boolean } {
  const map = new Map<string, NonNullable<ReturnType<typeof normalizeDiff>>>();
  for (const file of files) map.set(file.path, file);
  const values = [...map.values()];
  return { files: values.slice(0, MAX_FILES_PER_PUSH), truncated: values.length > MAX_FILES_PER_PUSH };
}


