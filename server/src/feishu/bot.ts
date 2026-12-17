/** 飞书机器人：官方 SDK 长连接收消息 + 入站策略（命令/问答/受控创建）+ 会话上下文。 */
import * as lark from '@larksuiteoapi/node-sdk';
import type { ChatMessage } from '../ai/types.js';
import { insertBotMessage } from '../repositories/bot.js';
import {
  deleteBindingByChatId,
  findEnabledBindingByChatId,
  upsertBindingFromChat,
} from '../repositories/feishu.js';
import { getFeishuConfig, isFeishuReady, type FeishuConfig } from './config.js';
import { matchInjection, pickQaProject, resolveBotWriteScope, runBotAgent, REFUSAL_TEXT, type BotWriteScope } from '../bot/agent_runner.js';
import { resolveProjectArg } from '../bot/projects.js';

/**
 * 入站策略与微信通道镜像（同一套语义，同一套防破甲边界）：
 *  - 群里所有文本消息进「群上下文」供问答理解背景；at_only 开启时非 @ 消息不回复；
 *  - qa_bound_only 开启时仅已绑定会话应答；绑定命令仅 admin_open_ids 可用；
 *  - 受控创建走 resolveBotWriteScope 的结构门禁（绑定单一项目 + write_enabled）；
 *  - dryRun 供设置页「模拟提问」：完整链路但不真正发送、不落库创建。
 */
export interface FeishuIncoming {
  message_id: string;
  chat_id: string;
  chat_type: 'group' | 'p2p';
  chat_name: string;
  sender_open_id: string;
  sender_name: string;
  /** 可读文本：@ 占位已替换为成员名，机器人自身的 @ 占位已移除。 */
  text: string;
  /** 群消息里是否 @ 了机器人（私聊恒为 true）。 */
  mentioned: boolean;
}

export interface FeishuOutcome {
  status: 'ok' | 'no_hit' | 'ignored' | 'rejected' | 'rate_limited' | 'error' | 'command';
  kind: string;
  reply: string;
  detail: string;
  projectId: number | null;
  projectName: string;
}

export interface FeishuTransport {
  sendText(chatId: string, text: string): Promise<{ ok: boolean; error: string }>;
  botOpenId(): Promise<string>;
  listChats(): Promise<{ chat_id: string; name: string }[]>;
  /** 发送者姓名解析（带缓存），用于审计与回复可读性；实现可选。 */
  userName?(openId: string): Promise<string>;
}

const DEDUP_TTL_MS = 10 * 60_000;
const CONTEXT_TTL_MS = 30 * 60_000;
const CONTEXT_LIMIT = 12;
const SESSION_TTL_MS = 60 * 60_000;
const RATE_WINDOW_MS = 60_000;
const MAX_SESSIONS = 500;
const MAX_CONCURRENT_QA = 2;
const HISTORY_LIMIT = 12;
const MAX_REPLY_LEN = 2200;

export class FeishuBot {
  readonly transport: FeishuTransport;
  private readonly cfg: FeishuConfig;
  private botOpenId = '';
  private readonly seenMessages = new Map<string, number>();
  private readonly groupContexts = new Map<string, { sender: string; content: string; ts: number }[]>();
  private readonly sessions = new Map<string, { messages: ChatMessage[]; expiresAt: number }>();
  private readonly rateBuckets = new Map<string, number[]>();
  private readonly chatQueues = new Map<string, Promise<unknown>>();
  private activeQa = 0;
  private readonly qaWaiters: (() => void)[] = [];

  constructor(cfg: FeishuConfig, transport: FeishuTransport, botOpenId: string) {
    this.cfg = cfg;
    this.transport = transport;
    this.botOpenId = botOpenId;
  }

  get openId(): string {
    return this.botOpenId;
  }

  private isDuplicate(messageId: string): boolean {
    const now = Date.now();
    for (const [key, expiresAt] of this.seenMessages) {
      if (expiresAt <= now) this.seenMessages.delete(key);
    }
    if (messageId && this.seenMessages.has(messageId)) return true;
    if (messageId) this.seenMessages.set(messageId, now + DEDUP_TTL_MS);
    return false;
  }

