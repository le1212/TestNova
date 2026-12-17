/**
 * 自动化场景执行引擎：以场景为中心，支持 steps（结构化步骤）/ script
 * （Playwright 脚本）/ api（接口流程 JSON）三格式，批量与单独执行共用同一条运行链。
 *
 * 继承自旧自动化引擎的企业级机制（迁移 083 重构时逐项保留）：
 * - 串行运行队列（maxPending 200，按 runId 去重，异常不拖垮队列，启动恢复收敛终态）
 * - 项目级并行 worker（1-4 路共享 cursor 抢任务）+ 运行级浏览器 holder（跨场景复用 Chromium）
 * - 场景级独立 BrowserContext（状态隔离）+ 项目默认登录态注入（session.save 机制保留）
 * - 看门狗（场景超时 ×2 且下限 120s）防脚本死循环拖死队列
 * - 重试 attempts（0-3，每次尝试落明细 + 失败留截图/trace 证据）
 * 退役（不再实现）：setup/teardown 三角色编排、exec_records/outcomes 回写链、遗留用例级配置回退。
 */
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { asyncDb, now, ATTACH_DIR } from '../../../db.js';
import * as automationRepo from '../repositories/scenarios.js';
import { createNotification, notifyFailureHandler } from '../../notifications/public.js';
import { createSerialQueue, EnqueueResult } from '../../../lib/serialQueue.js';
import {
  assertValue, checkAssertions, getPath, interpolate, json,
  loadProjectVariables, resolveAutomationUrl,
  type JsonRecord,
} from './automationShared.js';
import type { JsonValue } from '../../../ai/types.js';
import * as automationRuns from '../repositories/runs.js';
import { API_FLOW_MAX_LOG_LINES, API_FLOW_MAX_WAIT_MS, formatScenarioStep, normalizePlaywrightScript, type AutomationStep, type ApiFlowCondition, type ApiFlowStep, type ScenarioFormat, type ScenarioItemResult } from './scenarioSource.js';
import { ScenarioFailure, acquireBrowser, buildSessionApi, loadProjectStorageState, redactUrlQuery, saveScreenshotArtifacts, withWatchdog, watchdogMs } from './scenarioRuntime.js';
import { markRunInterrupted } from './runInterrupt.js';
export { checksumOf, normalizeScenarioSource, normalizePlaywrightScript, validateApiSource, formatScenarioStep, STEP_ACTIONS, type ScenarioFormat } from './scenarioSource.js';

type ScenarioRow = Pick<automationRepo.ScenarioRow, 'id' | 'project_id' | 'timeout_ms'>;
type RunItemRow = automationRuns.RunExecutionItemRow;
type RunRow = automationRuns.RunExecutionRow;

/** 看门狗与重试读到的执行配置（运行创建时已冻结进 run 行，场景行只补 timeout）。 */
type ExecConfig = {
  projectId: number;
  format: ScenarioFormat;
  source: string;
  environmentName: string;
  timeoutMs: number;
};


/** 场景级 UI 会话：浏览器来自运行级 holder（场景间复用），Context 场景独享（状态隔离），支持注入登录态。 */
async function openScenarioContext(holder: { browser: import('playwright').Browser | null }, projectId: number) {
  const browser = await acquireBrowser(holder);
  const storageState = loadProjectStorageState(projectId);
  const contextOptions = storageState
    ? { storageState: storageState as unknown as NonNullable<NonNullable<Parameters<import('playwright').Browser['newContext']>[0]>['storageState']> }
    : undefined;
  const context = await browser.newContext(contextOptions);
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  return { browser, context, tracingActive: true };
}

// —————————————————————————————— 三格式执行体 ——————————————————————————————

