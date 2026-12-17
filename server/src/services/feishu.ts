/** 飞书机器人管理应用服务：配置、会话绑定、测试发送/模拟与消息查询；SQL 在 repositories/feishu.ts。 */
import { ApiError } from '../errors.js';
import { DEFAULT_FEISHU_CONFIG, getFeishuConfig, saveFeishuConfig } from '../feishu/config.js';
import { feishuBotRunning, getFeishuBot, restartFeishuBot } from '../feishu/bot.js';
import { feishuOutboxStats } from '../feishu/dispatch.js';
import { readPage, readPageSize } from '../http/pagination.js';
import * as feishu from '../repositories/feishu.js';

const MAX_TEXT_LEN = 2000;
const MAX_ID_LEN = 128;

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function asFlag(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === '1') return true;
  if (value === false || value === 0 || value === '0') return false;
  return undefined;
}

function apiError(status: number, code: string, message?: string): never {
  throw new ApiError(status, message || code, { error: code, ...(message ? { message } : {}) });
}

function requireBot() {
  const bot = getFeishuBot();
  if (!bot || !feishuBotRunning()) {
    apiError(503, 'bot_offline', '飞书长连接未建立（检查凭据与总开关）');
  }
  return bot;
}

export async function getConfigView(): Promise<Record<string, unknown>> {
  const { app_secret, ...rest } = getFeishuConfig();
  const bot = getFeishuBot();
  return {
    ...rest,
    app_secret_configured: Boolean(app_secret),
    running: feishuBotRunning(),
    bot_open_id: bot?.openId || '',
    outbox: await feishuOutboxStats(),
    defaults: DEFAULT_FEISHU_CONFIG,
  };
}

export function saveConfig(body: Record<string, unknown>): { ok: true; enabled: boolean; running: boolean } {
  const patch: Record<string, unknown> = {};
  const flag = (key: string, value: unknown) => {
    const parsed = asFlag(value);
    if (parsed !== undefined) patch[key] = parsed;
  };
  flag('enabled', body.enabled);
  flag('at_only', body.at_only);
  flag('qa_enabled', body.qa_enabled);
  flag('qa_bound_only', body.qa_bound_only);
  flag('write_enabled', body.write_enabled);
  const str = (key: string, value: unknown, max: number) => {
    if (value !== undefined) patch[key] = text(value, max);
  };
  str('app_id', body.app_id, 64);
  if (typeof body.app_secret === 'string' && body.app_secret.trim()) patch.app_secret = body.app_secret.trim().slice(0, 128);
  str('site_url', body.site_url, 300);
  if (body.domain === 'feishu' || body.domain === 'lark') patch.domain = body.domain;
  if (body.rate_per_minute !== undefined) patch.rate_per_minute = Number(body.rate_per_minute);
  if (Array.isArray(body.admin_open_ids)) patch.admin_open_ids = body.admin_open_ids;
  const cfg = saveFeishuConfig(patch);
  void restartFeishuBot();
  return { ok: true, enabled: cfg.enabled, running: feishuBotRunning() };
}

export async function listChats(): Promise<{ items: unknown[] }> {
  const bot = requireBot();
  try {
    return { items: await bot.transport.listChats() };
  } catch (error) {
    apiError(502, 'feishu_api_error', error instanceof Error ? error.message : '获取群列表失败');
  }
}

export async function listBindings(): Promise<{ items: feishu.FeishuBindingRow[] }> {
  return { items: await feishu.listBindings() };
}

export async function createBinding(body: Record<string, unknown>): Promise<{ ok: true; id: number; scope: string; projects: number[] }> {
  const chatId = text(body.chat_id, MAX_ID_LEN);
  const chatName = text(body.chat_name, 128);
  const chatType = body.chat_type === 'private' ? 'private' : 'group';
  if (!chatId) apiError(400, 'invalid_payload', '缺少会话 ID');

  const rawIds = Array.isArray(body.project_ids)
    ? body.project_ids.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0)
    : Number(body.project_id) > 0 ? [Number(body.project_id)] : [];
  const wantsAll = body.scope === 'all' || !rawIds.length || rawIds.includes(0);
  const scope = wantsAll ? 'all' : rawIds.length > 1 ? 'multi' : 'project';
  const uniqueIds = [...new Set(wantsAll ? [] : rawIds)];
  if (scope !== 'all') {
    const found = await feishu.findProjectsByIds(uniqueIds);
    if (found.length !== uniqueIds.length) apiError(404, 'project_not_found');
  }
  await feishu.upsertBinding({
    scope,
    projectId: scope === 'all' ? null : uniqueIds[0] ?? null,
    chatType,
    chatId,
    chatName,
  });
  const row = await feishu.findBindingIdByChatId(chatId);
  if (!row) throw new Error('飞书绑定写入后读取失败');
  if (scope === 'multi') {
    for (const projectId of uniqueIds) await feishu.insertBindingProject(row.id, projectId);
  }
  return { ok: true, id: row.id, scope, projects: uniqueIds };
}

export async function updateBinding(id: number, body: Record<string, unknown>): Promise<{ ok: true }> {
  const current = await feishu.findBindingById(id);
  if (!current) apiError(404, 'not_found');
  const enabledFlag = asFlag(body.enabled);
  const qaFlag = asFlag(body.ai_qa_enabled);
  const enabled = enabledFlag === undefined ? current.enabled : enabledFlag ? 1 : 0;
  const qaEnabled = qaFlag === undefined ? current.ai_qa_enabled : qaFlag ? 1 : 0;
  const reopened = enabled === 1 && current.enabled === 0 ? 1 : 0;
  await feishu.updateBinding(id, enabled, qaEnabled, reopened);
  return { ok: true };
}

export async function deleteBinding(id: number): Promise<{ ok: true }> {
  const changes = await feishu.deleteBinding(id);
  if (!changes) apiError(404, 'not_found');
  return { ok: true };
}

export async function testSend(body: Record<string, unknown>): Promise<{ ok: true }> {
  const chatId = text(body.chat_id, MAX_ID_LEN);
  const content = text(body.content, MAX_TEXT_LEN) || '测试管理系统的飞书机器人连通性测试。';
  const bot = requireBot();
  const result = await bot.transport.sendText(chatId, content);
  if (!result.ok) apiError(502, 'send_failed', result.error);
  return { ok: true };
}

export async function simulate(body: Record<string, unknown>): Promise<unknown> {
  const chatId = text(body.chat_id, MAX_ID_LEN);
  if (!chatId) apiError(400, 'invalid_payload');
  const bot = requireBot();
  return bot.processIncoming({
    message_id: '',
    chat_id: chatId,
    chat_type: body.chat_type === 'p2p' ? 'p2p' : 'group',
    chat_name: text(body.chat_name, 128),
    sender_open_id: text(body.sender_open_id, 64) || 'simulate',
    sender_name: text(body.sender_name, 64) || '模拟提问',
    text: text(body.content, MAX_TEXT_LEN),
    mentioned: body.is_at !== false,
  }, { dryRun: true });
}

export async function listMessages(query: Record<string, unknown>): Promise<{ items: unknown[]; total: number; page: number; page_size: number }> {
  const page = readPage(query.page as string | undefined);
  const pageSize = readPageSize(query.page_size as string | undefined, { fallback: 30, max: 100 });
  const chatId = text(query.chat_id, MAX_ID_LEN);
  return {
    items: await feishu.listMessages(chatId, pageSize, (page - 1) * pageSize),
    total: await feishu.countMessages(chatId),
    page,
    page_size: pageSize,
  };
}
