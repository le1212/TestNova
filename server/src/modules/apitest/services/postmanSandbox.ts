/**
 * 受控 Postman 脚本沙箱：在 node:vm 隔离上下文里执行导入的预请求/测试脚本。
 * - 仅暴露 pm.* 与白名单 require（crypto-js 等），脚本本身在沙箱里运行，宿主通过闭包桥接状态；
 * - 覆盖实测 API 面：pm.variables / environment / collectionVariables / globals、
 *   pm.request.headers(upsert/add/set/remove/get)、pm.info.requestName、pm.response(json/text/headers/code)、
 *   pm.test、pm.expect(迷你 chai)、pm.variables.replaceIn、pm.sendRequest(fetch 桥接)；
 * - 单脚本超时保护（vm 同步超时 + 整体 Promise 竞速），console 输出封顶收集。
 */
import vm from 'node:vm';
import cryptoJs from 'crypto-js';

export interface SandboxScope {
  /** 变量合并视图（环境 + 集合 + 全局 + BASE_URL），供各作用域 get 读取 */
  variables: Record<string, unknown>;
  request?: { name: string; method: string; url: string; headers: Array<{ key: string; value: string }> };
  response?: { code: number; status: string; headers: Array<{ key: string; value: string }>; bodyText: string; responseTime: number };
  /** require 白名单，默认内置 crypto-js（Postman 脚本最常用），可被 scope.modules 覆盖 */
  modules?: Record<string, unknown>;
}

export interface SandboxTestResult {
  name: string;
  passed: boolean;
  error?: string;
}

export interface SandboxRun {
  log: string[];
  tests: SandboxTestResult[];
  /** pm.environment/collectionVariables/globals.set 的写入（待持久化到运行环境） */
  writes: Record<string, string>;
  /** pm.*.unset 的变量名（待从运行环境删除） */
  unsets: string[];
  /** 预请求脚本对请求头的增删改（发送前应用） */
  requestHeaders: Array<{ key: string; value: string }>;
  /** pm.variables.set 的运行局部变量（不持久化） */
  localVars: Record<string, string>;
  error?: string;
}

const MAX_LOG_LINES = 200;
const MAX_LOG_LINE = 500;

function deepEqual(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (typeof actual !== typeof expected || actual === null || expected === null) return false;
  if (Array.isArray(actual) || Array.isArray(expected)) {
    if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== expected.length) return false;
    return actual.every((item, i) => deepEqual(item, expected[i]));
  }
  if (typeof actual === 'object') {
    const a = actual as Record<string, unknown>;
    const e = expected as Record<string, unknown>;
    const keys = [...Object.keys(a), ...Object.keys(e)];
    return keys.every((key) => deepEqual(a[key], e[key]));
  }
  return false;
}