/** 在既有 BrowserContext 上执行 steps/script 两种 UI 格式，失败时自动留下截图证据。 */
async function runUiOnContext(config: ExecConfig, context: import('playwright').BrowserContext, artifacts: JsonRecord[]): Promise<{ log: string }> {
  const { expect } = await import('playwright/test');
  const page = await context.newPage();
  const vars = await loadProjectVariables(asyncDb, config.projectId, config.environmentName);
  const logs: string[] = [];
  try {
    if (config.format === 'script') {
      const normalized = normalizePlaywrightScript(config.source);
      if (normalized.error) throw new ScenarioFailure(normalized.error);
      const encoded = Buffer.from(normalized.source, 'utf8').toString('base64');
      const mod = await import(`data:text/javascript;base64,${encoded}`) as { default?: (page: unknown, options: { variables: JsonRecord; timeout_ms?: number; expect: unknown; session?: { save: (name: unknown) => Promise<unknown> } }) => Promise<void> };
      if (typeof mod.default !== 'function') throw new ScenarioFailure('Playwright 脚本必须导出 default async function');
      await mod.default(page, { variables: vars, timeout_ms: config.timeoutMs, expect, session: buildSessionApi(config.projectId, context) });
      return { log: 'Playwright 脚本执行完成' };
    }
    const steps = json<AutomationStep[]>(config.source, []);
    if (!steps.length) throw new ScenarioFailure('步骤定义为空');
    for (const [index, raw] of steps.entries()) {
      const interpolated = interpolate(raw as unknown as JsonValue, vars) as AutomationStep;
      const label = formatScenarioStep(raw, index);
      try {
        switch (interpolated.action) {
          case 'goto': await page.goto(resolveAutomationUrl(interpolated.value, vars.BASE_URL), { waitUntil: 'domcontentloaded', timeout: config.timeoutMs }); break;
          case 'click': await page.locator(String(interpolated.selector)).click({ timeout: config.timeoutMs }); break;
          case 'fill': await page.locator(String(interpolated.selector)).fill(String(interpolated.value ?? ''), { timeout: config.timeoutMs }); break;
          case 'select': await page.locator(String(interpolated.selector)).selectOption(String(interpolated.value), { timeout: config.timeoutMs }); break;
          case 'press': await page.locator(String(interpolated.selector)).press(String(interpolated.value || 'Enter'), { timeout: config.timeoutMs }); break;
          case 'hover': await page.locator(String(interpolated.selector)).hover({ timeout: config.timeoutMs }); break;
          case 'wait': await page.waitForTimeout(Math.min(Number(interpolated.value || 500), config.timeoutMs ?? 60_000)); break;
          case 'assert_text': { const text = await page.locator(String(interpolated.selector)).innerText({ timeout: config.timeoutMs }); if (!text.includes(String(interpolated.value))) throw new Error(`页面文本断言失败: ${interpolated.value}`); break; }
          case 'assert_exists': if (!(await page.locator(String(interpolated.selector)).count())) throw new Error(`元素不存在: ${interpolated.selector}`); break;
          case 'assert_not_exists': if (await page.locator(String(interpolated.selector)).count()) throw new Error(`元素应不存在但仍存在: ${interpolated.selector}`); break;
          case 'assert_url': if (!page.url().includes(String(interpolated.value))) throw new Error(`URL 断言失败: ${page.url()}`); break;
          case 'assert_title': if (!(await page.title()).includes(String(interpolated.value))) throw new Error(`页面标题断言失败: ${await page.title()}`); break;
          case 'screenshot': await saveScreenshotArtifacts(page, artifacts); break;
          default: throw new Error(`不支持的 UI 步骤: ${interpolated.action}`);
        }
      } catch (error: unknown) {
        // 整段 URL/路径先抹成语义词，残余查询串统一复用 redactUrlQuery（查询值可能携带凭据，不落日志）
        const reason = redactUrlQuery(String(error instanceof Error ? error.message : error || '执行失败')
          .replace(/https?:\/\/[^\s，。；;]+/gi, '目标页面')
          .replace(/\/\/[^\s，。；;]+/g, '目标元素'));
        throw new ScenarioFailure(`第 ${index + 1} 步「${label}」失败：${reason}`);
      }
      logs.push(`${index + 1}. ${label}`);
    }
    return { log: logs.join('\n') };
  } catch (error) {
    // 失败留证据：必须 await 写盘完成，否则与 finally 的 page.close() 竞态会产出空图；截图失败不得掩盖主失败
    try { await saveScreenshotArtifacts(page, artifacts); } catch { /* retain primary failure */ }
    if (error instanceof ScenarioFailure) throw error;
    throw new ScenarioFailure(error instanceof Error ? error.message : String(error));
  } finally { await page.close(); }
}

