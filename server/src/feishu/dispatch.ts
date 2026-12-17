import {
  countFeishuOutboxByStatus,
  insertPendingFeishuOutbox,
  listPendingFeishuOutbox,
  markFeishuOutboxFailed,
  markFeishuOutboxSent,
  pruneFeishuEvents,
  type FeishuOutboxRow,
} from '../repositories/feishu.js';
import { applyNotificationTemplate } from '../modules/notifications/public.js';
import { getFeishuConfig, isFeishuReady } from './config.js';
import { feishuBotRunning, getFeishuBot } from './bot.js';

/**
 * 出站派发器：站内通知 → 飞书群/私聊。
 *
 * 数据流与微信通道镜像：notifications 的 INSERT 触发器写 feishu_events（120 秒窗口去重），
 * 派发器按当前启用绑定把事件惰性物化为 feishu_outbox 投递行（事件 × 会话），逐行投递并记录重试。
 * 水位为绑定粒度（from_event_id）：新绑定的会话不被历史通知刷屏，停机期间积累的事件恢复后补投。
 */
const TICK_INTERVAL_MS = 15_000;
const MATERIALIZE_BATCH = 200;
const MATERIALIZE_ROUNDS = 10;
const SEND_BATCH = 20;
const SEND_INTERVAL_MS = 800;
const MAX_ATTEMPTS = 6;
const MAX_MESSAGE_LEN = 800;
const RETENTION_DAYS = 30;
const PRUNE_INTERVAL_MS = 3_600_000;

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

/** 深链：仅缺陷与用例有稳定详情页。飞书会把裸 URL 渲染为可点击链接，无需「复制到浏览器」提示。 */
function deepLink(event: { defect_id: number | null; case_id: number | null }, siteUrl: string): string {
  if (!siteUrl) return '';
  if (event.defect_id) return `${siteUrl}/defects/${event.defect_id}`;
  if (event.case_id) return `${siteUrl}/cases/${event.case_id}`;
  return '';
}

function renderMessage(row: FeishuOutboxRow, siteUrl: string): string {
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
  const head = row.project_name ? `【${row.project_name}】${title}` : title;
  const parts = [head];
  if (content) parts.push(content);
  if (link) parts.push(link);
  return truncate(parts.join('\n'), MAX_MESSAGE_LEN);
}

/** 把各绑定水位之后的事件物化为投递行（分批多轮，避免单次锁库过久）。 */
async function materializeOutbox(): Promise<number> {
  let inserted = 0;
  for (let round = 0; round < MATERIALIZE_ROUNDS; round += 1) {
    const changes = await insertPendingFeishuOutbox(MATERIALIZE_BATCH);
    inserted += changes;
    if (changes < MATERIALIZE_BATCH) break;
  }
  return inserted;
}

/** 清理保留期外、且没有待投递行的事件。每小时最多执行一次。 */
async function pruneHistory(): Promise<void> {
  if (Date.now() - lastPruneAt < PRUNE_INTERVAL_MS) return;
  lastPruneAt = Date.now();
  const changes = await pruneFeishuEvents(RETENTION_DAYS);
  if (changes) console.log(`[feishu] 清理 ${changes} 条历史通知事件（保留 ${RETENTION_DAYS} 天）`);
}

async function sendText(chatId: string, text: string): Promise<{ ok: boolean; error: string }> {
  const bot = getFeishuBot();
  if (!bot || !feishuBotRunning()) return { ok: false, error: '飞书长连接未建立（检查凭据与总开关）' };
  return bot.transport.sendText(chatId, text);
}

export async function runFeishuDispatchOnce(): Promise<{ sent: number; failed: number; skipped: boolean }> {
  const cfg = getFeishuConfig();
  if (!isFeishuReady(cfg) || !feishuBotRunning()) return { sent: 0, failed: 0, skipped: true };
  await materializeOutbox();
  await pruneHistory();
  const rows = await listPendingFeishuOutbox(SEND_BATCH);
  let sent = 0;
  let failed = 0;
  for (const [index, row] of rows.entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, SEND_INTERVAL_MS));
    const result = await sendText(row.chat_id, renderMessage(row, cfg.site_url));
    if (result.ok) {
      await markFeishuOutboxSent(row.id);
      sent += 1;
      continue;
    }
    const attempts = row.attempts + 1;
    const dead = attempts >= MAX_ATTEMPTS;
    await markFeishuOutboxFailed({
      id: row.id,
      attempts,
      status: dead ? 'failed' : 'pending',
      lastError: truncate(result.error, 300),
      nextRetryAt: dead ? null : localStamp(new Date(Date.now() + backoffSeconds(attempts) * 1000)),
    });
    failed += 1;
    console.warn(`[feishu] 通知投递失败（第 ${attempts}/${MAX_ATTEMPTS} 次）：${result.error}`);
  }
  return { sent, failed, skipped: false };
}

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const result = await runFeishuDispatchOnce();
    if (result.sent || result.failed) {
      console.log(`[feishu] 通知派发：成功 ${result.sent} 条，失败 ${result.failed} 条`);
    }
  } catch (error) {
    console.warn('[feishu] 派发循环异常：', error instanceof Error ? error.message : error);
  } finally {
    running = false;
  }
}

export function startFeishuDispatcher(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), TICK_INTERVAL_MS);
  timer.unref?.();
  console.log('[feishu] 通知派发器已启动');
}

// 过渡：服务层配置视图消费本函数，已在同一批次切换为异步。
export async function feishuOutboxStats(): Promise<{ pending: number; failed: number; sent: number }> {
  const rows = await countFeishuOutboxByStatus();
  const pick = (status: string) => rows.find((row) => row.status === status)?.count ?? 0;
  return { pending: pick('pending'), failed: pick('failed'), sent: pick('sent') };
}