  private takeRateToken(openId: string): boolean {
    const now = Date.now();
    const stamps = (this.rateBuckets.get(openId) || []).filter((stamp) => now - stamp < RATE_WINDOW_MS);
    if (stamps.length >= this.cfg.rate_per_minute) {
      this.rateBuckets.set(openId, stamps);
      return false;
    }
    stamps.push(now);
    this.rateBuckets.set(openId, stamps);
    return true;
  }

  private sessionKey(chatId: string, openId: string): string {
    return `${chatId}|${openId}`;
  }

  private readSession(key: string): ChatMessage[] {
    const session = this.sessions.get(key);
    if (!session || session.expiresAt <= Date.now()) {
      this.sessions.delete(key);
      return [];
    }
    return session.messages;
  }

  private pushSession(key: string, question: string, answer: string): void {
    if (this.sessions.size > MAX_SESSIONS) {
      for (const [k, value] of this.sessions) {
        if (value.expiresAt <= Date.now()) this.sessions.delete(k);
      }
      if (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value as string);
    }
    const messages = this.readSession(key);
    messages.push({ role: 'user', content: question }, { role: 'assistant', content: answer });
    this.sessions.set(key, { messages: messages.slice(-HISTORY_LIMIT), expiresAt: Date.now() + SESSION_TTL_MS });
  }

  private pushGroupContext(chatId: string, sender: string, content: string): void {
    if (this.groupContexts.size > MAX_SESSIONS) {
      for (const [k, items] of this.groupContexts) {
        if (!items.length || items[items.length - 1].ts <= Date.now() - CONTEXT_TTL_MS) this.groupContexts.delete(k);
      }
    }
    const items = this.groupContexts.get(chatId) || [];
    items.push({ sender, content: content.slice(0, 500), ts: Date.now() });
    this.groupContexts.set(chatId, items.slice(-CONTEXT_LIMIT));
  }

  private readGroupContext(chatId: string): { sender: string; content: string }[] {
    const items = (this.groupContexts.get(chatId) || []).filter((item) => item.ts > Date.now() - CONTEXT_TTL_MS);
    if (!items.length) this.groupContexts.delete(chatId);
    return items.map((item) => ({ sender: item.sender, content: item.content }));
  }

  private runInChatQueue<T>(chatId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chatQueues.get(chatId) || Promise.resolve();
    const next = previous.then(task, task);
    this.chatQueues.set(chatId, next.catch(() => undefined));
    void next.finally(() => {
      if (this.chatQueues.get(chatId) === next) this.chatQueues.delete(chatId);
    });
    return next;
  }

  private async acquireQaSlot(): Promise<void> {
    if (this.activeQa < MAX_CONCURRENT_QA) {
      this.activeQa += 1;
      return;
    }
    await new Promise<void>((resolve) => this.qaWaiters.push(resolve));
    this.activeQa += 1;
  }

  private releaseQaSlot(): void {
    this.activeQa -= 1;
    const next = this.qaWaiters.shift();
    if (next) next();
  }

  private async findBinding(chatId: string): Promise<{
    id: number; scope: string; project_id: number | null; ai_qa_enabled: number; project_name: string | null;
  } | undefined> {
    return await findEnabledBindingByChatId(chatId);
  }

  private isAdmin(openId: string): boolean {
    return Boolean(openId) && this.cfg.admin_open_ids.includes(openId);
  }

  private helpText(bound: { scope: string; project_id: number | null; project_name: string | null } | undefined): string {
    const lines = [
      '我是测试管理系统的智能助手：直接 @ 我（或私聊）说话就行——打招呼、追问、查资料都可以。',
      this.cfg.qa_bound_only
        ? '机器人只在已绑定的会话中应答；通知推送按本会话的绑定关系发送。'
        : '问答默认覆盖全部项目；通知推送按本会话的绑定关系发送。',
    ];
    if (this.cfg.write_enabled) {
      lines.push('绑定单一项目后，你也可以直接描述缺陷或用例，我会帮你创建。');
    }
    lines.push(
      '',
      '可用指令（管理员）：',
      '· 绑定 <项目ID 或 项目名>：把当前会话的通知绑定到该项目',
      '· 绑定 所有项目：接收全部项目的通知',
      '· 解绑：解除当前会话的通知绑定',
      '',
      '· 状态：查看绑定情况',
    );
    if (bound) {
      const scope = bound.scope === 'all' ? '全部项目' : bound.project_name || '';
      lines.unshift(`当前会话通知范围：${scope}（ID ${bound.project_id ?? '—'}）`, '');
    }
    return lines.join('\n');
  }

