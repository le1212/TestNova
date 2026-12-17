/**
 * 自动化域的无状态共享工具：环境变量加解密、{{变量}} 插值、URL 解析、接口断言评估。
 * 自动化场景执行器（scenarioRunner）与接口测试页（apitest 路由）共用同一套语义，
 * 变量/断言/URL 的行为变更必须同时核对两侧调用方。
 * 查询函数首参收 database（与 rounds 服务同一可测模式），调用方传 db 或测试夹具库。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { AsyncQueryable } from '../../../db/async.js';
import type { JsonValue } from '../../../ai/types.js';
import { findEnvironmentByName } from '../repositories/environments.js';

export type JsonRecord = Record<string, JsonValue>;
export type Assertion = { kind?: string; path?: string; value?: JsonValue; operator?: string; expression?: string };
export type AssertionResponse = { status: number; text: string; body: JsonValue; duration_ms: number; headers?: unknown };
export interface ApiAssertionDetail {
  path: string;
  operator: string;
  value: JsonValue;
  actual: JsonValue;
  passed: boolean;
  message: string;
}

const secretKey = createHash('sha256').update(process.env.JWT_SECRET || 'tcm-local-secret').digest();

export function encryptVariables(value: JsonRecord): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secretKey, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value || {}), 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptVariables(value: string): JsonRecord {
  try {
    const [ivText, tagText, dataText] = String(value || '').split('.');
    const decipher = createDecipheriv('aes-256-gcm', secretKey, Buffer.from(ivText, 'base64'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64'));
    const parsed: unknown = JSON.parse(Buffer.concat([decipher.update(Buffer.from(dataText, 'base64')), decipher.final()]).toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as JsonRecord : {};
  } catch {
    return {};
  }
}

export function json<T>(value: unknown, fallback: T): T {
  try { return JSON.parse(String(value || '')) as T; } catch { return fallback; }
}

/** 从项目环境解析变量（含 BASE_URL / base_url），供无 Config 上下文的调用方使用；extra 覆盖环境值。 */
export async function loadProjectVariables(database: AsyncQueryable, projectId: number | null, environment: string | null | undefined, extra: JsonRecord = {}): Promise<JsonRecord> {
  const env = projectId && environment
    ? await findEnvironmentByName(projectId, environment, database)
    : undefined;
  const baseUrl = String(env?.base_url || '').replace(/\/$/, '');
  return { ...decryptVariables(env?.variables || ''), BASE_URL: baseUrl, base_url: baseUrl, ...extra };
}

export function resolveAutomationUrl(value: unknown, baseUrl: unknown): string {
  const target = String(value || '').trim();
  const base = String(baseUrl || '').trim().replace(/\/$/, '');
  if (!target || /^https?:\/\//i.test(target)) return target;
  if (!base) throw new Error('执行环境未配置基础地址');
  if (!target.startsWith('/')) return `${base}/${target}`;
  return `${base}${target}`;
}

export function interpolate(value: JsonValue, vars: JsonRecord): JsonValue {
  if (typeof value === 'string') return value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key) => String(vars[key] ?? ''));
  if (Array.isArray(value)) return value.map((v) => interpolate(v, vars));
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v as JsonValue, vars)]));
  }
  return value;
}

export function getPath(value: JsonValue, path: string): JsonValue {
  return String(path || '').split('.').filter(Boolean).reduce<JsonValue>((current, key) => {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return null;
    return (current as Record<string, JsonValue>)[key] ?? null;
  }, value);
}

