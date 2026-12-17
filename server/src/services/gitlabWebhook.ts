/** GitLab Webhook 用例：密钥校验、push 事件解析/入库、后台分析与 Secret 管理。 */
import { timingSafeEqual, randomBytes } from 'node:crypto';
import { asyncDb } from '../db.js';
import { createGitLabClient } from './gitlab/client.js';
import { getSecretBox } from '../lib/secretBox.js';
import { getGitLabSyncSettings, isRepositorySyncing, ingestPushEvent, analyzePendingPushes, parseBranchPatterns } from './gitlab/sync.js';
import { matchesGlob } from './regression/glob.js';
import { findSettingValue, upsertSettingValue } from '../modules/settings/index.js';
import {
  countPendingGitlabPushes,
  findEnabledGitlabConnectionBrief,
  findGitlabPushByAfterSha,
  findGitlabRepositoryForWebhook,
  listEnabledGitlabConnectionSecretRows,
  listEnabledGitlabConnections,
} from '../repositories/gitlabWebhook.js';

export interface WebhookResult {
  status: number;
  body?: Record<string, unknown>;
  empty?: boolean;
}

/** 密钥校验：Secret Token 与各启用连接保存的 webhook_secret 常量时间比对，任一命中即可。 */
async function verifySecretToken(header: string | undefined): Promise<{ connection: any } | null> {
  if (!header) return null;
  const headerBuf = Buffer.from(header, 'utf8');
  const connections = await listEnabledGitlabConnections();
  for (const connection of connections) {
    const secret = String((await findSettingValue(`gitlab.webhook_secret.${connection.id}`)) || '');
    if (!secret) continue;
    const secretBuf = Buffer.from(secret, 'utf8');
    if (secretBuf.length === headerBuf.length && timingSafeEqual(secretBuf, headerBuf)) {
      return { connection };
    }
  }
  return null;
}

/**
 * webhook 载荷 → GitLabEvent 形态：复用 ingestPush 的落库逻辑。
 * 只处理 Push Hook；分支白名单与连接启用状态沿用同步链路口径。
 */
