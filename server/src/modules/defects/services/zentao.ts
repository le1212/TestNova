/**
 * 禅道 REST API 适配器（P2，对标 MeterSphere「服务集成 + 缺陷双向同步」）。
 * 协议依据禅道官方手册（www.zentao.net/book/api/，2026-11 原文核实）：
 * - 认证：/api.php?m=...&f=...&code=<应用代号>&time=<时间戳>&token=md5(code+key+time)，时间戳一次性；
 * - 读：GET api.php?m=bug&f=browse&productID=N&t=json（browseType：all/unclosed/unresolved…）；
 * - 写：POST api.php?m=bug&f=create（product/title 必填，severity 1-4，pri 1-4）；
 * - 解决：POST api.php?m=bug&f=resolve（resolution bydesign/duplicate/external/fixed/notrepro/postponed/willnotfix）。
 * 写接口部分版本返回 form 页面而非 JSON：适配器兼容 JSON 与「跳转标志」两种成功形态。
 */
import { createHash } from 'node:crypto';
import { getSecretBox } from '../../../lib/secretBox.js';

export interface ZentaoConnection {
  id: number;
  project_id: number;
  base_url: string;
  api_code: string;
  api_key_encrypted: string;
  product_id: number;
  enabled: number;
  last_synced_at: string | null;
  last_sync_status: string;
  last_error: string | null;
}

/** 禅道解决方案 → 本项目 resolution_type（迁移 086 既有映射口径一致）。 */
const RESOLUTION_MAP: Record<string, string> = {
  fixed: 'fixed',
  bydesign: 'as_designed',
  external: 'external_cause',
  notrepro: 'cannot_reproduce',
  postponed: 'postponed',
  willnotfix: 'wont_fix',
  duplicate: 'duplicate',
};
/** 本项目 resolution_type → 禅道 resolution。 */
const RESOLUTION_REVERSE: Record<string, string> = Object.fromEntries(Object.entries(RESOLUTION_MAP).map(([zt, ours]) => [ours, zt]));
/** 禅道 severity 1-4 → 本项目 critical/high/medium/low。 */
const SEVERITY_MAP: Record<string, string> = { '1': 'critical', '2': 'high', '3': 'medium', '4': 'low' };
const SEVERITY_REVERSE: Record<string, string> = { critical: '1', high: '2', medium: '3', low: '4' };
/** 禅道 pri 1-4 → 本项目 P0-P3。 */
const PRIORITY_MAP: Record<string, string> = { '1': 'P0', '2': 'P1', '3': 'P2', '4': 'P3' };
const PRIORITY_REVERSE: Record<string, string> = { P0: '1', P1: '2', P2: '3', P3: '4' };
/** 禅道 status → 本项目状态（closed/active 双向；active 统一落 in_progress 由人工确认）。 */
const STATUS_MAP: Record<string, string> = { closed: 'closed', active: 'in_progress' };

interface ZentaoBug {
  id: number | string;
  title: string;
  severity?: string | number;
  pri?: string | number;
  status?: string;
  steps?: string;
  openedBy?: string;
  openedDate?: string;
  assignedTo?: string;
  resolution?: string;
  lastEditedDate?: string;
}

