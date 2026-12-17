/** 自动化场景源码归一：steps 白名单校验、Playwright 沙箱校验、api 流程树校验与 checksum。 */
import { createHash } from 'node:crypto';
import type { JsonValue } from '../../../ai/types.js';
import type { Assertion } from './automationShared.js';

export type ScenarioFormat = 'steps' | 'script' | 'api';
export type ScenarioItemResult = 'passed' | 'failed' | 'error';
export type ScenarioRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export type AutomationStep = { action?: string; selector?: string; value?: JsonValue; note?: string; description?: string };
/**
 * 接口流程步骤节点（对标 MeterSphere 场景步骤树）：
 * - request：请求步骤（旧格式无 type 的节点按 request 兼容处理）
 * - loop：循环控制器（count 次数 / while 条件 / forEach 遍历列表变量）
 * - condition：条件控制器（left/operator/right 命中才执行 children）
 * - wait：等待步骤（ms 上限 60s）
 * loop/condition 的 children 递归嵌套（深度与节点总数在 validateApiSource 限流）。
 */
export type ApiFlowCondition = { left?: JsonValue; operator?: string; right?: JsonValue };
export type ApiFlowStep = {
  type?: 'request' | 'loop' | 'condition' | 'wait';
  enabled?: boolean;
  on_error?: 'stop' | 'continue';
  name?: string; headers?: unknown; method?: string; url?: string; body?: unknown; body_type?: string;
  assertions?: Assertion[]; extracts?: Array<{ key?: string; path?: string }>;
  definition_id?: number;
  loop?: { mode?: 'count' | 'while' | 'forEach'; count?: number; condition?: ApiFlowCondition; list_var?: string; item_var?: string; max_count?: number };
  condition?: ApiFlowCondition;
  ms?: number;
  children?: ApiFlowStep[];
};
// —————————————————————————————— 源码归一 ——————————————————————————————

/** 结构化步骤支持的动作白名单（旧引擎动作全集 + press/hover/assert_not_exists/assert_title 扩展）。 */
export const STEP_ACTIONS = [
  'goto', 'click', 'fill', 'select', 'press', 'hover', 'wait',
  'assert_text', 'assert_exists', 'assert_not_exists', 'assert_url', 'assert_title', 'screenshot',
] as const;
const STEP_ACTION_SET = new Set<string>(STEP_ACTIONS);
/** 各动作必填的字段（value/selector），校验在归一时给出可读错误而不是执行中途才失败。 */
const STEP_REQUIRED_FIELDS: Record<string, Array<'value' | 'selector'>> = {
  goto: ['value'],
  click: ['selector'],
  fill: ['selector', 'value'],
  select: ['selector', 'value'],
  press: ['selector', 'value'],
  hover: ['selector'],
  wait: [],
  assert_text: ['selector', 'value'],
  assert_exists: ['selector'],
  assert_not_exists: ['selector'],
  assert_url: ['value'],
  assert_title: ['value'],
  screenshot: [],
};

/** 人类可读的步骤标签：note/description 优先，否则按动作与值合成（编辑器行尾与执行日志共用）。 */
export function formatScenarioStep(step: AutomationStep, index = 0): string {
  const note = String(step?.note || step?.description || '').trim();
  if (note) return note;
  const action = String(step?.action || '步骤');
  const value = step?.value === undefined || step?.value === null ? '' : String(step.value);
  if (action === 'wait') return `等待 ${Number(value || 500)} 毫秒`;
  const labels: Record<string, string> = {
    goto: '打开页面', click: '点击元素', fill: '填写输入框', select: '选择选项',
    press: '按键', hover: '悬停元素',
    assert_text: '校验页面文本', assert_exists: '校验元素存在', assert_not_exists: '校验元素不存在',
    assert_url: '校验页面地址', assert_title: '校验页面标题', screenshot: '保存截图',
  };
  const base = labels[action] ? labels[action] + (value ? `「${value}」` : '') : action;
  return base || `第 ${index + 1} 步`;
}