export function assertValue(actual: JsonValue, assertion: Assertion): void {
  const op = assertion.operator || 'equals';
  const expected = assertion.value;
  if (op === 'equals' && actual !== expected) throw new Error(`断言失败: ${assertion.path || '值'} 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  if (op === 'not_equals' && actual === expected) throw new Error(`断言失败: ${assertion.path || '值'} 不应等于 ${JSON.stringify(expected)}`);
  if (op === 'contains' && !String(actual ?? '').includes(String(expected))) throw new Error(`断言失败: ${assertion.path || '值'} 不包含指定文本`);
  if (op === 'exists' && (actual === undefined || actual === null)) throw new Error(`断言失败: ${assertion.path || '值'} 不存在`);
  if (op === 'gt' && !(Number(actual) > Number(expected))) throw new Error(`断言失败: ${actual} 不大于 ${expected}`);
  if (op === 'lt' && !(Number(actual) < Number(expected))) throw new Error(`断言失败: ${actual} 不小于 ${expected}`);
}

function resolveAssertionValue(path: string, response: { status: number; body: JsonValue; duration_ms: number }): JsonValue {
  if (path === 'status') return response.status;
  if (path === 'duration_ms') return response.duration_ms;
  return getPath(response.body, path.slice(5));
}

/** 执行期严格断言（失败即抛错中止流程），供自动化执行链使用。 */
export function checkAssertions(assertions: Assertion[], response: AssertionResponse, vars: JsonRecord): void {
  for (const raw of assertions || []) {
    const a = interpolate(raw, vars) as Assertion;
    if (a.kind === 'expression') {
      const expression = String(a.expression || '').trim();
      if (!/^(status|duration_ms|body(?:\.[A-Za-z_$][\w$]*)*)\s*(===|==|!==|!=|>=|<=|>|<|contains)\s*[\w$.'" -]+$/.test(expression)) {
        throw new Error('不安全或不支持的断言表达式');
      }
      const match = expression.match(/^(.*?)\s*(===|==|!==|!=|>=|<=|>|<|contains)\s*(.*)$/)!;
      const leftPath = match[1].trim();
      const left = resolveAssertionValue(leftPath, response);
      const rightRaw = match[3].trim();
      let right: JsonValue = rightRaw.replace(/^['"]|['"]$/g, '');
      if (/^-?\d+(\.\d+)?$/.test(rightRaw)) right = Number(rightRaw);
      const opMap: Record<string, string> = { '===': 'equals', '==': 'equals', '!==': 'not_equals', '!=': 'not_equals', '>': 'gt', '>=': 'gt', '<': 'lt', '<=': 'lt', contains: 'contains' };
      assertValue(left, { path: leftPath, operator: opMap[match[2]] || 'equals', value: right });
    } else {
      let actual: JsonValue;
      if (a.kind === 'status') actual = response.status;
      else if (a.kind === 'body_text') actual = response.text;
      else if (a.kind === 'header') actual = headerValue(response.headers, a.path);
      else actual = getPath(response.body, a.path || '');
      assertValue(actual, a);
    }
  }
}

/** 响应头取值：名称大小写不敏感。 */
export function headerValue(headers: unknown, name: unknown): string | null {
  const target = String(name || '').toLowerCase();
  if (!target) return null;
  for (const item of Array.isArray(headers) ? headers : []) {
    const row = item as { key?: unknown; value?: unknown };
    if (String(row?.key ?? '').toLowerCase() === target) return String(row?.value ?? '');
  }
  return null;
}

/** 逐条评估接口断言并返回明细（与自动化执行同一套判定语义），供接口测试页展示通过/失败。 */
export function evaluateApiAssertions(
  assertions: unknown,
  response: AssertionResponse,
  vars: JsonRecord = {},
): ApiAssertionDetail[] {
  // 页面录入的期望值是字符串，按实际值类型归一化（数字/布尔），避免 "7" !== 7 的误判。
  const coerceExpected = (actual: JsonValue, expected: JsonValue): JsonValue => {
    if (typeof actual === 'number' && typeof expected === 'string' && /^-?\d+(\.\d+)?$/.test(expected)) return Number(expected);
    if (typeof actual === 'boolean' && typeof expected === 'string') return expected === 'true';
    return expected;
  };
  const details: ApiAssertionDetail[] = [];
  for (const raw of Array.isArray(assertions) ? assertions.slice(0, 20) : []) {
    const a = interpolate(raw as JsonValue, vars) as Assertion;
    const label = a.kind === 'status' ? 'status'
      : a.kind === 'body_text' ? 'body_text（响应文本）'
        : a.kind === 'header' ? `响应头 ${a.path || ''}`
          : `body.${a.path || ''}`;
    let actual: JsonValue;
    if (a.kind === 'status') actual = response.status;
    else if (a.kind === 'body_text') actual = response.text;
    else if (a.kind === 'header') actual = headerValue(response.headers, a.path);
    else actual = getPath(response.body, a.path || '');
    const expected = coerceExpected(actual, a.value ?? null);
    try {
      assertValue(actual, { ...a, value: expected });
      details.push({ path: label, operator: a.operator || 'equals', value: expected, actual: actual ?? null, passed: true, message: '通过' });
    } catch (error) {
      details.push({ path: label, operator: a.operator || 'equals', value: expected, actual: actual ?? null, passed: false, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return details;
}