  private async audit(params: { msg: FeishuIncoming; projectId: number | null; kind: string; content: string; status: string; detail: string; latencyMs: number }): Promise<void> {
    await insertBotMessage({
      channel: 'feishu',
      direction: 'inbound',
      chatType: params.msg.chat_type,
      chatId: params.msg.chat_id,
      senderWxid: params.msg.sender_open_id,
      senderName: params.msg.sender_name,
      projectId: params.projectId,
      kind: params.kind,
      content: params.content.slice(0, 2000),
      status: params.status,
      detail: params.detail.slice(0, 300),
      latencyMs: params.latencyMs,
    });
  }

  private async auditReply(msg: FeishuIncoming, projectId: number | null, content: string, status: string): Promise<void> {
    await insertBotMessage({
      channel: 'feishu',
      direction: 'outbound',
      chatType: msg.chat_type,
      chatId: msg.chat_id,
      senderWxid: '',
      senderName: '',
      projectId,
      kind: 'reply',
      content: content.slice(0, 2000),
      status,
      detail: '',
      latencyMs: null,
    });
  }

  private fail(status: FeishuOutcome['status'], kind: string, reply: string, detail: string, binding?: { project_id: number | null; project_name: string | null }): FeishuOutcome {
    return { status, kind, reply, detail, projectId: binding?.project_id ?? null, projectName: binding?.project_name ?? '' };
  }