const API_FLOW_MAX_DEPTH = 5;
const API_FLOW_MAX_NODES = 200;
export const API_FLOW_MAX_WAIT_MS = 60000;
export const API_FLOW_MAX_LOG_LINES = 500;

/** 接口流程树结构校验：递归限流（深度/节点数/等待上限/HTTP 方法/断言数组），给出可读错误。 */
function validateApiFlowNode(node: unknown, path: string, counter: { nodes: number }, depth: number): string | null {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return `${path}：步骤格式无效`;
  counter.nodes += 1;
  if (counter.nodes > API_FLOW_MAX_NODES) return `接口流程节点数超出上限（${API_FLOW_MAX_NODES}）`;
  if (depth > API_FLOW_MAX_DEPTH) return `${path}：嵌套深度超出上限（${API_FLOW_MAX_DEPTH} 层）`;
  const step = node as Record<string, unknown>;
  const type = String(step.type || 'request');
  if (!['request', 'loop', 'condition', 'wait'].includes(type)) return `${path}：不支持的步骤类型 ${type}`;
  if (type === 'request') {
    const method = String(step.method || 'GET').toUpperCase();
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method)) return `${path}：不支持的 HTTP 方法 ${method}`;
    if (!String(step.url || '').trim()) return `${path}：请求步骤缺少 URL`;
    if (step.assertions !== undefined && !Array.isArray(step.assertions)) return `${path}：接口断言必须是数组`;
    return null;
  }
  if (type === 'wait') {
    const ms = Number(step.ms ?? 0);
    if (!Number.isFinite(ms) || ms < 0 || ms > API_FLOW_MAX_WAIT_MS) return `${path}：等待时间必须是 0-${API_FLOW_MAX_WAIT_MS} 毫秒`;
    return null;
  }
  const children = step.children;
  if (!Array.isArray(children)) return `${path}：${type === 'loop' ? '循环' : '条件'}控制器必须包含 children 数组（可为空数组）`;
  if (type === 'loop') {
    const loop = (step.loop || {}) as Record<string, unknown>;
    const mode = String(loop.mode || 'count');
    if (!['count', 'while', 'forEach'].includes(mode)) return `${path}：循环模式仅支持 count/while/forEach`;
    if (mode === 'count' && (!Number.isInteger(Number(loop.count)) || Number(loop.count) < 1 || Number(loop.count) > 1000)) {
      return `${path}：次数循环必须是 1-1000 的整数`;
    }
    if (mode === 'while') {
      const cond = loop.condition as Record<string, unknown> | undefined;
      if (!cond || typeof cond !== 'object') return `${path}：while 循环必须配置退出条件`;
    }
    if (mode === 'forEach' && !String(loop.list_var || '').trim()) return `${path}：forEach 循环必须指定列表变量名`;
  }
  if (type === 'condition') {
    const cond = step.condition as Record<string, unknown> | undefined;
    if (!cond || typeof cond !== 'object') return `${path}：条件控制器必须配置判定条件`;
  }
  for (let index = 0; index < children.length; index += 1) {
    const error = validateApiFlowNode(children[index], `${path} > 第 ${index + 1} 步`, counter, depth + 1);
    if (error) return error;
  }
  return null;
}

export function validateApiSource(source: string): { source?: string; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as { steps?: unknown };
  } catch {
    return { error: '接口流程定义必须是有效 JSON' };
  }
  const steps = (parsed as { steps?: unknown }).steps;
  if (!Array.isArray(steps) || !steps.length) return { error: '接口流程至少需要一个请求步骤' };
  const counter = { nodes: 0 };
  for (let index = 0; index < steps.length; index += 1) {
    const error = validateApiFlowNode(steps[index], `第 ${index + 1} 步`, counter, 1);
    if (error) return { error };
  }
  return { source: JSON.stringify(parsed, null, 2) };
}

