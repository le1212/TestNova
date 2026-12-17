/** GitLab 连接与仓库管理。 */
import type { AuthedUser } from '../auth.js';
import { isSystemAdminAsync } from '../rbac.js';
import { fail } from '../errors.js';
import { logAudit } from '../modules/platform/public.js';
import { getSecretBox, maskSecret } from '../lib/secretBox.js';
import { createGitLabClient, normalizeGitLabBaseUrl } from './gitlab/client.js';
import { isRepositorySyncing, syncAllRepositories, syncRepository } from './gitlab/sync.js';
import * as gitlabRepo from '../repositories/gitlab.js';
import { actorName, normalizeBranchPatterns, positiveId, parseJsonArray, repoListRow, requireId, requireProject, requireSystemAdmin, tokenHint } from './gitlabShared.js';

/* ---------------- 连接 ---------------- */

export async function listConnections(actor: AuthedUser): Promise<Array<Record<string, unknown>>> {
  await requireSystemAdmin(actor);
  const rows = await gitlabRepo.listConnectionRows();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    base_url: row.base_url,
    enabled: Boolean(row.enabled),
    repo_count: Number(row.repo_count),
    token_hint: tokenHint(row.token_encrypted),
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
}

export async function createConnection(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  await requireSystemAdmin(actor);
  const name = String(body?.name || '').trim();
  const token = String(body?.token || '').trim();
  if (!name) fail(400, '连接名称不能为空');
  if (name.length > 100) fail(400, '连接名称不能超过 100 字符');
  if (!token) fail(400, 'GitLab Token 不能为空');
  let baseUrl: string;
  try {
    baseUrl = normalizeGitLabBaseUrl(String(body?.base_url || ''));
  } catch (error) {
    fail(400, error instanceof Error ? error.message : 'GitLab 地址格式不正确');
  }
  if (await gitlabRepo.findConnectionByBaseUrl(baseUrl)) fail(409, '该 GitLab 实例已存在连接');
  let account: string;
  try {
    const client = createGitLabClient({ baseUrl, token });
    const user = await client.getCurrentUser();
    account = user.username || user.name || `#${user.id}`;
  } catch (error) {
    fail(400, `连接校验失败：${error instanceof Error ? error.message : error}`);
  }
  const encrypted = getSecretBox().encrypt(token);
  const id = await gitlabRepo.insertConnection({
    name,
    baseUrl,
    tokenEncrypted: encrypted,
    createdByUserId: actor.id,
  });
  logAudit(actorName(actor), 'gitlab_connection_create', `gitlab_connection:${id}`, `实例=${baseUrl}，账号=${account}`);
  return { id, name, base_url: baseUrl, enabled: true, repo_count: 0, token_hint: maskSecret(token) };
}

export async function updateConnection(
  actor: AuthedUser,
  rawId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  await requireSystemAdmin(actor);
  const id = requireId(rawId, '连接 ID 不正确');
  const current = await gitlabRepo.findConnectionById(id);
  if (!current) fail(404, '连接不存在');
  const name = body?.name === undefined ? current.name : String(body.name).trim();
  if (!name) fail(400, '连接名称不能为空');
  if (name.length > 100) fail(400, '连接名称不能超过 100 字符');
  let baseUrl = current.base_url;
  if (body?.base_url !== undefined) {
    try {
      baseUrl = normalizeGitLabBaseUrl(String(body.base_url || ''));
    } catch (error) {
      fail(400, error instanceof Error ? error.message : 'GitLab 地址格式不正确');
    }
  }
  if (await gitlabRepo.findConnectionByBaseUrlExcluding(baseUrl, id)) {
    fail(409, '该 GitLab 实例已存在连接');
  }
  const tokenInput = body?.token === undefined ? '' : String(body.token).trim();
  let encrypted = current.token_encrypted;
  let account = '';
  if (tokenInput || baseUrl !== current.base_url) {
    let token: string;
    if (tokenInput) token = tokenInput;
    else {
      try {
        token = getSecretBox().decrypt(current.token_encrypted);
      } catch {
        fail(400, '当前 Token 无法解密，请重新填写 Token 后再保存');
      }
    }
    try {
      const client = createGitLabClient({ baseUrl, token });
      const user = await client.getCurrentUser();
      account = user.username || user.name || `#${user.id}`;
    } catch (error) {
      fail(400, `连接校验失败：${error instanceof Error ? error.message : error}`);
    }
    if (tokenInput) encrypted = getSecretBox().encrypt(tokenInput);
  }
  const enabled = body?.enabled === undefined ? Boolean(current.enabled) : Boolean(body.enabled);
  await gitlabRepo.updateConnection(id, { name, baseUrl, tokenEncrypted: encrypted, enabled });
  logAudit(
    actorName(actor),
    'gitlab_connection_update',
    `gitlab_connection:${id}`,
    `实例=${baseUrl}${account ? `，账号=${account}` : ''}，启用=${enabled}`,
  );
  return { id, name, base_url: baseUrl, enabled, token_hint: tokenInput ? maskSecret(tokenInput) : tokenHint(encrypted) };
}