/** 日志脱敏：URL 查询参数值一律不落库（环境变量插值可能携带凭据，key 保留便于定位）。 */
function evalFlowCondition(condition: ApiFlowCondition | undefined, vars: JsonRecord): boolean {
  if (!condition) return true;
  const leftRaw = String(condition.left ?? '');
  // exists 语义修正：interpolate 把缺失变量替换为空串（通用语义），直接走 assertValue 会让
  // 「{{token}} 存在」在 token 缺失时恒成立。左值为单个 {{var}} 时按原始变量表判定（未定义/空=不存在）。
  if ((condition.operator || 'equals') === 'exists') {
    const varMatch = /^\{\{\s*([\w.-]+)\s*\}\}$/.exec(leftRaw.trim());
    if (varMatch) {
      const value = vars[varMatch[1]];
      return value !== undefined && value !== null && value !== '';
    }
  }
  const left = interpolate((condition.left ?? '') as JsonValue, vars);
  const right = interpolate((condition.right ?? '') as JsonValue, vars);
  try {
    assertValue(left, { operator: condition.operator || 'equals', value: right });
    return true;
  } catch {
    return false;
  }
}

/** 单次请求执行：headers/body 插值、fetch、断言、提取；返回摘要供日志拼装。 */
async function runFlowRequest(
  step: ApiFlowStep, vars: JsonRecord,
): Promise<{ summary: string }> {
  const headers: Record<string, string> = {};
  const headerRows = Array.isArray(step.headers) ? step.headers : json<unknown>(step.headers, []);
  if (Array.isArray(headerRows)) for (const row of headerRows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const header = row as Record<string, unknown>;
    if (typeof header.key === 'string' && header.enabled !== false) headers[header.key] = String(interpolate((header.value ?? '') as JsonValue, vars));
  }
  const method = String(step.method || 'GET').toUpperCase();
  const init: RequestInit = { method, headers, redirect: 'follow' };
  const url = resolveAutomationUrl(interpolate(String(step.url || ''), vars), vars.BASE_URL);
  if (!['GET', 'HEAD'].includes(method) && step.body) {
    const bodyType = String(step.body_type || 'none');
    if (bodyType === 'json') {
      init.body = JSON.stringify(interpolate(typeof step.body === 'string' ? json(step.body, step.body as JsonValue) : step.body as JsonValue, vars));
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    } else if (bodyType === 'form') {
      const pairs = Array.isArray(step.body) ? step.body : json<unknown[]>(String(step.body), []);
      const form = new URLSearchParams();
      for (const p of pairs as Array<Record<string, unknown>>) {
        if (p?.key && p?.enabled !== false) form.append(String(interpolate(String(p.key), vars)), String(interpolate(String(p.value ?? ''), vars)));
      }
      init.body = form.toString();
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (bodyType === 'multipart') {
      const form = new FormData();
      for (const f of (Array.isArray(step.body) ? step.body : json<unknown[]>(String(step.body), [])) as Array<Record<string, unknown>>) {
        if (f?.enabled === false) continue;
        const key = String(interpolate(String(f?.key || ''), vars));
        if (!key) continue;
        if (f?.type === 'file') {
          const buf = Buffer.from(String(f?.value || ''), 'base64');
          if (buf.length) form.append(key, new Blob([new Uint8Array(buf)], { type: 'application/octet-stream' }), String(f?.file_name || key));
        } else {
          form.append(key, String(interpolate(String(f?.value ?? ''), vars)));
        }
      }
      init.body = form;
    } else {
      init.body = String(interpolate(step.body as JsonValue, vars));
      if (bodyType === 'xml' && !headers['Content-Type']) headers['Content-Type'] = 'application/xml';
      if (bodyType === 'html' && !headers['Content-Type']) headers['Content-Type'] = 'text/html';
    }
  }
  const started = Date.now();
  const resp = await fetch(String(url), init);
  const text = await resp.text();
  const responseHeaders = [...resp.headers.entries()].map(([key, value]) => ({ key, value }));
  const response: { status: number; text: string; body: JsonValue; duration_ms: number; headers?: Array<{ key: string; value: string }> } = {
    status: resp.status, text, body: json(text, text), duration_ms: Date.now() - started, headers: responseHeaders,
  };
  try { checkAssertions(step.assertions || [], response, vars); }
  catch (error) { throw new ScenarioFailure(error instanceof Error ? error.message : String(error)); }
  for (const extract of step.extracts || []) {
    const key = String(extract.key || '').trim();
    if (key) vars[key] = getPath(response.body, String(extract.path || ''));
  }
  return { summary: `${step.name || `${method} ${redactUrlQuery(url)}`}：${response.status} ${response.duration_ms}ms` };
}

/** 接口流程树执行（对标 MeterSphere 场景步骤树）：request/loop/condition/wait 递归执行，日志按层级缩进。 */
async function runApiFlow(config: ExecConfig): Promise<{ log: string }> {
  const flow = json<{ steps?: ApiFlowStep[] }>(config.source, {});
  const steps = Array.isArray(flow.steps) ? flow.steps : [];
  if (!steps.length) throw new ScenarioFailure('接口流程步骤为空');
  const vars = await loadProjectVariables(asyncDb, config.projectId, config.environmentName);
  const logs: string[] = [];
  const pushLog = (depth: number, text: string) => {
    if (logs.length >= API_FLOW_MAX_LOG_LINES) {
      if (logs.length === API_FLOW_MAX_LOG_LINES) logs.push('…（日志超出上限，已截断）');
      return;
    }
    logs.push(`${'  '.repeat(depth)}${text}`);
  };

  const runNode = async (node: ApiFlowStep, depth: number, label: string): Promise<void> => {
    if (node.enabled === false) {
      pushLog(depth, `⊘ ${label}（已停用，跳过）`);
      return;
    }
    const type = String(node.type || 'request');
    if (type === 'wait') {
      const ms = Math.min(Math.max(Number(node.ms ?? 0), 0), API_FLOW_MAX_WAIT_MS);
      pushLog(depth, `${label}：等待 ${ms}ms`);
      if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
      return;
    }
    if (type === 'condition') {
      const hit = evalFlowCondition(node.condition, vars);
      pushLog(depth, `${label}：条件${hit ? '成立' : '不成立'}${hit ? '' : '，跳过子步骤'}`);
      if (!hit) return;
      for (let index = 0; index < (node.children || []).length; index += 1) {
        await runGuarded(node.children![index], depth + 1, `第 ${index + 1} 步`);
      }
      return;
    }
    if (type === 'loop') {
      const loop = node.loop || {};
      const mode = String(loop.mode || 'count');
      const maxCount = Math.min(Math.max(Number(loop.max_count ?? 1000), 1), 1000);
      const children = node.children || [];
      if (mode === 'count') {
        const count = Math.min(Math.max(Number(loop.count ?? 1), 1), maxCount);
        for (let round = 1; round <= count; round += 1) {
          pushLog(depth, `${label}：第 ${round}/${count} 次`);
          for (let index = 0; index < children.length; index += 1) {
            await runGuarded(children[index], depth + 1, `第 ${index + 1} 步`);
          }
        }
        return;
      }
      if (mode === 'while') {
        for (let round = 1; round <= maxCount; round += 1) {
          if (!evalFlowCondition(loop.condition, vars)) {
            pushLog(depth, `${label}：条件不成立，退出循环（共执行 ${round - 1} 轮）`);
            return;
          }
          pushLog(depth, `${label}：第 ${round} 轮（条件成立）`);
          for (let index = 0; index < children.length; index += 1) {
            await runGuarded(children[index], depth + 1, `第 ${index + 1} 步`);
          }
        }
        pushLog(depth, `${label}：达到轮次上限（${maxCount}），强制退出`);
        return;
      }
      // forEach：遍历 JSON 数组变量，元素注入 item_var（默认 item）、轮次注入 __index
      const listVar = String(loop.list_var || '').trim();
      const list = vars[listVar];
      if (!Array.isArray(list)) {
        pushLog(depth, `${label}：列表变量 ${listVar || '(空)'} 不是数组，跳过`);
        return;
      }
      const itemVar = String(loop.item_var || 'item').trim() || 'item';
      const bounded = list.slice(0, maxCount);
      for (let index = 0; index < bounded.length; index += 1) {
        const item = bounded[index];
        vars[itemVar] = item;
        vars.__index = index + 1;
        // 对象元素展平注入 {{item.字段}}（MeterSphere 式主用例：遍历列表取元素字段）；
        // interpolate 只做扁平键匹配，不展平的话 {{item.orderId}} 会替换为空串
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          for (const [field, value] of Object.entries(item as Record<string, unknown>)) {
            vars[`${itemVar}.${field}`] = value as JsonValue;
          }
        }
        pushLog(depth, `${label}：遍历 {{${itemVar}}} 第 ${index + 1}/${bounded.length} 项`);
        for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
          await runGuarded(children[childIndex], depth + 1, `第 ${childIndex + 1} 步`);
        }
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          for (const field of Object.keys(item as Record<string, unknown>)) {
            delete vars[`${itemVar}.${field}`];
          }
        }
      }
      delete vars[itemVar];
      delete vars.__index;
      return;
    }
    // request
    const result = await runFlowRequest(node, vars);
    pushLog(depth, result.summary);
  };

  /** on_error 语义：stop（默认）失败即抛；continue 记失败日志后继续。 */
  const runGuarded = async (node: ApiFlowStep, depth: number, label: string): Promise<void> => {
    try {
      await runNode(node, depth, label);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if ((node.on_error || 'stop') === 'continue') {
        pushLog(depth, `⚠ ${label} 失败（继续执行）：${reason}`);
        return;
      }
      throw new ScenarioFailure(`${label}「${reason}」`);
    }
  };

  for (let index = 0; index < steps.length; index += 1) {
    await runGuarded(steps[index], 0, `第 ${index + 1} 步`);
  }
  return { log: logs.join('\n') || '' };
}