  async processIncoming(msg: FeishuIncoming, options: { dryRun?: boolean } = {}): Promise<FeishuOutcome> {
    const started = Date.now();
    const dryRun = options.dryRun === true;
    if (msg.sender_open_id && msg.sender_open_id === this.botOpenId) return this.fail('ignored', 'self', '', 'self_message');
    if (!msg.chat_id || !msg.sender_open_id) return this.fail('ignored', 'malformed', '', 'missing_ids');
    if (!msg.message_id) msg.message_id = `gen-${msg.chat_id}-${Date.now()}-${msg.text.length}`;
    if (this.isDuplicate(msg.message_id)) return this.fail('ignored', 'duplicate', '', 'duplicate_message');

    const binding = await this.findBinding(msg.chat_id);
    const content = msg.text.trim();
    const isGroup = msg.chat_type === 'group';

    if (content) this.pushGroupContext(msg.chat_id, msg.sender_name || msg.sender_open_id, content);

    if (isGroup && this.cfg.at_only && !msg.mentioned) return this.fail('ignored', 'not_mentioned', '', 'at_only');

    return this.runInChatQueue(msg.chat_id, async () => {
      const reply = async (outcome: FeishuOutcome): Promise<FeishuOutcome> => {
        if (!dryRun && outcome.reply) {
          const result = await this.transport.sendText(msg.chat_id, outcome.reply);
          if (!result.ok) console.warn(`[feishu] 回复发送失败：${result.error}`);
        }
        this.audit({ msg, projectId: outcome.projectId, kind: outcome.kind, content: msg.text, status: outcome.status, detail: outcome.detail, latencyMs: Date.now() - started });
        if (outcome.status !== 'ignored') this.auditReply(msg, outcome.projectId, outcome.reply, outcome.status);
        return outcome;
      };

      if (!content) {
        return await reply(this.fail('command', 'help', this.helpText(binding), 'help_empty', binding));
      }
      if (/^(帮助|help|\/help|\?|？)$/i.test(content)) {
        return await reply(this.fail('command', 'help', this.helpText(binding), 'help', binding));
      }
      if (/^(ping|在吗)$/i.test(content)) {
        return await reply(this.fail('command', 'ping', 'pong，我在。直接说话就行——打招呼、追问、查资料都可以。', 'ping', binding));
      }
      if (/^(状态|status)$/i.test(content)) {
        let text: string;
        if (binding) {
          const scope = binding.scope === 'all' ? '全部项目' : binding.project_name || '';
          text = `当前会话通知范围：${scope}（ID ${binding.project_id ?? '—'}），知识库问答${binding.ai_qa_enabled ? '已开启' : '已关闭'}。`;
        } else if (this.cfg.qa_bound_only) {
          text = '当前会话还没有绑定：不会收到通知推送，@ 我也不会应答。管理员可发「绑定 <项目ID 或 项目名>」把本会话接入。';
        } else {
          text = '当前会话还没有通知绑定（不会收到推送）；问答不受影响，默认覆盖全部项目。管理员可发「绑定 <项目ID 或 项目名>」或「绑定 所有项目」。';
        }
        return await reply(this.fail('command', 'status', text, 'status', binding));
      }
      if (/^(绑定|bind)(\s|：|:|$)/.test(content)) {
        if (!this.isAdmin(msg.sender_open_id)) {
          return await reply(this.fail('rejected', 'bind_denied', '只有管理员可以执行绑定操作。', 'not_admin', binding));
        }
        const resolved = await resolveProjectArg(content.replace(/^(绑定|bind)(\s|：|:)*/i, ''));
        if (!resolved.ok) return await reply(this.fail('command', 'bind_failed', resolved.message, 'bind_failed', binding));
        await upsertBindingFromChat({
          scope: resolved.scope,
          projectId: resolved.id,
          chatType: msg.chat_type,
          chatId: msg.chat_id,
          chatName: msg.chat_name || '',
        });
        const text = resolved.scope === 'all'
          ? '已绑定全部项目：本会话将接收所有项目的通知推送。'
          : `已绑定项目「${resolved.name}」，本会话将接收该项目的通知推送。`;
        return await reply({ status: 'command', kind: 'bind_ok', reply: text, detail: `bind:${resolved.scope}:${resolved.id ?? ''}`, projectId: resolved.id, projectName: resolved.name });
      }
      if (/^(解绑|unbind)(\s|：|:|$)/.test(content)) {
        if (!this.isAdmin(msg.sender_open_id)) {
          return await reply(this.fail('rejected', 'unbind_denied', '只有管理员可以执行解绑操作。', 'not_admin', binding));
        }
        const removed = await deleteBindingByChatId(msg.chat_id);
        const text = removed ? '已解除通知绑定，本会话不再收到推送（问答不受影响）。' : '当前会话本来就没有通知绑定。';
        return await reply(this.fail('command', 'unbind_ok', text, `unbind:${removed}`, binding));
      }

      if (!this.cfg.qa_enabled || (binding && !binding.ai_qa_enabled)) {
        return await reply(this.fail('rejected', 'qa_disabled', '本会话的知识库问答已关闭，请联系管理员开启。', 'qa_disabled', binding));
      }
      if (this.cfg.qa_bound_only && !binding) {
        return await reply(this.fail('rejected', 'qa_unbound', '机器人只在已绑定的会话中应答。管理员可发送「绑定 <项目ID 或 项目名>」把本会话接入。', 'qa_unbound', binding));
      }
      const injection = matchInjection(content);
      if (injection) {
        return await reply(this.fail('rejected', 'injection', REFUSAL_TEXT, `injection:${injection}`, binding));
      }
      if (!this.takeRateToken(msg.sender_open_id)) {
        return await reply(this.fail('rate_limited', 'rate_limited', '提问有点频繁，请等一分钟再问。', 'rate_limited', binding));
      }

      await this.acquireQaSlot();
      try {
        const project = await pickQaProject(binding, content);
        const writeScope = await this.resolveWrite(binding);
        if (!dryRun) {
          const ack = writeScope.allowed
            ? `收到，正在处理「${project.name}」的请求，请稍等…`
            : `收到，正在查询「${project.name}」的资料，请稍等…`;
          await this.transport.sendText(msg.chat_id, ack);
        }
        const history = isGroup ? [] : this.readSession(this.sessionKey(msg.chat_id, msg.sender_open_id));
        const groupContext = isGroup ? this.readGroupContext(msg.chat_id) : [];
        const result = await runBotAgent({
          projectId: project.id,
          projectName: project.name,
          siteUrl: this.cfg.site_url,
          channelLabel: '飞书',
          question: content,
          history,
          groupContext,
          write: { scope: writeScope, senderName: msg.sender_name, chatName: msg.chat_name || binding?.project_name || '' },
          timeoutMs: 150_000,
        });
        const key = this.sessionKey(msg.chat_id, msg.sender_open_id);
        if (result.answer) this.pushSession(key, content, result.answer);
        const quoted = content.length > 42 ? `${content.slice(0, 42)}…` : content;
        const body = result.answer || '暂时没有查到相关内容，请换个问法再试。';
        const answer = `关于「${quoted.replace(/\n+/g, ' ')}」：\n——————————\n${body}`;
        return await reply({
          status: result.answer ? 'ok' : 'error',
          kind: 'qa',
          reply: answer,
          detail: result.detail,
          projectId: project.id,
          projectName: project.name,
        });
      } finally {
        this.releaseQaSlot();
      }
    });
  }

