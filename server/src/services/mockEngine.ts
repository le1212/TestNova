/**
 * Mock 引擎（纯函数，对标 MeterSphere Mock 规则匹配语义）。
 *
 * 复用约束：条件操作符与 automationShared.assertValue 六种一致（equals/not_equals/
 * contains/exists/gt/lt），点路径取值复用 getPath，响应模板插值复用 interpolate——
 * 勿在本文件另造第二套语义。
 */
import { getPath, interpolate } from '../modules/automation/public.js';
import type { JsonRecord } from '../modules/automation/public.js';
import type { JsonValue } from '../ai/types.js';

export type MockConditionSource = 'body' | 'query' | 'header';

export interface MockCondition {
  source: MockConditionSource;
  /** 点路径；query/header 支持 `*` 通配取首值，body 走 getPath 点分路径。 */
  path?: string;
  operator: string;
  value?: unknown;
}

export interface MockRuleLike {
  id: number;
  priority: number;
  conditions: MockCondition[];
  response_status: number;
  response_headers: Record<string, string>;
  response_body: string;
  response_body_type: 'json' | 'text' | 'xml' | 'html';
  delay_ms: number;
  delay_mode?: 'fixed' | 'random';
  delay_min_ms?: number;
  delay_max_ms?: number;
}

export interface MockRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: JsonValue;
}

const OPERATORS = ['equals', 'not_equals', 'contains', 'exists', 'gt', 'lt'];

/** Mock 请求头取值：请求头为对象形态（区别于接口响应的 {key,value} 数组），名称大小写不敏感。 */
function requestHeaderValue(headers: Record<string, string>, name: string): string | null {
  const target = name.toLowerCase();
  if (!target) return null;
  const hit = Object.keys(headers).find((key) => key.toLowerCase() === target);
  return hit !== undefined ? String(headers[hit]) : null;
}

/** 校验条件载荷；返回错误消息或 null（操作符白名单与 assertValue 单一来源对齐）。 */
export function validateConditions(conditions: unknown): string | null {
  if (conditions === undefined || conditions === null) return null;
  if (!Array.isArray(conditions)) return '匹配条件必须是数组';
  for (const raw of conditions) {
    const condition = raw as MockCondition;
    if (!condition || typeof condition !== 'object') return '匹配条件元素必须是对象';
    if (!['body', 'query', 'header'].includes(condition.source)) return `条件来源仅支持 body/query/header，收到：${condition.source}`;
    if (condition.operator !== 'exists' && !OPERATORS.includes(condition.operator)) {
      return `条件操作符仅支持 ${OPERATORS.join('/') }，收到：${condition.operator}`;
    }
    if (condition.source === 'body' && condition.path && typeof condition.path !== 'string') return 'body 条件路径必须是字符串';
  }
  return null;
}

function conditionActual(condition: MockCondition, request: MockRequest): unknown {
  switch (condition.source) {
    case 'query': {
      const path = String(condition.path || '');
      if (path in request.query) return request.query[path];
      return undefined;
    }
    case 'header':
      return requestHeaderValue(request.headers, String(condition.path || ''));
    case 'body':
    default:
      return condition.path ? getPath(request.body, condition.path) : request.body;
  }
}

/** 与 assertValue 相同的六操作符判定语义（局部实现以保持纯函数、无 DB 依赖）。 */
function conditionMatches(condition: MockCondition, actual: unknown): boolean {
  switch (condition.operator) {
    case 'equals':
      if (typeof actual === 'number' && typeof condition.value === 'string' && condition.value.trim() !== '') {
        return actual === Number(condition.value);
      }
      if (typeof actual === 'boolean' && typeof condition.value === 'string') {
        return actual === (condition.value === 'true');
      }
      return String(actual) === String(condition.value);
    case 'not_equals':
      return String(actual) !== String(condition.value);
    case 'contains':
      return String(actual ?? '').includes(String(condition.value ?? ''));
    case 'exists':
      return actual !== undefined && actual !== null;
    case 'gt': {
      const left = typeof actual === 'number' ? actual : Number(actual);
      return Number.isFinite(left) && left > Number(condition.value);
    }
    case 'lt': {
      const left = typeof actual === 'number' ? actual : Number(actual);
      return Number.isFinite(left) && left < Number(condition.value);
    }
    default:
      return false;
  }
}

/** 按 priority 升序取首个全条件命中的规则；空 conditions 的规则无条件命中（兜底规则）。 */
export function matchRule(rules: MockRuleLike[], request: MockRequest): MockRuleLike | null {
  const ordered = [...rules].sort((a, b) => a.priority - b.priority);
  for (const rule of ordered) {
    const conditions = Array.isArray(rule.conditions) ? rule.conditions : [];
    const allMatched = conditions.every((condition) => conditionMatches(condition, conditionActual(condition, request)));
    if (allMatched) return rule;
  }
  return null;
}

/** 响应模板插值变量：{{query.key}}/{{body.a.b}}/{{header.Name}}（未命中替换空串，与 interpolate 一致）。
 * 注意键必须带前缀原样匹配模板（query./header./body.），同时保留裸键以便简写 {{id}} 也能命中 query 同名参数。 */
export function templateVars(request: MockRequest): JsonRecord {
  const vars: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(request.query)) {
    vars[`query.${key}`] = value;
    // 裸键兜底：模板写 {{id}} 而非 {{query.id}} 时仍可命中（简写优先级低于前缀全名）
    if (!(key in vars)) vars[key] = value;
  }
  for (const [key, value] of Object.entries(request.headers)) vars[`header.${key}`] = value;
  const flatten = (value: JsonValue, prefix: string) => {
    if (value === null || value === undefined) return;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value as Record<string, JsonValue>)) {
        vars[prefix ? `${prefix}.${key}` : key] = child;
        flatten(child, prefix ? `${prefix}.${key}` : key);
      }
      return;
    }
    if (prefix) vars[prefix] = value;
  };
  flatten((request.body ?? null) as JsonValue, 'body');
  return vars;
}

/** 渲染响应体：模板插值；json 类型保持字符串原样（由路由层按 Content-Type 发送）。 */
export function renderResponseBody(rule: MockRuleLike, request: MockRequest): string {
  const rendered = interpolate((rule.response_body ?? '') as JsonValue, templateVars(request));
  return typeof rendered === 'string' ? rendered : JSON.stringify(rendered);
}