function validateStepsSource(source: string): { source?: string; error?: string } {
  let steps: AutomationStep[];
  try {
    const parsed = JSON.parse(source);
    if (!Array.isArray(parsed)) return { error: '步骤定义必须是步骤数组（JSON 数组）' };
    steps = parsed as AutomationStep[];
  } catch {
    return { error: '步骤定义必须是有效 JSON' };
  }
  if (!steps.length) return { error: '至少需要一个执行步骤' };
  for (const [index, raw] of steps.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: `第 ${index + 1} 步格式无效` };
    const step = raw as AutomationStep;
    const action = String(step.action || '');
    if (!STEP_ACTION_SET.has(action)) return { error: `第 ${index + 1} 步动作「${action || '空'}」不受支持` };
    for (const field of STEP_REQUIRED_FIELDS[action] || []) {
      const present = field === 'value'
        ? step.value !== undefined && step.value !== null && String(step.value).trim() !== ''
        : String(step[field] || '').trim() !== '';
      if (!present) return { error: `第 ${index + 1} 步（${formatScenarioStep(step, index)}）缺少${field === 'value' ? '取值' : '元素选择器'}` };
    }
  }
  return { source: JSON.stringify(steps, null, 2) };
}

function extractCodegenBody(source: string): string | null {
  const start = source.search(/async\s*\(\s*\{\s*page\s*\}\s*\)\s*=>\s*\{/);
  if (start < 0) return null;
  const arrow = source.indexOf('=>', start);
  const open = source.indexOf('{', arrow);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  return null;
}

/** Playwright 脚本沙箱校验：禁运行时调用/外部 import，必须导出 default async function；支持 Codegen 包装。 */
export function normalizePlaywrightScript(input: unknown): { source: string; format: 'module' | 'codegen'; error?: string } {
  const source = String(input || '').trim();
  if (!source) return { source: '', format: 'module', error: 'Playwright 脚本不能为空' };
  if (/(?:require\s*\(|\bprocess\.|child_process|(?:from\s+)?['"](?:fs|node:fs|path|node:path)['"]|\beval\s*\()/i.test(source)) {
    return { source, format: 'module', error: '脚本包含不允许的运行时调用' };
  }
  const body = extractCodegenBody(source);
  if (body && /\bimport\s/.test(source)) {
    return { source: `export default async function (page, { variables, timeout_ms, expect }) {${body}\n}`, format: 'codegen' };
  }
  if (/\bimport\s/.test(source)) return { source, format: 'module', error: '脚本不允许导入外部模块' };
  if (!/export\s+default\s+(?:async\s+)?function\b/.test(source)) return { source, format: 'module', error: '脚本必须导出 default async function' };
  const match = source.match(/export\s+default\s+async\s+function(?:\s+\w+)?\s*\([^)]*\)\s*\{([\s\S]*)\}\s*$/);
  if (!match) return { source, format: 'module', error: '脚本函数格式不正确' };
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (..._args: string[]) => Function;
    new AsyncFunction('page', 'context', match[1]);
  } catch (error) {
    return { source, format: 'module', error: `JavaScript 语法错误：${error instanceof Error ? error.message : String(error)}` };
  }
  return { source, format: 'module' };
}

/** 三格式源码归一：steps → 白名单校验+美化 JSON；script → 沙箱校验；api → 步骤 JSON 校验。 */
export function normalizeScenarioSource(format: ScenarioFormat, raw: unknown): { source?: string; error?: string } {
  const source = String(raw || '').trim();
  if (!source) return { error: format === 'steps' ? '步骤定义不能为空' : format === 'script' ? 'Playwright 脚本不能为空' : '接口流程定义不能为空' };
  if (format === 'steps') return validateStepsSource(source);
  if (format === 'script') {
    const normalized = normalizePlaywrightScript(source);
    return normalized.error ? { error: normalized.error } : { source: normalized.source };
  }
  return validateApiSource(source);
}

export function checksumOf(source: string): string {
  return createHash('sha256').update(source).digest('hex');
}

