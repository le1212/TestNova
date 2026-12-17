/** GitLab 应用服务共用的鉴权、错误与行映射工具。 */
import { ApiError, fail } from '../errors.js';
import type { AuthedUser } from '../auth.js';
import { canAccessProjectAsync, hasPermissionAsync, isSystemAdminAsync } from '../rbac.js';
import { getSecretBox, maskSecret } from '../lib/secretBox.js';
import { isValidGlob } from './regression/glob.js';
import { isRepositorySyncing } from './gitlab/sync.js';
import * as gitlabRepo from '../repositories/gitlab.js';

export function positiveId(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function requireId(value: unknown, message: string): number {
  const id = positiveId(value);
  if (!id) fail(400, message);
  return id;
}

/** 与路由原语义一致：缺失项目 400、跨项目 404 同形、缺少权限 403 带 permission 字段。 */
export async function requireProject(actor: AuthedUser, projectId: number | null, permission?: string): Promise<void> {
  if (!projectId) fail(400, '缺少项目 ID');
  if (!(await canAccessProjectAsync(actor.id, projectId))) {
    throw new ApiError(404, '项目不存在或无权访问', { error: 'project_not_found', message: '项目不存在或无权访问' });
  }
  if (permission && !await hasPermissionAsync(actor.id, permission, projectId)) {
    throw new ApiError(403, `缺少权限：${permission}`, {
      error: 'permission_denied',
      permission,
      message: `缺少权限：${permission}`,
    });
  }
}

export async function requireSystemAdmin(actor: AuthedUser): Promise<void> {
  if (!(await isSystemAdminAsync(actor.id))) fail(403, '只有系统管理员可以管理 GitLab 连接与同步设置');
}

export function actorName(actor: AuthedUser): string {
  return actor.display_name || actor.username || '系统';
}

export function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function tokenHint(encrypted: string): string {
  try {
    return maskSecret(getSecretBox().decrypt(encrypted));
  } catch {
    return '需重新保存';
  }
}

export function normalizeBranchPatterns(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(400, '分支规则必须是字符串数组');
  const patterns = [...new Set(value.map((item) => String(item).trim()).filter(Boolean))];
  if (patterns.length > 20) fail(400, '分支规则最多 20 条');
  for (const pattern of patterns) {
    if (pattern.length > 200) fail(400, '单条分支规则不能超过 200 字符');
    if (!isValidGlob(pattern)) fail(400, `分支规则格式不正确：${pattern}`);
  }
  return patterns;
}

export function parseIsoFilter(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) fail(400, `${label}格式不正确`);
  return date.toISOString();
}

export function repoListRow(row: gitlabRepo.GitLabRepositoryListRow): Record<string, unknown> {
  return {
    ...row,
    sync_enabled: Boolean(row.sync_enabled),
    connection_enabled: Boolean(row.connection_enabled),
    branch_patterns: parseJsonArray(row.branch_patterns),
    syncing: isRepositorySyncing(Number(row.id)),
  };
}