  private writeScopeCache: { bindingId: number | null; scope: BotWriteScope } | null = null;

  private async resolveWrite(binding: { id: number; scope: string; project_id: number | null } | undefined): Promise<BotWriteScope> {
    // resolveBotWriteScope 会查询绑定子表；同一消息内结果恒定，缓存避免重复查询
    const key = binding?.id ?? null;
    if (!this.writeScopeCache || this.writeScopeCache.bindingId !== key) {
      this.writeScopeCache = { bindingId: key, scope: await resolveBotWriteScope(this.cfg, binding, false) };
    }
    return this.writeScopeCache.scope;
  }
}

/* ---------- 生产传输层与生命周期（官方 SDK 长连接） ---------- */

let current: FeishuBot | null = null;
let currentWs: lark.WSClient | null = null;
let starting: Promise<void> | null = null;

export function getFeishuBot(): FeishuBot | null {
  return current;
}

export function feishuBotRunning(): boolean {
  return current !== null && currentWs !== null;
}

/** 把 SDK 的 im.message.receive_v1 事件整理为 FeishuIncoming（占位替换/自我消息/@ 判定）。 */
async function handleLarkEvent(bot: FeishuBot, transport: FeishuTransport, data: unknown): Promise<void> {
  const event = data as {
    message?: { message_id?: string; chat_id?: string; chat_type?: string; message_type?: string; content?: string; mentions?: { key?: string; name?: string; id?: { open_id?: string } }[] };
    sender?: { sender_id?: { open_id?: string } };
  };
  const message = event?.message;
  if (!message || message.message_type !== 'text') return;
  let text = '';
  try {
    text = String(JSON.parse(message.content || '{}').text || '');
  } catch {
    text = String(message.content || '');
  }
  const mentions = (message.mentions || []).map((item) => ({
    key: String(item?.key || ''),
    name: String(item?.name || ''),
    open_id: String(item?.id?.open_id || ''),
  }));
  const chatType = message.chat_type === 'p2p' ? 'p2p' : 'group';
  const mentioned = chatType === 'p2p' || mentions.some((item) => item.open_id && item.open_id === bot.openId);
  for (const item of mentions) {
    if (item.open_id === bot.openId) text = text.split(item.key).join('');
    else if (item.key) text = text.split(item.key).join(`@${item.name || '成员'}`);
  }
  const senderOpenId = String(event?.sender?.sender_id?.open_id || '');
  let senderName = senderOpenId;
  if (senderOpenId && typeof transport.userName === 'function') {
    const cached = await transport.userName(senderOpenId);
    if (cached) senderName = cached;
  }
  await bot.processIncoming({
    message_id: String(message.message_id || ''),
    chat_id: String(message.chat_id || ''),
    chat_type: chatType as 'group' | 'p2p',
    chat_name: '',
    sender_open_id: senderOpenId,
    sender_name: senderName,
    text: text.trim(),
    mentioned,
  });
}