function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function isEmptyValue(value: unknown): boolean {
  if (value == null) return true;
  if (Array.isArray(value) || typeof value === 'string') return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

/** 迷你 chai：覆盖导入脚本实测用到的 eql/equal/a/an/true/false/include/oneOf/above/below/property/match/empty/exist + not/deep 链。 */
function expectApi(actual: unknown, message?: string): Record<string, unknown> {
  const flags = { not: false, deep: false };
  const fail = (text: string): never => {
    throw new Error(`${message ? `${message}: ` : ''}${text}（实际值: ${JSON.stringify(actual) ?? String(actual)}）`);
  };
  const check = (pass: boolean, text: string) => {
    const ok = flags.not ? !pass : pass;
    if (!ok) fail(text);
    return api;
  };
  const typeCheck = (type: string) => check(typeName(actual) === type || (type === 'function' && typeof actual === 'function'), `期望类型 ${type}，实际 ${typeName(actual)}`);
  const api: Record<string, unknown> = {
    get to() { return api; },
    get be() { return api; },
    get been() { return api; },
    get is() { return api; },
    get that() { return api; },
    get which() { return api; },
    get and() { return api; },
    get has() { return api; },
    get have() { return api; },
    get with() { return api; },
    get of() { return api; },
    get at() { return api; },
    get not() { flags.not = !flags.not; return api; },
    get deep() { flags.deep = true; return api; },
    get ok() { return check(Boolean(actual), '期望为真值'); },
    get true() { return check(actual === true, '期望 true'); },
    get false() { return check(actual === false, '期望 false'); },
    get null() { return check(actual === null, '期望 null'); },
    get undefined() { return check(actual === undefined, '期望 undefined'); },
    get exist() { return check(actual != null, '期望存在'); },
    get empty() { return check(isEmptyValue(actual), '期望为空'); },
    eql: (expected: unknown) => check(deepEqual(actual, expected), `期望深度相等 ${JSON.stringify(expected) ?? String(expected)}`),
    equal: (expected: unknown) => check(deepEqual(actual, expected), `期望相等 ${JSON.stringify(expected) ?? String(expected)}`),
    a: typeCheck,
    an: typeCheck,
    include: (expected: unknown) => check(containsValue(actual, expected), `期望包含 ${JSON.stringify(expected) ?? String(expected)}`),
    contain: (expected: unknown) => check(containsValue(actual, expected), `期望包含 ${JSON.stringify(expected) ?? String(expected)}`),
    oneOf: (list: unknown[]) => check(Array.isArray(list) && list.some((item) => deepEqual(actual, item)), `期望属于候选值之一`),
    above: (n: number) => check(Number(actual) > Number(n), `期望大于 ${n}`),
    below: (n: number) => check(Number(actual) < Number(n), `期望小于 ${n}`),
    least: (n: number) => check(Number(actual) >= Number(n), `期望不小于 ${n}`),
    most: (n: number) => check(Number(actual) <= Number(n), `期望不大于 ${n}`),
    match: (re: unknown) => check(typeof re === 'object' && re !== null && 'test' in re && (re as RegExp).test(String(actual)), `期望匹配 ${String(re)}`),
    property: (name: string) => check(!!actual && typeof actual === 'object' && name in (actual as object), `期望存在属性 ${name}`),
  };
  return api;
}

function containsValue(actual: unknown, expected: unknown): boolean {
  if (typeof actual === 'string') return actual.includes(String(expected));
  if (Array.isArray(actual)) return actual.some((item) => deepEqual(item, expected));
  if (actual && typeof actual === 'object') return deepEqual((actual as Record<string, unknown>)[String(expected)], undefined) === false;
  return false;
}

export async function runPostmanScript(code: string, scope: SandboxScope, timeoutMs = 4000): Promise<SandboxRun> {
  const run: SandboxRun = { log: [], tests: [], writes: {}, unsets: [], requestHeaders: (scope.request?.headers || []).map((h) => ({ ...h })), localVars: {} };
  if (!code.trim()) return run;

  const readVar = (name: string): unknown => {
    if (name in run.localVars) return run.localVars[name];
    if (name in run.writes) return run.writes[name];
    return run.unsets.includes(name) ? undefined : scope.variables[name];
  };
  const writeVar = (name: string, value: unknown) => {
    run.writes[name] = String(value ?? '');
    run.localVars[name] = String(value ?? '');
  };
  const headerList = () => ({
    upsert: (header: { key: string; value: unknown }) => {
      const hit = run.requestHeaders.find((h) => h.key.toLowerCase() === String(header?.key || '').toLowerCase());
      if (hit) hit.value = String(header?.value ?? '');
      else run.requestHeaders.push({ key: String(header?.key || ''), value: String(header?.value ?? '') });
    },
    add: (header: { key: string; value: unknown }) => run.requestHeaders.push({ key: String(header?.key || ''), value: String(header?.value ?? '') }),
    set: (header: { key: string; value: unknown }) => { headerList().upsert(header); },
    remove: (name: string) => { run.requestHeaders = run.requestHeaders.filter((h) => h.key.toLowerCase() !== String(name).toLowerCase()); },
    get: (name: string) => run.requestHeaders.find((h) => h.key.toLowerCase() === String(name).toLowerCase())?.value ?? null,
    all: (name?: string) => (name ? run.requestHeaders.filter((h) => h.key.toLowerCase() === String(name).toLowerCase()) : run.requestHeaders),
  });

  let pendingRequests = 0;
  let drained: (() => void) | null = null;
  const modules: Record<string, unknown> = { 'crypto-js': cryptoJs, ...(scope.modules || {}) };

  const pm: Record<string, unknown> = {
    info: { requestName: scope.request?.name || '', eventName: scope.response ? 'test' : 'prerequest' },
    variables: {
      get: (name: string) => readVar(name),
      set: (name: string, value: unknown) => { run.localVars[name] = String(value ?? ''); },
      replaceIn: (template: unknown) => String(template ?? '').replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key) => String(readVar(key) ?? '')),
    },
    environment: {
      get: (name: string) => readVar(name),
      set: (name: string, value: unknown) => writeVar(name, value),
      unset: (name: string) => { delete run.writes[name]; if (!run.unsets.includes(name)) run.unsets.push(name); delete run.localVars[name]; },
    },
    collectionVariables: {
      get: (name: string) => readVar(name),
      set: (name: string, value: unknown) => writeVar(name, value),
      unset: (name: string) => { delete run.writes[name]; if (!run.unsets.includes(name)) run.unsets.push(name); delete run.localVars[name]; },
    },
    globals: {
      get: (name: string) => readVar(name),
      set: (name: string, value: unknown) => writeVar(name, value),
      unset: (name: string) => { delete run.writes[name]; if (!run.unsets.includes(name)) run.unsets.push(name); delete run.localVars[name]; },
    },
  };
  if (scope.request) {
    pm.request = {
      name: scope.request.name,
      method: scope.request.method,
      url: scope.request.url,
      headers: headerList(),
    };
  }
  if (scope.response) {
    const response = scope.response;
    pm.response = {
      code: response.code,
      status: response.status,
      responseTime: response.responseTime,
      headers: {
        get: (name: string) => response.headers.find((h) => h.key.toLowerCase() === String(name).toLowerCase())?.value ?? null,
        all: (name?: string) => (name ? response.headers.filter((h) => h.key.toLowerCase() === String(name).toLowerCase()) : response.headers),
      },
      text: () => response.bodyText,
      json: () => JSON.parse(response.bodyText),
      to: {
        have: {
          status: (code: number) => { if (response.code !== Number(code)) throw new Error(`期望状态码 ${code}，实际 ${response.code}`); },
          header: (name: string) => { if (response.headers.every((h) => h.key.toLowerCase() !== String(name).toLowerCase())) throw new Error(`期望响应头 ${name} 存在`); },
        },
      },
    };
  }
  pm.test = (name: unknown, fn: () => void) => {
    const label = String(name || '未命名断言');
    const record: SandboxTestResult = { name: label, passed: true };
    run.tests.push(record);
    try {
      fn();
    } catch (error) {
      record.passed = false;
      record.error = error instanceof Error ? error.message : String(error);
    }
  };
  pm.expect = (actual: unknown, message?: unknown) => expectApi(actual, message ? String(message) : undefined);
  pm.sendRequest = (spec: unknown, callback: unknown) => {
    pendingRequests += 1;
    const options = typeof spec === 'string' ? { url: spec, method: 'GET' } : (spec || {}) as Record<string, unknown>;
    const url = String(options.url || '');
    const method = String(options.method || 'GET').toUpperCase();
    const headerRows = Array.isArray(options.header) ? options.header : [];
    const headerMap: Record<string, string> = {};
    for (const row of headerRows as Array<{ key?: unknown; value?: unknown }>) headerMap[String(row?.key || '')] = String(row?.value ?? '');
    fetch(url, { method, headers: headerMap, body: options.body ? String(options.body) : undefined })
      .then(async (res) => {
        const text = await res.text();
        const wrapped = {
          code: res.status,
          status: res.statusText,
          headers: { get: (name: string) => res.headers.get(name) },
          text: () => text,
          json: () => JSON.parse(text),
        };
        if (typeof callback === 'function') callback(null, wrapped);
      })
      .catch((error) => { if (typeof callback === 'function') callback(error); })
      .finally(() => {
        pendingRequests -= 1;
        if (pendingRequests === 0 && drained) { drained(); drained = null; }
      });
  };

  const context = vm.createContext({
    pm,
    console: {
      log: (...args: unknown[]) => {
        if (run.log.length < MAX_LOG_LINES) run.log.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a)).slice(0, MAX_LOG_LINE)).join(' '));
      },
      info: (...args: unknown[]) => {
        if (run.log.length < MAX_LOG_LINES) run.log.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a)).slice(0, MAX_LOG_LINE)).join(' '));
      },
      warn: (...args: unknown[]) => { if (run.log.length < MAX_LOG_LINES) run.log.push('[warn] ' + args.map(String).join(' ').slice(0, MAX_LOG_LINE)); },
      error: (...args: unknown[]) => { if (run.log.length < MAX_LOG_LINES) run.log.push('[error] ' + args.map(String).join(' ').slice(0, MAX_LOG_LINE)); },
    },
    require: (name: string) => {
      if (name in modules) return modules[name];
      throw new Error(`沙箱仅允许 require 白名单模块（当前支持: ${Object.keys(modules).filter(Boolean).join(', ') || '无'}），收到: ${name}`);
    },
  });

  const deadline = Date.now() + timeoutMs;
  try {
    // async 包装：兼容 sendRequest 回调与顶层 await；再配合整体竞速兜底异步挂起
    const script = new vm.Script(`(async () => {\n${code}\n})()`, { filename: 'postman-script.js' });
    const promise = script.runInContext(context, { timeout: timeoutMs }) as Promise<void>;
    const timeoutPromise = new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`脚本执行超时（超过 ${timeoutMs}ms）`)), Math.max(100, deadline - Date.now()));
      if (typeof timer.unref === 'function') timer.unref();
    });
    await Promise.race([promise, timeoutPromise]);
    // 等待尚未回调的 pm.sendRequest
    while (pendingRequests > 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  } catch (error) {
    run.error = error instanceof Error ? error.message : String(error);
  }
  return run;
}