function parsePushHook(body: any): { event: any; projectPath: string | null; projectId: number | null; ref: string } | null {
  if (!body || body.object_kind !== 'push') return null;
  const push = body;
  const ref = String(push.ref || '').replace(/^refs\/heads\//, '');
  const commits = Array.isArray(push.commits) ? push.commits : [];
  const gitlabProjectId = Number(push.project?.id || push.project_id) || null;
  const projectPath = String(push.project?.path_with_namespace || '') || null;
  if (!gitlabProjectId && !projectPath) return null;
  const lastCommit = push.after && /^0+$/.test(String(push.after)) ? null : commits[commits.length - 1] || null;
  return {
    ref,
    projectPath,
    projectId: gitlabProjectId,
    event: {
      id: undefined,
      action_name: 'pushed to',
      created_at: new Date().toISOString(),
      author: {
        name: String(push.user_name || push.user_username || lastCommit?.author?.name || ''),
        email: String(lastCommit?.author?.email || push.user_email || ''),
      },
      push_data: {
        commit_count: Number(push.total_commits_count ?? commits.length) || 0,
        action: 'updated',
        ref_type: 'branch',
        commit_from: push.before || null,
        commit_to: push.after || null,
        ref,
        commit_title: String(lastCommit?.message || '').split('\n')[0] || '',
      },
    },
  };
}

export async function handleGitlabWebhook(secretHeader: string | undefined, body: any): Promise<WebhookResult> {
  const settings = await getGitLabSyncSettings();
  if (!settings.enabled) {
    return { status: 503, body: { error: 'GitLab 同步已停用' } };
  }
  const verified = await verifySecretToken(secretHeader);
  if (!verified) {
    return { status: 401, body: { error: 'webhook Secret Token 缺失或不匹配' } };
  }
  const parsed = parsePushHook(body);
  if (!parsed) {
    // 非 push 事件（MR/CI 等）：明确 204 接收但不处理，避免 GitLab 反复重试
    return { status: 204, empty: true };
  }
  const repo = await findGitlabRepositoryForWebhook(
    Number(verified.connection.id),
    parsed.projectId,
    parsed.projectPath,
  );
  if (!repo) {
    return { status: 202, body: { ok: true, ignored: '未绑定的 GitLab 项目' } };
  }
  if (!Number(repo.connection_enabled)) {
    return { status: 202, body: { ok: true, ignored: '连接已停用' } };
  }
  const patterns = parseBranchPatterns(repo.branch_patterns);
  if (!parsed.ref) {
    return { status: 202, body: { ok: true, ignored: '非分支推送' } };
  }
  const allowed = patterns.length
    ? patterns.some((pattern) => pattern === parsed.ref || matchesGlob(parsed.ref, pattern))
    : (!repo.default_branch || parsed.ref === repo.default_branch);
  if (!allowed) {
    return { status: 202, body: { ok: true, ignored: `分支 ${parsed.ref} 不在同步范围` } };
  }
  // 幂等：同一 after SHA 已入库则直接确认（GitLab 会重试 webhook）
  const duplicate = await findGitlabPushByAfterSha(Number(repo.id), String(body?.after || ''));
  if (duplicate) {
    return { status: 202, body: { ok: true, duplicate: true } };
  }
  if (isRepositorySyncing(Number(repo.id))) {
    return { status: 202, body: { ok: true, ignored: '该仓库正在同步，本次推送将由每日同步覆盖' } };
  }
  let token: string;
  try {
    token = getSecretBox().decrypt(repo.token_encrypted);
  } catch {
    return { status: 500, body: { error: 'GitLab Token 解密失败，请重新保存连接凭据' } };
  }
  const client = createGitLabClient({ baseUrl: repo.base_url, token });
  const stats = { pushes_found: 0, pushes_created: 0, commits_found: 0, files_found: 0, candidates_created: 0 };
  const errors: string[] = [];
  // ingestPushEvent 为 async（compare/diff 拉取）；webhook 必须秒回，转后台处理并立即 202
  void (async () => {
    try {
      await ingestPushEvent({ database: asyncDb, client, repository: repo, event: parsed.event, stats, errors });
      const pending = await countPendingGitlabPushes();
      if (pending > 0) {
        await analyzePendingPushes('auto', { database: asyncDb, limit: 10 });
      }
    } catch (error) {
      console.warn(`[gitlab] webhook 处理失败：${error instanceof Error ? error.message : error}`);
    }
  })();
  return { status: 202, body: { ok: true, queued: true } };
}

async function getWebhookSecret(connectionId: number): Promise<string> {
  return String((await findSettingValue(`gitlab.webhook_secret.${connectionId}`)) || '');
}

async function setWebhookSecret(connectionId: number, secret: string): Promise<void> {
  await upsertSettingValue(`gitlab.webhook_secret.${connectionId}`, String(secret || '').trim());
}

/** Webhook Secret 管理（系统管理员）：生成/查看/重置各连接的 Secret Token。 */
export async function listWebhookSecretConnections() {
  const rows = await listEnabledGitlabConnectionSecretRows();
  const result = [];
  for (const row of rows) {
    result.push({ ...row, secret_configured: Boolean(await getWebhookSecret(Number(row.id))) });
  }
  return result;
}

export async function rotateWebhookSecret(connectionId: number): Promise<WebhookResult> {
  const connection = await findEnabledGitlabConnectionBrief(connectionId);
  if (!connection) {
    return { status: 404, body: { error: '连接不存在或已停用' } };
  }
  const secret = randomBytes(24).toString('base64url');
  await setWebhookSecret(connectionId, secret);
  return { status: 200, body: { secret, webhook_url: '/api/gitlab-webhook' } };
}