// —————————————————————————————— 运行队列 ——————————————————————————————

/** 待处理上限：入队只发生在运行创建，正常远低于该值，上限用于兜底杜绝无界堆积。 */
const MAX_PENDING_RUNS = 200;

/** 运行队列：单飞消费，按运行 id 去重；任务异常落为「中断」终态不拖垮队列。 */
const runQueue = createSerialQueue<number>({
  run: executeQueuedRun,
  maxPending: MAX_PENDING_RUNS,
  onTaskError: (runId, error) => {
    console.error(`[automation] 场景运行 ${runId} 异常中断`, error);
    markRunInterrupted(runId, `运行异常中断：${error instanceof Error ? error.message : String(error)}`);
  },
  onOverflow: (runId) => {
    console.warn(`[automation] 待处理运行已达 ${MAX_PENDING_RUNS} 个，拒绝入队 ${runId}`);
    markRunInterrupted(runId, '自动化运行排队超出上限，已取消，可重新触发');
  },
});

/** 入队一次运行并返回入队结果；rejected 时调用方必须如实回绝（409），不得答复「已排队」。 */
export function enqueueScenarioRun(runId: number): EnqueueResult {
  const result = runQueue.enqueue(runId);
  if (result === 'duplicate') console.warn(`[automation] 场景运行 ${runId} 已在队列中，忽略重复入队`);
  return result;
}

