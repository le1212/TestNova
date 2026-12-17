/** 接口测试请求代理：环境变量插值、预请求/测试脚本、断言判定、历史与环境变量持久化。 */
import { asyncDb, now } from '../../../db.js';
import { logAudit } from '../../platform/public.js';
import { decryptVariables, encryptVariables, evaluateApiAssertions, interpolate, loadProjectVariables, resolveAutomationUrl } from '../../automation/public.js';
import { runPostmanScript } from './postmanSandbox.js';
import { findEnvironmentByName, updateEnvironment } from '../../automation/index.js';
import { insertApiHistoryRecord } from '../repositories/cases.js';
import type { JsonValue } from '../../../ai/types.js';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const SEND_TIMEOUT_MS = 60_000;
const SCRIPT_TIMEOUT_MS = 4_000;

/** 客户端随发送请求带来的 Postman 原始脚本（JSON 字符串 { test, prerequest }）。 */
function parseScriptsPayload(raw: unknown): { test: string; prerequest: string } {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : ((raw || {}) as Record<string, unknown>);
    return { test: String((parsed as any).test || ''), prerequest: String((parsed as any).prerequest || '') };
  } catch {
    return { test: '', prerequest: '' };
  }
}

interface HeaderItem {
  key: string;
  value: string;
  enabled?: boolean;
}

function normalizeHeaders(headers: HeaderItem[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of Array.isArray(headers) ? headers : []) {
    const key = String(h?.key || '').trim();
    const value = String(h?.value ?? '');
    if (key && h?.enabled !== false) out[key] = value;
  }
  return out;
}

function decodeResponse(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch {
      return buf.toString('utf-8');
    }
  }
}

export interface ApiSendResult {
  status: number;
  body: Record<string, unknown>;
}

