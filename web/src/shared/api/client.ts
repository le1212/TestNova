/** HTTP 客户端、认证拦截器、文件传输和模块树工具。 */
import axios from 'axios';

declare module 'axios' {
  export interface AxiosRequestConfig {
    /** 后台轮询等可容忍失败的请求：失败时不触发全局错误提示，由调用方决定重试或收敛 */
    suppressErrorToast?: boolean;
  }
}

let onHttpError: ((message: string) => void) | undefined;

export function setHttpErrorHandler(handler: ((message: string) => void) | undefined) {
  onHttpError = handler;
}

/** 普通接口默认超时：快速失败，不再让卡住的请求把页面 loading 挂住（此前为 600000 即 10 分钟）。 */
export const DEFAULT_TIMEOUT_MS = 30000;
/** 确认超过 30s 的长耗时调用逐一放宽：备份全量导出/恢复、导入会话提交（试算+落库）、附件/备份文件下载。 */
export const LONG_TIMEOUT_MS = 300000;

export const http = axios.create({
  baseURL: '/api',
  timeout: DEFAULT_TIMEOUT_MS,
});

// 为所有 API 请求自动附加当前令牌，避免页面重复编写请求头逻辑。
http.interceptors.request.use((config) => {
  const token = localStorage.getItem('tcm_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

http.interceptors.response.use(
  (res) => res,
  (err) => {
    const status = err.response?.status;
    const isCaseOptimize = String(err.config?.url || '').includes('/ai/optimize-case');
    const isPublicShare = String(err.config?.url || '').includes('/defects/share/');
    // 错误文案优先取后端 message（人类可读），回退 error 机器码（部分端点只返回 error）
    const msg = err.response?.data?.message || err.response?.data?.error || err.message || '请求失败';
    if (status === 401 && !isPublicShare) {
      localStorage.removeItem('tcm_token');
      localStorage.removeItem('tcm_user');
      // 带当前地址回跳：会话过期后重新登录可以回到授权页/当前工作现场，而不是一律丢到项目列表
      if (!location.pathname.startsWith('/login')) {
        const current = `${location.pathname}${location.search}`;
        location.href = `/login?redirect=${encodeURIComponent(current)}`;
      }
    }
    if (!err.config?.suppressErrorToast) {
      onHttpError?.(isCaseOptimize ? (status === 400 ? '请先填写标题、步骤、前置条件或预期结果' : 'AI 服务暂不可用，请检查 AI 配置后重试') : msg);
    }
    return Promise.reject(err);
  }
);

/**
 * 同 URL 并发 GET 合并：同一份数据在同一时刻被两个入口请求时（例如用例详情页本体与
 * 悬浮助手的页面上下文各取一次详情），共用同一个在途请求，只发一次往返。
 * 只合并无 signal 的普通 GET（取消语义不同不合并），请求结束后立即出表，不影响后续刷新。
 */
const inflightGets = new Map<string, Promise<unknown>>();
const rawGet = http.get.bind(http);
http.get = ((url: string, config?: Parameters<typeof rawGet>[1]) => {
  if (config?.signal) return rawGet(url, config);
  const params = config?.params ? JSON.stringify(config.params) : '';
  const key = `${url}|${params}|${config?.responseType || ''}`;
  const existing = inflightGets.get(key);
  if (existing) return existing as ReturnType<typeof rawGet>;
  const promise = rawGet(url, config).finally(() => {
    if (inflightGets.get(key) === promise) inflightGets.delete(key);
  }) as Promise<unknown>;
  inflightGets.set(key, promise);
  return promise as ReturnType<typeof rawGet>;
}) as typeof http.get;

export async function download(url: string, data?: unknown, filename?: string) {
  const res = await axios.post(
    url,
    data ?? {},
    {
      baseURL: '/api',
      headers: { Authorization: `Bearer ${localStorage.getItem('tcm_token') || ''}` },
      responseType: 'blob',
      timeout: LONG_TIMEOUT_MS,
    }
  );
  triggerDownload(res.data, filename);
}

export function triggerDownload(blob: Blob, filename?: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'download';
  a.click();
  URL.revokeObjectURL(url);
}

/** 下载服务端生成的文件（报告/导入导出产物），返回 Blob 交给 triggerDownload。 */
export async function downloadServerFile(file: string): Promise<Blob> {
  const res = await http.get(`/import/download/${file}`, { responseType: 'blob', timeout: LONG_TIMEOUT_MS });
  return res.data as Blob;
}

/** 附件上传上限（MB）：证据录屏视频普遍较大，与服务端 multer 限制保持一致 */
export const UPLOAD_MAX_MB = 200;

/** 附件上传可选项：onProgress 回传 0-100 的整数百分比，signal 用于中途取消（取消后抛出的错误带 canceled 标记）。 */
export interface UploadOptions {
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export async function upload(url: string, file: File, extra?: Record<string, unknown>, options?: UploadOptions) {
  if (file.size > UPLOAD_MAX_MB * 1024 * 1024) {
    throw new Error(`文件超过 ${UPLOAD_MAX_MB}MB 限制（当前约 ${Math.ceil(file.size / 1024 / 1024)}MB），请压缩后重试`);
  }
  const form = new FormData();
  form.append('file', file);
  for (const [k, v] of Object.entries(extra || {})) form.append(k, String(v));
  try {
    const res = await axios.post(url, form, {
      baseURL: '/api',
      headers: { Authorization: `Bearer ${localStorage.getItem('tcm_token') || ''}` },
      signal: options?.signal,
      onUploadProgress: (event) => {
        if (options?.onProgress && event.total) options.onProgress(Math.round((event.loaded / event.total) * 100));
      },
    });
    return res.data;
  } catch (error: any) {
    if (axios.isCancel(error)) {
      const canceled = new Error('上传已取消');
      (canceled as any).canceled = true;
      throw canceled;
    }
    throw new Error(error?.response?.data?.error || error?.message || '上传失败');
  }
}

export async function downloadAttachment(storedName: string) {
  const res = await axios.get(`/api/execution/attachments/${encodeURIComponent(storedName)}`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('tcm_token') || ''}` },
    responseType: 'blob',
    timeout: LONG_TIMEOUT_MS,
  });
  const disposition = res.headers['content-disposition'] || '';
  const m = disposition.match(/filename\*=UTF-8''([^;]+)/);
  const filename = m ? decodeURIComponent(m[1]) : storedName;
  triggerDownload(res.data, filename);
}

export interface ModuleNode {
  id: number;
  project_id: number;
  name: string;
  sort: number;
  parent_id: number | null;
}

export interface ModuleTreeNode {
  title: string;
  value: number;
  key: number;
  children: ModuleTreeNode[];
}

export function buildModuleTree(modules: ModuleNode[]): ModuleTreeNode[] {
  // 先按父节点建立索引，再递归生成 TreeSelect 所需的树结构。
  const byParent = new Map<number | null, ModuleNode[]>();
  for (const m of modules) {
    const list = byParent.get(m.parent_id ?? null) || [];
    list.push(m);
    byParent.set(m.parent_id ?? null, list);
  }
  for (const list of byParent.values()) list.sort((a, b) => a.sort - b.sort || a.id - b.id);
  const build = (parentId: number | null): ModuleTreeNode[] =>
    (byParent.get(parentId) || []).map((m) => ({
      title: m.name,
      value: m.id,
      key: m.id,
      children: build(m.id),
    }));
  return build(null);
}

export function moduleIdToPath(modules: ModuleNode[], moduleId: number | null | undefined): number[] {
  if (!moduleId) return [];
  const path: number[] = [];
  let cur = modules.find((m) => m.id === moduleId);
  let guard = 0;
  while (cur && guard < 10) {
    path.unshift(cur.id);
    cur = cur.parent_id ? modules.find((m) => m.id === cur!.parent_id) : undefined;
    guard++;
  }
  return path;
}