function createLarkTransport(cfg: FeishuConfig): FeishuTransport {
  const domain = cfg.domain === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu;
  const client = new lark.Client({ appId: cfg.app_id, appSecret: cfg.app_secret, domain });
  const nameCache = new Map<string, string>();
  return {
    async sendText(chatId: string, text: string) {
      try {
        const res: unknown = await client.im.message.create({
          params: { receive_id_type: 'chat_id' },
          data: { receive_id: chatId, msg_type: 'text', content: JSON.stringify({ text }) },
        });
        const record = res as { code?: number; msg?: string };
        const code = Number(record?.code ?? 0);
        return code === 0 ? { ok: true, error: '' } : { ok: false, error: `飞书返回 ${code} ${record?.msg || ''}`.trim() };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    async botOpenId() {
      const res: unknown = await client.request({ method: 'GET', url: '/open-apis/bot/v3/info' });
      const record = res as { data?: { bot?: { open_id?: string } }; bot?: { open_id?: string } };
      return String(record?.data?.bot?.open_id || record?.bot?.open_id || '');
    },
    async listChats() {
      const res: unknown = await client.im.chat.list({ params: { page_size: 100 } });
      const record = res as { data?: { items?: { chat_id?: string; name?: string }[] } };
      return (record?.data?.items || [])
        .map((item) => ({ chat_id: String(item?.chat_id || ''), name: String(item?.name || '') }))
        .filter((item) => item.chat_id);
    },
    async userName(openId: string) {
      if (!openId) return '';
      const cached = nameCache.get(openId);
      if (cached) return cached;
      try {
        const res: unknown = await client.contact.user.get({ path: { user_id: openId }, params: { user_id_type: 'open_id' } });
        const name = String((res as { data?: { user?: { name?: string } } })?.data?.user?.name || '');
        if (name) nameCache.set(openId, name);
        return name;
      } catch {
        return '';
      }
    },
  };
}

export async function startFeishuBot(): Promise<void> {
  const cfg = getFeishuConfig();
  if (!isFeishuReady(cfg)) return;
  if (starting) return starting;
  starting = (async () => {
    try {
      const transport = createLarkTransport(cfg);
      const botOpenId = await transport.botOpenId();
      if (!botOpenId) throw new Error('无法获取机器人 open_id（请检查 App ID/App Secret 与机器人能力开通）');
      const bot = new FeishuBot(cfg, transport, botOpenId);
      const dispatcher = new lark.EventDispatcher({}).register({
        'im.message.receive_v1': async (data: unknown) => {
          try {
            await handleLarkEvent(bot, transport, data);
          } catch (error) {
            console.warn('[feishu] 消息处理异常：', error instanceof Error ? error.message : error);
          }
        },
      });
      const domain = cfg.domain === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu;
      const ws = new lark.WSClient({ appId: cfg.app_id, appSecret: cfg.app_secret, domain, loggerLevel: lark.LoggerLevel.warn });
      await ws.start({ eventDispatcher: dispatcher });
      current = bot;
      currentWs = ws;
      console.log(`[feishu] 长连接已建立（bot ${botOpenId}）`);
    } finally {
      starting = null;
    }
  })();
  return starting;
}

export function stopFeishuBot(): void {
  const ws = currentWs;
  current = null;
  currentWs = null;
  if (ws) {
    // SDK 未暴露稳定的方法名：尽力关闭底层连接，失败不影响进程退出
    try {
      (ws as unknown as { close?: () => void }).close?.();
    } catch {
      // 忽略关闭异常
    }
    console.log('[feishu] 长连接已停止');
  }
}

/** 配置保存后调用：按新配置重建长连接（未启用或凭据缺失时只停不启）。 */
export async function restartFeishuBot(): Promise<void> {
  stopFeishuBot();
  const cfg = getFeishuConfig();
  if (!isFeishuReady(cfg)) return;
  try {
    await startFeishuBot();
  } catch (error) {
    console.warn('[feishu] 长连接启动失败：', error instanceof Error ? error.message : error);
  }
}

/** 进程启动时调用：已启用且凭据齐备才建立连接，失败只告警不阻断主服务。 */
export async function ensureFeishuBotStarted(): Promise<void> {
  const cfg = getFeishuConfig();
  if (!isFeishuReady(cfg)) return;
  try {
    await startFeishuBot();
  } catch (error) {
    console.warn('[feishu] 长连接启动失败：', error instanceof Error ? error.message : error);
  }
}