/** 内存队列不跨重启：启动时把遗留的 queued/running 落为 failed 终态，避免前端轮询卡死。 */
export async function recoverInterruptedScenarioRuns(): Promise<number> {
  const stale = await automationRuns.listActiveRunIds();
  if (!stale.length) return 0;
  await asyncDb.tx(async () => {
    for (const run of stale) await markRunInterrupted(run.id, '服务重启导致任务中断，可重跑');
  });
  return stale.length;
}

/** 运行完成写站内通知（发起人可见），automation_run_id 深链跳转运行中心详情。 */
async function notifyRunFinished(runId: number): Promise<void> {
  const run = await automationRuns.findRunNotificationSummary(runId);
  if (!run?.created_by_user_id) return;
  const ok = run.passed_count === run.total_count;
  const detail = `共 ${run.total_count} 个场景，通过 ${run.passed_count}，失败 ${run.failed_count}，错误 ${run.error_count}`;
  // 运行完成通知走异步旁路：失败不影响运行结果落库，只告警
  void createNotification({
    userId: run.created_by_user_id,
    projectId: run.project_id,
    automationRunId: runId,
    type: 'automation_run',
    title: ok ? '自动化运行完成' : '自动化运行未全部通过',
    content: `自动化运行 #${runId} ${ok ? '已全部通过' : '存在未通过项'}：${detail}，点击查看运行详情`,
  }).catch(notifyFailureHandler('自动化运行完成通知'));
}

