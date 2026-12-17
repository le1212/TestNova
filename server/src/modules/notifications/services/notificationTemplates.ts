/**
 * 外发消息模板（三期，对标 MeterSphere「消息管理」按事件自定义文案）：
 * - 仅作用于企微/飞书群机器人外发（站内通知不动——站内个性化由用户偏好/静音覆盖）。
 * - KV key `notification.templates`：{templates:[{id,name,type,title_template,content_template,enabled}]}。
 *   type 绑定具体 NOTIFICATION_TYPES 枚举值，不做 '*' 全局——防一条模板改掉所有通知。
 * - 占位符白名单：{{project}}/{{type}}/{{title}}/{{content}}/{{link}}（与 renderMessage 输入一一对应）；
 *   非白名单占位符在校验时拒绝、渲染时保留原文（不静默吞）。
 * - 渲染失败不阻断外发：任何异常回落默认拼接（回退安全）。
 * 并发约束（照抄 caseGenerationTemplate 口径）：read-modify-write 整块写回依赖 better-sqlite3
 * 单进程串行；多实例部署需在 settings 表上加乐观锁（当前单实例部署不做）。
 */
import { getSetting, setSetting } from '../../../db.js';
import { NOTIFICATION_TYPES } from './notifications.js';

export const NOTIFICATION_TEMPLATES_KEY = 'notification.templates';

/** 与 renderMessage 输入一致的占位符上下文；link 为空时占位符渲染为空串（不出现字面 {{link}}）。 */
export interface TemplateContext {
  project: string;
  type: string;
  title: string;
  content: string;
  link: string;
}

export interface NotificationTemplate {
  id: string;
  name: string;
  type: string;
  title_template: string;
  content_template: string;
  enabled: boolean;
}

export const TEMPLATE_PLACEHOLDERS = ['{{project}}', '{{type}}', '{{title}}', '{{content}}', '{{link}}'] as const;
const TITLE_MAX = 200;
const CONTENT_MAX = 1000;

interface TemplatesConfig {
  templates: NotificationTemplate[];
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asBool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** 单条模板校验：返回错误消息或 null。 */
export function validateTemplate(raw: unknown): { error: string | null; normalized?: NotificationTemplate } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '模板必须是对象' };
  const item = raw as Record<string, unknown>;
  const name = asString(item.name).trim();
  if (!name) return { error: '模板名称必填' };
  if (name.length > 100) return { error: '模板名称过长（最多 100 字符）' };
  const type = asString(item.type);
  if (!(NOTIFICATION_TYPES as readonly string[]).includes(type)) return { error: `通知类型无效：${type || '（空）'}` };
  const titleTemplate = asString(item.title_template).trim();
  const contentTemplate = asString(item.content_template).trim();
  if (!titleTemplate && !contentTemplate.trim()) return { error: '标题模板与正文模板至少填一个' };
  if (titleTemplate.length > TITLE_MAX) return { error: `标题模板过长（最多 ${TITLE_MAX} 字符）` };
  if (contentTemplate.length > CONTENT_MAX) return { error: `正文模板过长（最多 ${CONTENT_MAX} 字符）` };
  // 占位符白名单：出现 {{xxx}} 但 xxx 不在白名单即拒绝（防拼错变量名导致渲染出字面占位符）
  for (const [source, label] of [[titleTemplate, '标题模板'], [contentTemplate, '正文模板']] as const) {
    for (const match of source.matchAll(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g)) {
      if (!(TEMPLATE_PLACEHOLDERS as readonly string[]).includes(match[0])) {
        return { error: `${label}含不支持的占位符 {{${match[1]}}}，可用：${TEMPLATE_PLACEHOLDERS.join(' ')}` };
      }
    }
  }
  return {
    error: null,
    normalized: { id: asString(item.id) || `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name, type, title_template: titleTemplate, content_template: contentTemplate, enabled: asBool(item.enabled, true) },
  };
}

/** 整包校验（PUT 入口）：全量替换前逐条校验，type 不得重复（同类型多条模板命中顺序不可预期）。 */
export function validateTemplatesPayload(raw: unknown): { error: string | null; config?: TemplatesConfig } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '载荷必须是对象' };
  const list = (raw as { templates?: unknown }).templates;
  if (!Array.isArray(list)) return { error: 'templates 必须是数组' };
  if (list.length > 50) return { error: '模板数量过多（最多 50 条）' };
  const seenTypes = new Set<string>();
  const templates: NotificationTemplate[] = [];
  for (const item of list) {
    const { error, normalized } = validateTemplate(item);
    if (error) return { error };
    if (!normalized) continue;
    if (seenTypes.has(normalized.type)) return { error: `通知类型重复：${normalized.type}（每个类型只允许一条模板）` };
    seenTypes.add(normalized.type);
    templates.push(normalized);
  }
  return { error: null, config: { templates } };
}

/** 读配置（损坏 JSON / 结构异常回落空配置，不抛错——模板缺失走默认拼接）。 */
export function getNotificationTemplates(): TemplatesConfig {
  try {
    const raw = getSetting(NOTIFICATION_TEMPLATES_KEY);
    if (!raw) return { templates: [] };
    const parsed = JSON.parse(raw) as TemplatesConfig;
    if (!parsed || !Array.isArray(parsed.templates)) return { templates: [] };
    return { templates: parsed.templates.filter((item) => item && typeof item === 'object') };
  } catch {
    return { templates: [] };
  }
}

/** 保存配置（整块写回，调用方先 validateTemplatesPayload）。 */
export function saveNotificationTemplates(config: TemplatesConfig): void {
  setSetting(NOTIFICATION_TEMPLATES_KEY, JSON.stringify(config));
}

/** 渲染：命中该类型的启用模板则替换占位符，未命中返回 null（调用方走默认拼接）。 */
export function applyNotificationTemplate(type: string, context: TemplateContext): { title: string; content: string } | null {
  try {
    const config = getNotificationTemplates();
    const template = config.templates.find((item) => item.enabled && item.type === type);
    if (!template) return null;
    const render = (text: string) => text.replace(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g, (match, field: string) => {
      const key = `{{${field}}}`;
      const value = key === '{{project}}' ? context.project
        : key === '{{type}}' ? context.type
          : key === '{{title}}' ? context.title
            : key === '{{content}}' ? context.content
              : key === '{{link}}' ? context.link
                : match; // 非白名单占位符保留原文（校验层已拦，这里兜底不吞）
      return value ?? '';
    });
    return {
      // trim 判空与校验层同口径：纯空白模板不吞默认文案
      title: template.title_template.trim() ? render(template.title_template) : context.title,
      content: template.content_template.trim() ? render(template.content_template) : context.content,
    };
  } catch {
    return null; // 模板错误不阻断外发
  }
}