export async function deleteConnection(actor: AuthedUser, rawId: unknown): Promise<{ ok: true }> {
  await requireSystemAdmin(actor);
  const id = requireId(rawId, '连接 ID 不正确');
  const current = await gitlabRepo.findConnectionById(id);
  if (!current) fail(404, '连接不存在');
  const repoCount = await gitlabRepo.countRepositoriesByConnectionId(id);
  if (repoCount > 0) fail(409, `该连接下还有 ${repoCount} 个仓库，请先删除仓库`);
  await gitlabRepo.deleteConnection(id);
  logAudit(actorName(actor), 'gitlab_connection_delete', `gitlab_connection:${id}`, `实例=${current.base_url}`);
  return { ok: true };
}

export async function testConnection(actor: AuthedUser, rawId: unknown): Promise<Record<string, unknown>> {
  await requireSystemAdmin(actor);
  const id = requireId(rawId, '连接 ID 不正确');
  const current = await gitlabRepo.findConnectionById(id);
  if (!current) fail(404, '连接不存在');
  let token: string;
  try {
    token = getSecretBox().decrypt(current.token_encrypted);
  } catch {
    fail(400, 'Token 无法解密，请重新保存连接凭据');
  }
  try {
    const client = createGitLabClient({ baseUrl: current.base_url, token });
    const user = await client.getCurrentUser();
    return { ok: true, user: { id: user.id, username: user.username, name: user.name } };
  } catch (error) {
    fail(400, `连接测试失败：${error instanceof Error ? error.message : error}`);
  }
}

/* ---------------- 仓库 ---------------- */

export async function listRepositories(
  actor: AuthedUser,
  query: Record<string, unknown>,
): Promise<Array<Record<string, unknown>>> {
  const all = String(query.all || '') === '1';
  const projectId = positiveId(query.project_id);
  if (all) {
    if (!await isSystemAdminAsync(actor.id)) fail(403, '只有系统管理员可以查看全部项目仓库');
  } else {
    await requireProject(actor, projectId);
  }
  const rows = await gitlabRepo.listRepositoryRows(all, all ? null : projectId);
  return rows.map(repoListRow);
}

export async function createRepository(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const projectId = positiveId(body?.project_id);
  await requireProject(actor, projectId, 'project.write');
  const connectionId = positiveId(body?.connection_id);
  if (!connectionId) fail(400, '请选择 GitLab 连接');
  const connection = await gitlabRepo.findConnectionById(connectionId);
  if (!connection) fail(404, 'GitLab 连接不存在');
  if (!Number(connection.enabled)) fail(400, '该 GitLab 连接已停用');
  const ref = String(body?.project_path || body?.gitlab_project_id || '').trim();
  if (!ref) fail(400, '请填写 GitLab 项目路径或项目 ID');
  let token: string;
  try {
    token = getSecretBox().decrypt(connection.token_encrypted);
  } catch {
    fail(400, 'GitLab Token 无法解密，请重新保存连接凭据');
  }
  let project: Awaited<ReturnType<ReturnType<typeof createGitLabClient>['getProject']>>;
  try {
    const client = createGitLabClient({ baseUrl: connection.base_url, token });
    project = await client.getProject(ref);
  } catch (error) {
    fail(400, `读取 GitLab 项目失败：${error instanceof Error ? error.message : error}`);
  }
  if (await gitlabRepo.findRepositoryByConnectionAndProject(connectionId, project.id)) {
    fail(409, '该 GitLab 项目已绑定到当前连接');
  }
  const branchPatterns = normalizeBranchPatterns(body?.branch_patterns);
  const name = String(body?.name || project.name || project.path_with_namespace).trim().slice(0, 200);
  const syncEnabled = body?.sync_enabled === undefined ? true : Boolean(body.sync_enabled);
  const id = await gitlabRepo.insertRepository({
    projectId: projectId!,
    connectionId,
    gitlabProjectId: project.id,
    pathWithNamespace: project.path_with_namespace,
    name,
    defaultBranch: project.default_branch || null,
    branchPatternsJson: JSON.stringify(branchPatterns),
    syncEnabled,
    createdByUserId: actor.id,
  });
  logAudit(
    actorName(actor),
    'gitlab_repo_create',
    `gitlab_repo:${id}`,
    `项目=${project.path_with_namespace}，测试项目=${projectId}`,
  );
  const row = await gitlabRepo.findRepositoryListRowById(id);
  if (!row) fail(404, '仓库不存在');
  return repoListRow(row);
}