/** 执行一个排队中的场景运行：并行 worker 抢 items，浏览器归运行级 holder，最终计数以落库结果为准。 */
async function executeQueuedRun(runId: number): Promise<void> {
  const run = await automationRuns.findRunForExecution(runId);
  if (!run || run.status === 'cancelled') return;
  await automationRuns.markRunRunning(runId, now());
  const items = await automationRuns.listRunExecutionItems(runId);
  const holder: { browser: import('playwright').Browser | null } = { browser: null };
  try {
    const parallelWorkers = Math.max(1, Math.min(4, Number((await automationRepo.findProjectAutomationSettings(run.project_id))?.parallel_workers ?? 1)));
    const workerCount = Math.min(parallelWorkers, items.length);
    const cursor = { index: 0 };
    const worker = async () => {
      while (true) {
        const current = await automationRuns.findRunStatus(runId);
        if (current?.status === 'cancelled') return;
        const index = cursor.index++;
        if (index >= items.length) return;
        const item = items[index];
        const itemResult = await executeItem(run, item, holder);
        if (!run.continue_on_failure && itemResult !== 'passed') {
          await automationRuns.skipQueuedRunItems(runId, now());
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    // 计数以落库结果为准（并行/重试/跳过后本地计数不再可靠）
    const counts = await automationRuns.countRunItemResults(runId);
    // 条件更新即终态守卫：用户取消端点已把状态落为 cancelled 时 changes=0，不得覆盖也不发通知
    const settled = await automationRuns.settleRun({
      runId,
      status: counts.failed || counts.errors ? 'failed' : 'completed',
      passedCount: counts.passed,
      failedCount: counts.failed,
      errorCount: counts.errors,
      finishedAt: now(),
    });
    if (settled) notifyRunFinished(runId);
  } finally {
    if (holder.browser) {
      try {
        await holder.browser.close();
      } catch (error) {
        console.error(`[automation] 场景运行 ${runId} 浏览器关闭失败`, error);
      }
    }
  }
}

/** 保存一次尝试的证据附件（截图/trace），登记到 automation_scenario_artifacts。 */
async function saveAttemptArtifacts(attemptId: number, artifacts: JsonRecord[]): Promise<void> {
  for (const artifact of artifacts) {
    const kind = String(artifact.kind || '') === 'trace' ? 'trace' : 'screenshot';
    const storedName = String(artifact.stored_name || '').trim();
    if (!storedName) continue;
    await automationRuns.insertScenarioArtifact({
      attemptId,
      kind,
      storedName,
      filename: String(artifact.name || storedName),
      mime: String(artifact.mime || (kind === 'trace' ? 'application/zip' : 'image/png')),
    });
  }
}

/** 执行单个场景项：重试循环 + 看门狗 + UI 会话管理 + 结果与尝试明细落库。 */
async function executeItem(run: RunRow, item: RunItemRow, browserHolder: { browser: import('playwright').Browser | null }): Promise<ScenarioItemResult> {
  const scenario = item.scenario_id
    ? await automationRepo.findScenarioById(item.scenario_id)
    : undefined;
  const config: ExecConfig = {
    projectId: scenario?.project_id ?? run.project_id,
    format: item.format,
    source: item.source_snapshot,
    environmentName: run.environment_name,
    timeoutMs: scenario?.timeout_ms || 60000,
  };
  await automationRuns.markRunItemRunning(item.id, now());
  const retryCount = Number((await automationRepo.findProjectAutomationSettings(config.projectId))?.retry_count ?? 1);
  for (let attemptNo = 1; attemptNo <= retryCount + 1; attemptNo++) {
    const attemptId = await automationRuns.insertScenarioAttempt({ runItemId: item.id, attemptNo, startedAt: now() });
    const started = Date.now();
    const artifacts: JsonRecord[] = [];
    // UI 会话放进显式容器：闭包内赋值后 TS 无法跨 try/catch 收窄，容器对象让 finally 稳定读到引用
    const ui: { session: Awaited<ReturnType<typeof openScenarioContext>> | null } = { session: null };
    try {
      if (!config.source.trim()) throw new ScenarioFailure('场景暂无可执行内容');
      const isUi = config.format === 'steps' || config.format === 'script';
      const label = config.format === 'api' ? '接口流程' : config.format === 'steps' ? '步骤执行' : 'UI 脚本';
      const output = await withWatchdog(
        (async () => {
          if (!isUi) return runApiFlow(config);
          ui.session = await openScenarioContext(browserHolder, config.projectId);
          return runUiOnContext(config, ui.session.context, artifacts);
        })(),
        watchdogMs(config.timeoutMs),
        label,
      );
      const durationMs = Date.now() - started;
      if (ui.session?.tracingActive) {
        try { await ui.session.context.tracing.stop(); ui.session.tracingActive = false; } catch { /* ignore */ }
      }
      await saveAttemptArtifacts(attemptId, artifacts);
      await automationRuns.completeScenarioAttempt({ attemptId, durationMs, logText: output.log, finishedAt: now() });
      await automationRuns.completeRunItem({ itemId: item.id, durationMs, logText: output.log, artifacts: JSON.stringify(artifacts), finishedAt: now() });
      return 'passed';
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const durationMs = Date.now() - started;
      // 失败留 trace 证据（与截图同存 attempt 级附件）；错误分类与旧引擎一致：业务失败=failed，基础设施错误=error
      const completed = error instanceof ScenarioFailure;
      const session = ui.session;
      if (session?.tracingActive) {
        try {
          const traceName = `automation_${Date.now()}_${randomUUID().slice(0, 8)}.zip`;
          await session.context.tracing.stop({ path: join(ATTACH_DIR, traceName) });
          session.tracingActive = false;
          artifacts.push({ stored_name: traceName, name: traceName, kind: 'trace', mime: 'application/zip' });
        } catch { /* retain primary failure */ }
      }
      await saveAttemptArtifacts(attemptId, artifacts);
      await automationRuns.failScenarioAttempt({
        attemptId,
        status: completed ? 'completed' : 'error',
        result: completed ? 'failed' : null,
        durationMs,
        errorMessage: message,
        logText: message,
        finishedAt: now(),
      });
      if (attemptNo <= retryCount) continue;
      await automationRuns.failRunItem({
        itemId: item.id,
        status: completed ? 'completed' : 'error',
        result: completed ? 'failed' : null,
        durationMs,
        errorMessage: message,
        artifacts: JSON.stringify(artifacts),
        finishedAt: now(),
      });
      return completed ? 'failed' : 'error';
    } finally {
      const session = ui.session;
      if (session) {
        if (session.tracingActive) {
          try { await session.context.tracing.stop(); session.tracingActive = false; } catch { /* ignore */ }
        }
        // 浏览器归运行级 holder 所有（跨场景复用），这里只关闭场景级 Context 保证状态隔离
        await session.context.close();
      }
    }
  }
  return 'error';
}

// —————————————————————————————— 试运行（不入库） ——————————————————————————————

/** 场景试运行：以给定源码单次执行，不写任何运行事实，用于编辑器即时反馈（日志+截图）。 */
export async function runScenarioPreview(options: {
  project_id: number;
  format: ScenarioFormat;
  source: string;
  environment?: string;
  timeout_ms?: number;
}): Promise<{ result: ScenarioItemResult; log: string; artifacts: JsonRecord[]; duration_ms: number }> {
  const config: ExecConfig = {
    projectId: options.project_id,
    format: options.format,
    source: options.source,
    environmentName: String(options.environment || ''),
    timeoutMs: Math.max(1000, Math.min(Number(options.timeout_ms || 60000), 10 * 60_000)),
  };
  const started = Date.now();
  const { chromium } = await import('playwright');
  const needBrowser = config.format === 'steps' || config.format === 'script';
  const browser = needBrowser ? await chromium.launch({ headless: true }) : null;
  const artifacts: JsonRecord[] = [];
  try {
    const output = await withWatchdog(
      needBrowser && browser
        ? (async () => {
          const storageState = loadProjectStorageState(config.projectId);
          const context = storageState ? await browser.newContext({ storageState: storageState as unknown as NonNullable<NonNullable<Parameters<typeof browser.newContext>[0]>['storageState']> }) : await browser.newContext();
          try {
            const result = await runUiOnContext(config, context, artifacts);
            return { log: result.log };
          } finally {
            // 预览路径自管浏览器（不注入 session.save：试运行不应悄悄改写项目登录态资产）
            await context.close();
          }
        })()
        : runApiFlow(config),
      watchdogMs(config.timeoutMs),
      config.format === 'api' ? '接口流程' : 'UI 场景',
    );
    return { result: 'passed', log: output.log, artifacts, duration_ms: Date.now() - started };
  } catch (error) {
    return {
      result: 'failed',
      log: error instanceof ScenarioFailure ? error.message : error instanceof Error ? error.message : String(error),
      artifacts,
      duration_ms: Date.now() - started,
    };
  } finally {
    if (browser) {
      try { await browser.close(); } catch { /* preview cleanup */ }
    }
  }
}
