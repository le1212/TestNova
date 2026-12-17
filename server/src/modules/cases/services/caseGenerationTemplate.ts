/**
 * 用例生成模板（对标 MeterSphere「对话框设置：用例模板与设计方法」）。
 * 存储复用 settings 表 KV（无迁移）：key = case_generation.template，JSON 整块
 * （仿 feishu/config.ts merge 先例）。系统级多套模板：管理员维护清单 + 一个激活默认；
 * 生成时可临时指定 template_id 覆盖默认。
 *
 * 模板语义：
 * - system_template：拼进生成系统提示词的团队自定义段落（≤8000 字符，空 = 不注入）。
 * - design_methods：限定设计方法白名单子集（TEST_POINT_TECHNIQUES），空数组 = 不限制。
 */
import { createHash } from 'node:crypto';
import { getSetting, setSetting, now, db as defaultDb } from '../../../db/index.js';
import type { Database } from '../../../db/migrationUtils.js';

export const CASE_GENERATION_TEMPLATE_KEY = 'case_generation.template';

export interface CaseGenerationTemplate {
  id: string;
  name: string;
  /** 团队自定义系统提示词段落；空串 = 不注入，走内置指引 */
  system_template: string;
  /** 设计方法子集（空 = 不限制，沿用内置全部白名单） */
  design_methods: string[];
  updated_at: string;
}

export interface CaseGenerationTemplateConfig {
  /** 激活默认模板 id；null = 无自定义模板（纯内置指引） */
  active_id: string | null;
  templates: CaseGenerationTemplate[];
}

export const DESIGN_METHODS_WHITELIST = ['等价类', '边界值', '决策表', '状态迁移', '场景', '错误推测', '正交组合', '因果图', '探索性'];

const MAX_TEMPLATE_CHARS = 8000;
const MAX_TEMPLATES = 20;

export function defaultTemplateConfig(): CaseGenerationTemplateConfig {
  return { active_id: null, templates: [] };
}

/** 读取模板配置（损坏 JSON / 缺 key 均回落默认）。
 *  并发约束：RMW 整块写回无版本控制，依赖「单进程 better-sqlite3 同步 API 请求串行」；
 *  多实例部署（PM2 cluster 等）会出现后写覆盖先写，届时必须先加版本号乐观锁。 */
export function getCaseGenerationTemplateConfig(database: Database = defaultDb): CaseGenerationTemplateConfig {
  const raw = getSetting(CASE_GENERATION_TEMPLATE_KEY) as string | null;
  if (!raw) return defaultTemplateConfig();
  try {
    const parsed = JSON.parse(raw) as CaseGenerationTemplateConfig;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.templates)) return defaultTemplateConfig();
    return {
      active_id: typeof parsed.active_id === 'string' ? parsed.active_id : null,
      templates: parsed.templates.filter((t) => t && typeof t === 'object' && typeof t.id === 'string'),
    };
  } catch {
    return defaultTemplateConfig();
  }
}

export function setCaseGenerationTemplateConfig(config: CaseGenerationTemplateConfig, database: Database = defaultDb): void {
  setSetting(CASE_GENERATION_TEMPLATE_KEY, JSON.stringify(config));
}

/** 单条模板载荷校验；返回错误消息或 null。id 由服务端生成，调用方不传。 */
export function validateTemplatePayload(body: Record<string, unknown>): { error: string } | {
  name: string; system_template: string; design_methods: string[];
} {
  const name = String(body?.name || '').trim();
  if (!name) return { error: '模板名称必填' };
  if (name.length > 60) return { error: '模板名称过长（上限 60 字符）' };
  const systemTemplate = String(body?.system_template || '').trim();
  if (systemTemplate.length > MAX_TEMPLATE_CHARS) return { error: `模板正文过长（上限 ${MAX_TEMPLATE_CHARS} 字符）` };
  const rawMethods = Array.isArray(body?.design_methods) ? body.design_methods.map(String) : [];
  const invalid = rawMethods.find((method) => !DESIGN_METHODS_WHITELIST.includes(method));
  if (invalid) return { error: `设计方法不在白名单内：${invalid}` };
  const methods = [...new Set(rawMethods)];
  return { name, system_template: systemTemplate, design_methods: methods };
}

/** 保存一条模板（新增或按 id 更新）；返回错误或更新后的完整配置。 */
export function saveTemplate(body: Record<string, unknown>, database: Database = defaultDb): { error: string } | CaseGenerationTemplateConfig {
  const validated = validateTemplatePayload(body);
  if ('error' in validated) return validated;
  const config = getCaseGenerationTemplateConfig(database);
  const templateId = typeof body?.id === 'string' && body.id.trim() ? body.id.trim() : `tpl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const template: CaseGenerationTemplate = {
    id: templateId,
    name: validated.name,
    system_template: validated.system_template,
    design_methods: validated.design_methods,
    updated_at: now(),
  };
  const index = config.templates.findIndex((t) => t.id === templateId);
  if (index >= 0) config.templates[index] = template;
  else {
    if (config.templates.length >= MAX_TEMPLATES) return { error: `模板数量已达上限（${MAX_TEMPLATES} 套）` };
    config.templates.push(template);
  }
  if (config.active_id === null) config.active_id = templateId;
  setCaseGenerationTemplateConfig(config, database);
  return config;
}

export function deleteTemplate(id: string, database: Database = defaultDb): { error: string } | CaseGenerationTemplateConfig {
  const config = getCaseGenerationTemplateConfig(database);
  const index = config.templates.findIndex((t) => t.id === id);
  if (index < 0) return { error: `模板不存在：${id}` };
  config.templates.splice(index, 1);
  if (config.active_id === id) config.active_id = config.templates[0]?.id ?? null;
  setCaseGenerationTemplateConfig(config, database);
  return config;
}

export function activateTemplate(id: string, database: Database = defaultDb): { error: string } | CaseGenerationTemplateConfig {
  const config = getCaseGenerationTemplateConfig(database);
  if (!config.templates.some((t) => t.id === id)) return { error: `模板不存在：${id}` };
  config.active_id = id;
  setCaseGenerationTemplateConfig(config, database);
  return config;
}

/**
 * 解析出生成时应使用的模板：templateId 指定则取该套（不存在回落默认激活），
 * 未指定取激活模板；无任何模板返回 null（纯内置指引）。
 */
export function resolveActiveTemplate(templateId?: string | null, database: Database = defaultDb): CaseGenerationTemplate | null {
  const config = getCaseGenerationTemplateConfig(database);
  // 指定 id 不存在（已删/跨环境）时回落激活模板，再回落 null（纯内置指引）——不能用 || 短路
  const target = templateId ? config.templates.find((t) => t.id === templateId) : null;
  if (target) return target;
  if (!config.active_id) return null;
  return config.templates.find((t) => t.id === config.active_id) ?? null;
}

/** 模板指纹（拼进任务 prompt_version，触发断点失效重跑）。无模板返回空串。 */
export function templateFingerprint(template: CaseGenerationTemplate | null): string {
  if (!template) return '';
  // sha256 前 8 位（与迁移 124 definitionContentHash 同族算法；承担断点失效判定，碰撞不可接受）
  const payload = JSON.stringify({ s: template.system_template, m: template.design_methods });
  return createHash('sha256').update(payload).digest('hex').slice(0, 8);
}