export async function updateRepository(
  actor: AuthedUser,
  rawId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const id = requireId(rawId, '仓库 ID 不正确');
  const current = await gitlabRepo.findRepositoryById(id);
  if (!current) fail(404, '仓库不存在');
  await requireProject(actor, Number(current.project_id), 'project.write');
  const name = body?.name === undefined ? current.name : String(body.name).trim().slice(0, 200);
  if (!name) fail(400, '仓库名称不能为空');
  const branchPatterns = body?.branch_patterns === undefined
    ? parseJsonArray(current.branch_patterns)
    : normalizeBranchPatterns(body.branch_patterns);
  const syncEnabled = body?.sync_enabled === undefined ? Boolean(current.sync_enabled) : Boolean(body.sync_enabled);
  await gitlabRepo.updateRepository(id, {
    name,
    branchPatternsJson: JSON.stringify(branchPatterns),
    syncEnabled,
  });
  logAudit(
    actorName(actor),
    'gitlab_repo_update',
    `gitlab_repo:${id}`,
    `同步=${syncEnabled}，分支规则=${branchPatterns.join(',') || '默认分支'}`,
  );
  const row = await gitlabRepo.findRepositoryListRowById(id);
  if (!row) fail(404, '仓库不存在');
  return repoListRow(row);
}

export async function deleteRepository(actor: AuthedUser, rawId: unknown): Promise<{ ok: true }> {
  const id = requireId(rawId, '仓库 ID 不正确');
  const current = await gitlabRepo.findRepositoryById(id);
  if (!current) fail(404, '仓库不存在');
  await requireProject(actor, Number(current.project_id), 'project.write');
  await gitlabRepo.deleteRepository(id);
  logAudit(actorName(actor), 'gitlab_repo_delete', `gitlab_repo:${id}`, current.path_with_namespace);
  return { ok: true };
}

export async function startRepositorySync(
  actor: AuthedUser,
  rawId: unknown,
): Promise<{ ok: true; status: 'running' }> {
  const id = requireId(rawId, '仓库 ID 不正确');
  const current = await gitlabRepo.findRepositoryById(id);
  if (!current) fail(404, '仓库不存在');
  await requireProject(actor, Number(current.project_id), 'execution.write');
  if (isRepositorySyncing(id)) fail(409, '该仓库正在同步，请稍后再试');
  void syncRepository(id, { trigger: 'manual' }).catch((error) => {
    console.warn(`[gitlab] 手动同步仓库 #${id} 失败：${error instanceof Error ? error.message : error}`);
  });
  return { ok: true, status: 'running' };
}

export async function getRepositoryStatus(
  actor: AuthedUser,
  rawId: unknown,
): Promise<Record<string, unknown>> {
  const id = requireId(rawId, '仓库 ID 不正确');
  const current = await gitlabRepo.findRepositoryListRowById(id);
  if (!current) fail(404, '仓库不存在');
  await requireProject(actor, Number(current.project_id));
  const lastRun = await gitlabRepo.findLatestSyncRun(id);
  const counts = await gitlabRepo.countRepositoryStatus(id);
  return {
    repository: repoListRow(current),
    last_run: lastRun || null,
    counts,
  };
}

export async function syncRepositories(
  actor: AuthedUser,
  rawProjectId: unknown,
): Promise<Record<string, unknown>> {
  const projectId = positiveId(rawProjectId);
  if (projectId) {
    await requireProject(actor, projectId, 'execution.write');
    const repos = await gitlabRepo.listSyncEnabledRepositoryIds(projectId);
    void (async () => {
      for (const repositoryId of repos) {
        if (isRepositorySyncing(repositoryId)) continue;
        try {
          await syncRepository(repositoryId, { trigger: 'manual' });
        } catch (error) {
          console.warn(`[gitlab] 手动同步仓库 #${repositoryId} 失败：${error instanceof Error ? error.message : error}`);
        }
      }
    })();
    return { ok: true, status: 'running', repositories: repos.length };
  }
  await requireSystemAdmin(actor);
  void syncAllRepositories('manual').catch((error) => {
    console.warn(`[gitlab] 手动全量同步失败：${error instanceof Error ? error.message : error}`);
  });
  return { ok: true, status: 'running' };
}
