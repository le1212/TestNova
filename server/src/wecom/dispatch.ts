import {
  countWecomOutboxByStatus,
  insertPendingWecomOutbox,
  listPendingWecomOutbox,
  markWecomOutboxFailed,
  markWecomOutboxSent,
  pruneWecomEvents,
  type WecomOutboxRow,
} from '../repositories/wecom.js';
import { findSettingValue } from '../modules/settings/index.js';
import { applyNotificationTemplate } from '../modules/notifications/public.js';

/**
 * 出站派发器：站内通知 → 企业微信群机器人（webhook，send-only）。
 *
 * 数据流与飞书通道镜像：notifications 的 INSERT 触发器写 wecom_events（120 秒窗口去重），
 * 派发器按启用机器人把事件惰性物化为 wecom_outbox 投递行，逐行 POST webhook 并记录重试。
 * 群机器人接口约束：markdown 消息 ≤4096 字节，单机器人 20 条/分钟（SEND_INTERVAL_MS 节流留余量）。
 */
const TICK_INTERVAL_MS = 15_000;
const MATERIALIZE_BATCH = 200;
const MATERIALIZE_ROUNDS = 10;
const SEND_BATCH = 15;
const SEND_INTERVAL_MS = 3200;
const MAX_ATTEMPTS = 6;
const MAX_MESSAGE_LEN = 1800;
const RETENTION_DAYS = 30;
const PRUNE_INTERVAL_MS = 3_600_000;
const WEBHOOK_PREFIX = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=';

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
let lastPruneAt = 0;

function localStamp(date: Date): string {
  return date.toLocaleString('sv-SE').replace('T', ' ');
}

function backoffSeconds(attempts: number): number {
  return Math.min(30 * 2 ** attempts, 1800);
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** 深链：仅缺陷与用例有稳定详情页；企业微信 markdown 用 [文本](链接) 语法。 */
function deepLink(event: { defect_id: number | null; case_id: number | null }, siteUrl: string): string | null {
  if (!siteUrl) return null;
  if (event.defect_id) return `${siteUrl}/defects/${event.defect_id}`;
  if (event.case_id) return `${siteUrl}/cases/${event.case_id}`;
  return null;
}

function renderMessage(row: WecomOutboxRow, siteUrl: string): string {
  const link = deepLink(row, siteUrl);
  // 外发模板层（三期）：命中启用模板则占位符替换，未命中走默认拼接；任何异常回落默认
  const templated = applyNotificationTemplate(row.type, {
    project: row.project_name || '',
    type: row.type,
    title: row.title,
    content: row.content,
    link: link || '',
  });
  const title = templated?.title ?? row.title;
  const content = templated?.content ?? row.content;
  const head = row.project_name ? `**【${row.project_name}】${title}**` : `**${title}**`;
  const parts = [head];
  if (content) parts.push(content);
  if (link) parts.push(`[查看详情](${link})`);
  return truncate(parts.join('\n'), MAX_MESSAGE_LEN);
}

async function postWebhook(webhookUrl: string, markdown: string): Promise<{ ok: boolean; error: string }> {
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { content: markdown } }),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json().catch(() => null)) as { errcode?: number; errmsg?: string } | null;
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
    if (payload?.errcode !== 0) return { ok: false, error: `errcode ${payload?.errcode}: ${payload?.errmsg || '未知错误'}` };
    return { ok: true, error: '' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function sendWecomMarkdown(webhookUrl: string, markdown: string): Promise<{ ok: boolean; error: string }> {
  if (!webhookUrl.startsWith(WEBHOOK_PREFIX)) return { ok: false, error: 'webhook 地址不合法（应为 qyapi.weixin.qq.com 群机器人地址）' };
  return await postWebhook(webhookUrl, markdown);
}

/** 把各机器人水位之后的事件物化为投递行（分批多轮，避免单次锁库过久）。 */
async function materializeOutbox(): Promise<number> {
  let inserted = 0;
  for (let round = 0; round < MATERIALIZE_ROUNDS; round += 1) {
    const changes = await insertPendingWecomOutbox(MATERIALIZE_BATCH);
    inserted += changes;
    if (changes < MATERIALIZE_BATCH) break;
  }
  return inserted;
}

/** 清理保留期外、且没有待投递行的事件。每小时最多执行一次。 */
async function pruneHistory(): Promise<void> {
  if (Date.now() - lastPruneAt < PRUNE_INTERVAL_MS) return;
  lastPruneAt = Date.now();
  const changes = await pruneWecomEvents(RETENTION_DAYS);
  if (changes) console.log(`[wecom] 清理 ${changes} 条历史通知事件（保留 ${RETENTION_DAYS} 天）`);
}

/** 站内地址前缀与飞书通道共用同一份配置来源，避免两个面板各填一遍。 */
async function sharedSiteUrl(): Promise<string> {
  const raw = await findSettingValue('feishu.bot');
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as { site_url?: string };
    return String(parsed.site_url || '').replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export async function runWecomDispatchOnce(): Promise<{ sent: number; failed: number }> {
  await materializeOutbox();
  await pruneHistory();
  const siteUrl = await sharedSiteUrl();
  const rows = await listPendingWecomOutbox(SEND_BATCH);
  let sent = 0;
  let failed = 0;
  for (const [index, row] of rows.entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, SEND_INTERVAL_MS));
    const result = await postWebhook(row.webhook_url, renderMessage(row, siteUrl));
    if (result.ok) {
      await markWecomOutboxSent(row.id);
      sent += 1;
      continue;
    }
    const attempts = row.attempts + 1;
    const dead = attempts >= MAX_ATTEMPTS;
    await markWecomOutboxFailed({
      id: row.id,
      attempts,
      status: dead ? 'failed' : 'pending',
      lastError: truncate(result.error, 300),
      nextRetryAt: dead ? null : localStamp(new Date(Date.now() + backoffSeconds(attempts) * 1000)),
    });
    failed += 1;
    console.warn(`[wecom] 通知投递失败（第 ${attempts}/${MAX_ATTEMPTS} 次）：${result.error}`);
  }
  return { sent, failed };
}

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const result = await runWecomDispatchOnce();
    if (result.sent || result.failed) {
      console.log(`[wecom] 通知派发：成功 ${result.sent} 条，失败 ${result.failed} 条`);
    }
  } catch (error) {
    console.warn('[wecom] 派发循环异常：', error instanceof Error ? error.message : error);
  } finally {
    running = false;
  }
}

export function startWecomDispatcher(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), TICK_INTERVAL_MS);
  timer.unref?.();
  console.log('[wecom] 通知派发器已启动');
}

export async function wecomOutboxStats(): Promise<{ pending: number; failed: number; sent: number }> {
  const rows = await countWecomOutboxByStatus();
  const pick = (status: string) => rows.find((row) => row.status === status)?.count ?? 0;
  return { pending: pick('pending'), failed: pick('failed'), sent: pick('sent') };
}
