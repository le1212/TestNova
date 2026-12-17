import { getSetting, setSetting } from '../db.js';

/**
 * 飞书机器人配置（官方自建应用 + WebSocket 长连接）：单条 settings 记录（feishu.bot）承载全部开关。
 * 长连接模式不需要公网回调地址；应用侧需开启「接收消息」事件并开通长连接。
 */
export interface FeishuConfig {
  /** 总开关：关闭后停止长连接与出站派发（事件仍入队，恢复后补投）。 */
  enabled: boolean;
  app_id: string;
  app_secret: string;
  /** feishu = 国内飞书（open.feishu.cn），lark = 国际版 Lark（open.larksuite.com）。 */
  domain: 'feishu' | 'lark';
  /** 群内仅 @机器人 才应答；关闭后群里所有消息都会进入问答。 */
  at_only: boolean;
  /** 是否允许知识库问答。 */
  qa_enabled: boolean;
  /** 仅已绑定会话应答：未绑定的群/私聊只收绑定引导。 */
  qa_bound_only: boolean;
  /** 会话创建：允许在绑定单一项目的会话里代建缺陷与用例。 */
  write_enabled: boolean;
  /** 每人每分钟提问上限。 */
  rate_per_minute: number;
  /** 可执行绑定/解绑命令的飞书 open_id 白名单。 */
  admin_open_ids: string[];
  /** 站内地址前缀，用于问答回复与通知里的详情页深链。 */
  site_url: string;
}

const FEISHU_CONFIG_KEY = 'feishu.bot';

export const DEFAULT_FEISHU_CONFIG: FeishuConfig = {
  enabled: false,
  app_id: '',
  app_secret: '',
  domain: 'feishu',
  at_only: true,
  qa_enabled: true,
  qa_bound_only: false,
  write_enabled: false,
  rate_per_minute: 6,
  admin_open_ids: [],
  site_url: '',
};

function asBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return fallback;
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function asInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function asOpenIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))];
}

/** 读取配置。存量值可能缺字段或格式损坏，逐字段回退默认值，解析失败不抛错。 */
export function getFeishuConfig(): FeishuConfig {
  const raw = getSetting(FEISHU_CONFIG_KEY);
  if (!raw) return { ...DEFAULT_FEISHU_CONFIG };
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch {
    return { ...DEFAULT_FEISHU_CONFIG };
  }
  return {
    enabled: asBool(parsed.enabled, DEFAULT_FEISHU_CONFIG.enabled),
    app_id: asString(parsed.app_id, DEFAULT_FEISHU_CONFIG.app_id).trim(),
    app_secret: asString(parsed.app_secret, DEFAULT_FEISHU_CONFIG.app_secret),
    domain: parsed.domain === 'lark' ? 'lark' : 'feishu',
    at_only: asBool(parsed.at_only, DEFAULT_FEISHU_CONFIG.at_only),
    qa_enabled: asBool(parsed.qa_enabled, DEFAULT_FEISHU_CONFIG.qa_enabled),
    qa_bound_only: asBool(parsed.qa_bound_only, DEFAULT_FEISHU_CONFIG.qa_bound_only),
    write_enabled: asBool(parsed.write_enabled, DEFAULT_FEISHU_CONFIG.write_enabled),
    rate_per_minute: asInt(parsed.rate_per_minute, DEFAULT_FEISHU_CONFIG.rate_per_minute, 1, 60),
    admin_open_ids: asOpenIdList(parsed.admin_open_ids),
    site_url: asString(parsed.site_url, DEFAULT_FEISHU_CONFIG.site_url).replace(/\/+$/, ''),
  };
}

export function saveFeishuConfig(patch: Partial<FeishuConfig>): FeishuConfig {
  const merged: FeishuConfig = { ...getFeishuConfig(), ...patch };
  if (patch.app_id !== undefined) merged.app_id = merged.app_id.trim();
  if (patch.site_url !== undefined) merged.site_url = merged.site_url.replace(/\/+$/, '');
  if (patch.admin_open_ids !== undefined) merged.admin_open_ids = asOpenIdList(merged.admin_open_ids);
  setSetting(FEISHU_CONFIG_KEY, JSON.stringify(merged));
  return merged;
}

/** 出站派发可用性：凭据齐备且总开关打开。 */
export function isFeishuReady(cfg: FeishuConfig): boolean {
  return cfg.enabled && Boolean(cfg.app_id) && Boolean(cfg.app_secret);
}