/** 单次请求（GET 或表单 POST），超时 15s；错误带状态码与响应片段，敏感信息不落日志。 */
async function zentaoRequest(connection: ZentaoConnection, path: string, init?: { method?: string; body?: URLSearchParams }): Promise<Record<string, unknown>> {
  const box = getSecretBox();
  const apiKey = box.decrypt(connection.api_key_encrypted);
  const time = Math.floor(Date.now() / 1000).toString();
  const token = createHash('md5').update(`${connection.api_code}${apiKey}${time}`).digest('hex');
  const url = `${connection.base_url.replace(/\/+$/, '')}${path}${path.includes('?') ? '&' : '?'}zentaosid=&code=${encodeURIComponent(connection.api_code)}&time=${time}&token=${token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      method: init?.method || 'GET',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: init?.body?.toString(),
      signal: controller.signal,
    });
    const text = await response.text();
    // 错误消息只含状态码与长度，不携带响应体片段（内网响应内容不回显到前端）
    if (!response.ok) throw new Error(`禅道接口 HTTP ${response.status}（响应 ${text.length} 字节）`);
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      // 写操作部分版本返回 HTML 表单页：按禅道惯例以无 error 提示视为提交成功（表单回显页面）
      if (init?.method === 'POST' && !/error|错误/i.test(text.slice(0, 2000))) return { ok: true, html: true };
      throw new Error(`禅道接口响应不是 JSON（HTTP ${response.status}，${text.length} 字节），请核对接口版本`);
    }
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('禅道接口请求超时（15s）');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** 拉取产品下 Bug 列表（增量：lastEditedDate 晚于上次同步；全量：browseType=all）。 */
export async function fetchZentaoBugs(connection: ZentaoConnection, options: { full?: boolean; since?: string | null } = {}): Promise<ZentaoBug[]> {
  const browseType = options.full ? 'all' : 'unclosed';
  const data = await zentaoRequest(connection, `/api.php?m=bug&f=browse&productID=${connection.product_id}&browseType=${browseType}&t=json`);
  const result = (data.data && typeof data.data === 'string' ? JSON.parse(String(data.data)) : data) as { bugs?: ZentaoBug[] | Record<string, ZentaoBug> };
  const bugs = Array.isArray(result.bugs) ? result.bugs : Object.values(result.bugs || {});
  const since = options.since;
  return since ? bugs.filter((bug) => String(bug.lastEditedDate || bug.openedDate || '') > since) : bugs;
}

/** 在禅道创建 Bug（本缺陷外发）。返回禅道 Bug ID（部分版本成功页无 ID，返回 null 由调用方留空）。 */
export async function pushZentaoBug(connection: ZentaoConnection, defect: { title: string; description: string; severity: string; priority: string; steps?: string[] }): Promise<number | null> {
  const body = new URLSearchParams({
    product: String(connection.product_id),
    title: defect.title.slice(0, 200),
    severity: SEVERITY_REVERSE[defect.severity] || '3',
    pri: PRIORITY_REVERSE[defect.priority] || '3',
    steps: defect.description.slice(0, 6000),
    type: 'others',
  });
  const data = await zentaoRequest(connection, '/api.php?m=bug&f=create&t=json', { method: 'POST', body });
  if (data.id != null) return Number(data.id);
  if (data.ok) return null;
  // 禅道校验失败返回 { error: { title: [...] } } 或 { result: 'fail', message: {...} }
  const message = (data as { error?: Record<string, unknown>; message?: unknown }).error || data.message;
  if (message) throw new Error(`禅道创建失败：${JSON.stringify(message).slice(0, 200)}`);
  return null;
}

/** 在禅道解决 Bug（状态外发：resolved → 禅道 resolve）。 */
export async function pushZentaoResolve(connection: ZentaoConnection, bugId: number, resolutionType: string, note: string): Promise<void> {
  const body = new URLSearchParams({
    resolution: RESOLUTION_REVERSE[resolutionType] || 'fixed',
    comment: note.slice(0, 2000),
    resolvedDate: new Date().toISOString().slice(0, 10),
  });
  await zentaoRequest(connection, `/api.php?m=bug&f=resolve&bugID=${bugId}&t=json`, { method: 'POST', body });
}

/** 禅道 Bug → 本项目缺陷字段投影（双向同步共用）。 */
export function mapZentaoBug(bug: ZentaoBug): {
  external_no: string; title: string; severity: string; priority: string; status: string; resolution_type: string | null; description: string;
} {
  return {
    external_no: `ZENTAO-${bug.id}`,
    title: String(bug.title || '').slice(0, 500),
    severity: SEVERITY_MAP[String(bug.severity ?? '3')] || 'medium',
    priority: PRIORITY_MAP[String(bug.pri ?? '3')] || 'P2',
    status: STATUS_MAP[String(bug.status || 'active')] || 'in_progress',
    resolution_type: bug.resolution ? (RESOLUTION_MAP[String(bug.resolution)] || null) : null,
    description: String(bug.steps || ''),
  };
}

/** 连接测试：拉产品下全部 Bug 验证 code/key/product 三件套配置正确（只读，不改动禅道数据）。 */
export async function testZentaoConnection(connection: ZentaoConnection): Promise<{ ok: boolean; message: string }> {
  try {
    const bugs = await fetchZentaoBugs(connection, { full: true });
    return { ok: true, message: `连接成功，产品下共 ${bugs.length} 条 Bug 可见` };
  } catch (error: unknown) {
    return { ok: false, message: error instanceof Error ? error.message : '连接失败' };
  }
}

// 映射表仅测试断言消费（RESOLUTION_MAP 完整性校验），运行时消费在 mapZentaoBug/pushZentaoResolve 内部
export { RESOLUTION_MAP };