/** 代理发送请求（SSRF 风险由本地部署 + 审计控制）；发送前做环境变量插值，响应后执行断言判定。 */
export async function sendApiTestRequest(input: {
  projectId: number | null;
  method: unknown;
  url: unknown;
  headers: unknown;
  body: unknown;
  bodyType: unknown;
  saveHistory: unknown;
  caseId: unknown;
  name: unknown;
  environment: unknown;
  assertions: unknown;
  scripts: unknown;
  actorName: string;
}): Promise<ApiSendResult> {
  const projectId = input.projectId;
  const vars = await loadProjectVariables(asyncDb, projectId, input.environment as string | null | undefined);
  const rawUrl = String(input.url || '').trim();
  const finalUrl = rawUrl ? (() => { try { return resolveAutomationUrl(interpolate(rawUrl, vars), vars.BASE_URL); } catch { return rawUrl; } })() : '';
  if (!finalUrl || !/^https?:\/\//i.test(finalUrl)) {
    return { status: 400, body: { error: '请输入有效的 http/https 地址，或选择已配置基础地址的运行环境' } };
  }
  const m = String(input.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(m)) {
    return { status: 400, body: { error: `不支持的请求方法: ${m}` } };
  }
  logAudit(input.actorName, 'api_test_send', String(finalUrl).slice(0, 200), `${m} ${String(finalUrl).slice(0, 300)}`);
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEND_TIMEOUT_MS);
  try {
    let resolvedHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(normalizeHeaders(input.headers as HeaderItem[]))) {
      resolvedHeaders[key] = String(interpolate(value, vars));
    }

    // 预请求脚本:可读取变量、计算签名并增删改请求头(如 s-n/e-p)
    const caseScripts = parseScriptsPayload(input.scripts);
    const scriptRunLog: string[] = [];
    const scriptTests: Array<{ name: string; passed: boolean; error?: string }> = [];
    const pendingWrites: Record<string, string> = {};
    const pendingUnsets: string[] = [];
    let mergedVars = vars;
    if (caseScripts.prerequest.trim()) {
      const pre = await runPostmanScript(caseScripts.prerequest, {
        variables: vars,
        request: { name: String(input.name || ''), method: m, url: finalUrl, headers: Object.entries(resolvedHeaders).map(([key, value]) => ({ key, value })) },
      }, SCRIPT_TIMEOUT_MS);
      scriptRunLog.push(...pre.log);
      if (pre.error) scriptRunLog.push(`[error] 预请求脚本执行失败: ${pre.error}`);
      resolvedHeaders = Object.fromEntries(pre.requestHeaders.map((h) => [h.key, h.value]));
      mergedVars = { ...vars, ...pre.writes, ...pre.localVars };
      Object.assign(pendingWrites, pre.writes);
      for (const key of pre.unsets) if (!pendingUnsets.includes(key)) pendingUnsets.push(key);
      scriptTests.push(...pre.tests);
    }

    const init: RequestInit = { method: m, headers: resolvedHeaders, signal: ctrl.signal, redirect: 'follow' };
    if (m !== 'GET' && m !== 'HEAD') {
      const bodyType = String(input.bodyType || 'none');
      const body = input.body;
      if (bodyType === 'json' && body) {
        init.body = JSON.stringify(interpolate(typeof body === 'string' ? JSON.parse(body) : body, vars));
        if (!resolvedHeaders['Content-Type']) resolvedHeaders['Content-Type'] = 'application/json';
      } else if (bodyType === 'form' && body) {
        const form = new URLSearchParams();
        const pairs = Array.isArray(body) ? body : [];
        for (const p of pairs) {
          if (p?.key && p?.enabled !== false) form.append(String(interpolate(p.key, vars)), String(interpolate(p.value ?? '', vars)));
        }
        init.body = form.toString();
        if (!resolvedHeaders['Content-Type']) resolvedHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
      } else if (bodyType === 'multipart') {
        // form-data：文本字段直接插值，文件字段为前端编码的 base64（单文件上限 10MB）
        const form = new FormData();
        for (const f of Array.isArray(body) ? body : []) {
          if (f?.enabled === false) continue;
          const key = String(interpolate(String(f?.key || ''), vars));
          if (!key) continue;
          if (f?.type === 'file') {
            const buf = Buffer.from(String(f?.value || ''), 'base64');
            if (!buf.length) continue;
            if (buf.length > 10 * 1024 * 1024) {
              return { status: 400, body: { error: `文件 ${f?.file_name || key} 超过 10MB 限制` } };
            }
            form.append(key, new Blob([new Uint8Array(buf)], { type: 'application/octet-stream' }), String(f?.file_name || key));
          } else {
            form.append(key, String(interpolate(String(f?.value ?? ''), vars)));
          }
        }
        init.body = form;
      } else if (bodyType === 'text' && body) {
        init.body = String(interpolate(body as JsonValue, vars));
      } else if ((bodyType === 'xml' || bodyType === 'html') && body) {
        init.body = String(interpolate(body as JsonValue, vars));
        if (!resolvedHeaders['Content-Type']) resolvedHeaders['Content-Type'] = bodyType === 'xml' ? 'application/xml' : 'text/html';
      } else if (body) {
        init.body = String(interpolate(body as JsonValue, vars));
      }
    }
    const resp = await fetch(finalUrl, init);
    const arr = Buffer.from(await resp.arrayBuffer());
    const truncated = arr.length > MAX_RESPONSE_BYTES;
    const slice = truncated ? arr.subarray(0, MAX_RESPONSE_BYTES) : arr;
    const text = decodeResponse(slice);
    const respHeaders = [...resp.headers.entries()].map(([k, v]) => ({ key: k, value: v }));
    const duration = Date.now() - t0;

    let parsedBody: JsonValue = text;
    try { parsedBody = JSON.parse(text) as JsonValue; } catch { /* 非 JSON 响应按文本处理 */ }
    const assertionDetails = evaluateApiAssertions(input.assertions as any, { status: resp.status, text, body: parsedBody, duration_ms: duration, headers: respHeaders });
    const failedAssertions = assertionDetails.filter((item) => !item.passed);

    // 测试脚本:pm.test 结果与断言明细并行呈现;变量写入持久化到运行环境
    if (caseScripts.test.trim()) {
      const test = await runPostmanScript(caseScripts.test, {
        variables: mergedVars,
        response: { code: resp.status, status: resp.statusText, headers: respHeaders, bodyText: text, responseTime: duration },
        request: { name: String(input.name || ''), method: m, url: finalUrl, headers: Object.entries(resolvedHeaders).map(([key, value]) => ({ key, value })) },
      }, SCRIPT_TIMEOUT_MS);
      scriptRunLog.push(...test.log);
      if (test.error) scriptRunLog.push(`[error] 测试脚本执行失败: ${test.error}`);
      scriptTests.push(...test.tests);
      for (const [key, value] of Object.entries(test.writes)) {
        if (!pendingUnsets.includes(key)) pendingWrites[key] = value;
      }
      for (const key of test.unsets) {
        delete pendingWrites[key];
        if (!pendingUnsets.includes(key)) pendingUnsets.push(key);
      }
    }

    const failedScriptTests = scriptTests.filter((item) => !item.passed).length;
    const result = failedAssertions.length || failedScriptTests ? 'failed' : 'passed';

    let historyId: number | null = null;
    if (input.saveHistory) {
      historyId = await insertApiHistoryRecord({
        projectId,
        caseId: input.caseId ? Number(input.caseId) : null,
        name: String(input.name || '').slice(0, 100),
        method: m,
        url: String(finalUrl).slice(0, 2000),
        status: resp.status,
        durationMs: duration,
        responseSize: arr.length,
        responsePreview: text.slice(0, 2000),
        result,
        assertionSummary: failedAssertions.length ? failedAssertions.map((item) => item.message).join('；').slice(0, 1000) : null,
      });
    }

    // 预请求/测试脚本的变量写入持久化到所选运行环境(加密存储),跨请求形成「执行准备 → 登录」链
    if (projectId && input.environment && (Object.keys(pendingWrites).length || pendingUnsets.length)) {
      const row = await findEnvironmentByName(projectId, String(input.environment));
      const merged = decryptVariables(row?.variables || '');
      for (const [key, value] of Object.entries(pendingWrites)) merged[key] = value;
      for (const key of pendingUnsets) delete merged[key];
      if (row) {
        await updateEnvironment(row.id, {
          name: row.name,
          baseUrl: row.base_url,
          variables: encryptVariables(merged),
          updatedAt: now(),
        });
      }
    }

    return {
      status: 200,
      body: {
        ok: true,
        result,
        assertions: assertionDetails,
        script_tests: scriptTests,
        script_log: scriptRunLog.slice(0, 100),
        env_writes: Object.keys(pendingWrites),
        status: resp.status,
        status_text: resp.statusText,
        duration_ms: duration,
        size: arr.length,
        truncated,
        headers: respHeaders,
        body_text: text,
        history_id: historyId,
      },
    };
  } catch (e: any) {
    if (ctrl.signal.aborted) {
      return { status: 502, body: { error: `请求超时（超过 ${SEND_TIMEOUT_MS / 1000} 秒）`, result: 'error' } };
    }
    return { status: 502, body: { error: `请求失败: ${e.message}`, result: 'error' } };
  } finally {
    clearTimeout(timer);
  }
}
