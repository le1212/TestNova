/** GitLab REST v4 客户端：最小权限 Token、只读请求、超时/重试/分页与凭据脱敏。 */

export interface GitLabProject {
  id: number;
  name: string;
  path_with_namespace: string;
  default_branch?: string | null;
  web_url?: string;
}

export interface GitLabUser {
  id: number;
  username: string;
  name: string;
}

export interface GitLabPushData {
  commit_count?: number;
  action?: string;
  ref_type?: string;
  commit_from?: string | null;
  commit_to?: string | null;
  ref?: string | null;
  commit_title?: string | null;
}

export interface GitLabEvent {
  id?: number;
  project_id?: number;
  action_name?: string;
  target_title?: string;
  created_at?: string;
  author?: { name?: string; email?: string; username?: string };
  push_data?: GitLabPushData;
}

export interface GitLabCommit {
  id: string;
  title?: string;
  message?: string;
  author_name?: string;
  author_email?: string;
  committed_date?: string;
  created_at?: string;
}

export interface GitLabDiff {
  old_path: string;
  new_path: string;
  new_file?: boolean;
  deleted_file?: boolean;
  renamed_file?: boolean;
  too_large?: boolean;
  collapsed?: boolean;
  diff?: string;
}

export interface GitLabCompare {
  commits?: GitLabCommit[];
  diffs?: GitLabDiff[];
  compare_timeout?: boolean;
  compare_same_ref?: boolean;
}

export interface GitLabEventPage {
  items: GitLabEvent[];
  nextPage: number | null;
}

export interface GitLabClientOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
}

export class GitLabError extends Error {
  readonly status: number | null;
  readonly retryable: boolean;

  constructor(message: string, status: number | null = null, retryable = false) {
    super(message);
    this.name = 'GitLabError';
    this.status = status;
    this.retryable = retryable;
  }
}

/** 规范化实例地址：只保留协议/主机/路径前缀，兼容用户误填的 /api/v4 后缀。 */
export function normalizeGitLabBaseUrl(input: string): string {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('GitLab 地址不能为空');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('GitLab 地址格式不正确');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('GitLab 地址必须是 http 或 https');
  if (url.username || url.password) throw new Error('GitLab 地址不能包含账号密码');
  if (url.search || url.hash) throw new Error('GitLab 地址不能包含查询参数或锚点');
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/api/v4')) pathname = pathname.slice(0, -'/api/v4'.length);
  return `${url.protocol}//${url.host}${pathname}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.min(Math.max(date - Date.now(), 0), 30_000);
  return null;
}

export interface GitLabClient {
  getCurrentUser(): Promise<GitLabUser>;
  getProject(ref: string | number): Promise<GitLabProject>;
  listProjectEvents(projectId: number, options: { after: string; before: string; page: number; perPage: number }): Promise<GitLabEventPage>;
  compare(projectId: number, from: string, to: string): Promise<GitLabCompare>;
  listCommits(projectId: number, options: { refName: string; since: string; until: string; perPage: number; page?: number }): Promise<GitLabCommit[]>;
  commitDiff(projectId: number, sha: string): Promise<GitLabDiff[]>;
}

export function createGitLabClient(options: GitLabClientOptions): GitLabClient {
  const baseUrl = normalizeGitLabBaseUrl(options.baseUrl);
  const token = String(options.token || '').trim();
  if (!token) throw new Error('GitLab Token 不能为空');
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const retries = Math.max(0, options.retries ?? 2);

  async function request<T>(path: string, params: Record<string, string | number | undefined> = {}): Promise<{ data: T; headers: Headers }> {
    const url = new URL(`${baseUrl}/api/v4${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url.toString(), {
          method: 'GET',
          headers: {
            'PRIVATE-TOKEN': token,
            Accept: 'application/json',
          },
          redirect: 'error',
          signal: controller.signal,
        });
        if (response.ok) {
          const text = await response.text();
          let data: T;
          try {
            data = (text ? JSON.parse(text) : null) as T;
          } catch {
            throw new GitLabError('GitLab 返回了无法解析的数据', response.status, false);
          }
          return { data, headers: response.headers };
        }
        const bodyText = await response.text().catch(() => '');
        let message = '';
        try {
          const parsed = JSON.parse(bodyText);
          message = String(parsed?.message || parsed?.error || '');
        } catch {
          message = bodyText.slice(0, 200);
        }
        const retryable = response.status === 429 || response.status >= 500;
        const error = new GitLabError(
          `GitLab 请求失败（HTTP ${response.status}）${message ? `：${message}` : ''}`,
          response.status,
          retryable
        );
        if (!retryable || attempt === retries) throw error;
        lastError = error;
        const delay = retryAfterMs(response.headers.get('retry-after')) ?? Math.min(1000 * 2 ** attempt, 8000);
        await sleep(delay);
      } catch (error) {
        // AbortError/网络错误同样属于可重试；HTTP 错误已在上面决定是否重试。
        if (error instanceof GitLabError) {
          if (!error.retryable || attempt === retries) throw error;
          lastError = error;
        } else {
          if (attempt === retries) {
            const reason = error instanceof Error && error.name === 'AbortError' ? '请求超时' : '网络不可达';
            throw new GitLabError(`GitLab ${reason}，请检查实例地址与服务端网络`, null, false);
          }
          lastError = error;
        }
        await sleep(Math.min(1000 * 2 ** attempt, 8000));
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError instanceof Error ? lastError : new GitLabError('GitLab 请求失败');
  }

  function projectPath(projectId: number | string): string {
    return encodeURIComponent(String(projectId));
  }

  function nextPage(headers: Headers): number | null {
    const value = headers.get('x-next-page');
    if (!value) return null;
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }

  return {
    async getCurrentUser() {
      const { data } = await request<GitLabUser>('/user');
      return data;
    },

    async getProject(ref) {
      const { data } = await request<GitLabProject>(`/projects/${projectPath(ref)}`);
      return data;
    },

    async listProjectEvents(projectId, options) {
      const { data, headers } = await request<GitLabEvent[]>(`/projects/${projectPath(projectId)}/events`, {
        action: 'pushed',
        after: options.after,
        before: options.before,
        per_page: options.perPage,
        page: options.page,
      });
      return { items: Array.isArray(data) ? data : [], nextPage: nextPage(headers) };
    },

    async compare(projectId, from, to) {
      const { data } = await request<GitLabCompare>(`/projects/${projectPath(projectId)}/repository/compare`, {
        from,
        to,
        straight: 'true',
      });
      return data || {};
    },

    async listCommits(projectId, options) {
      const { data } = await request<GitLabCommit[]>(`/projects/${projectPath(projectId)}/repository/commits`, {
        ref_name: options.refName,
        since: options.since,
        until: options.until,
        per_page: options.perPage,
        page: options.page ?? 1,
      });
      return Array.isArray(data) ? data : [];
    },

    async commitDiff(projectId, sha) {
      const all: GitLabDiff[] = [];
      for (let page = 1; page <= 10; page++) {
        const { data } = await request<GitLabDiff[]>(`/projects/${projectPath(projectId)}/repository/commits/${encodeURIComponent(sha)}/diff`, {
          per_page: 100,
          page,
        });
        const items = Array.isArray(data) ? data : [];
        all.push(...items);
        if (items.length < 100) break;
      }
      return all;
    },
  };
}
