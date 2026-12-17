/**
 * 性能测试执行器（k6 引擎，对标 Grafana k6 官方运行模型）。
 *
 * 运行链路：场景脚本 + options_json → 注入 options 头的临时脚本 →
 * `k6 run --summary-export=... --out json=... script.js` 子进程 →
 * summary JSON 落库 + NDJSON 采样为时间序列 → 终态与通知。
 *
 * 合规与实现边界：
 * - k6 为外部二进制（server/bin/k6/k6.exe 优先，其次 PATH），纯子进程调用，
 *   无源码/库链接，不传染 AGPL-3.0。
 * - 子进程模式复用 ai/tools.ts 既有封装惯例（taskkill 树杀、GBK 解码兜底）。
 * - 并发经 serialQueue 限 2 路；生命周期（abort/心跳/stale 收敛）对齐 extractionTasks。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSerialQueue } from '../lib/serialQueue.js';
import { DATA_DIR, WORKSPACE_DIR } from '../db/connection.js';
import type { AsyncQueryable } from '../db/async.js';
import { asyncDb, now } from '../db/index.js';
import { createNotification } from '../modules/notifications/public.js';
import {
  findRunById,
  findScenarioById,
  listStaleRunningRunIds,
  settleRunningRun,
  updateRunHeartbeat,
} from '../repositories/performance.js';

/** k6 NDJSON 单行结构（官方 --out json 输出：type=Point 行携带指标名与采样值）。 */
interface K6Point {
  type: string;
  metric: string;
  data: { value: number; time?: string };
}

export interface PerformanceOptions {
  vus?: number;
  duration?: string;
  stages?: Array<{ duration: string; target: number }>;
  thresholds?: Record<string, string[]>;
}

export interface PerformanceRunRow {
  id: number;
  scenario_id: number | null;
  project_id: number;
  status: 'running' | 'passed' | 'failed' | 'canceled' | 'error';
  exit_code: number | null;
  duration_ms: number | null;
  summary_json: string;
  series_json: string;
  thresholds_ok: number | null;
  error: string | null;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
}

const PERFORMANCE_DIR = join(WORKSPACE_DIR, 'performance');
/** 全局并发上限：压测占用本机资源重，串行队列限 2 路防资源挤兑。 */
const MAX_CONCURRENT_RUNS = 2;
/** 看门狗：超时 ×2 与 120s 取大者（对齐 scenarioRunner 惯例），到点杀进程树。 */
const MIN_WATCHDOG_MS = 120_000;

const runningRuns = new Map<number, AbortController>();

export function performanceDir(): string {
  mkdirSync(PERFORMANCE_DIR, { recursive: true });
  return PERFORMANCE_DIR;
}

/** 解析 k6 可执行文件：server/bin/k6/k6.exe 优先，其次 PATH；缺失返回 null（前端空态引导）。 */
export function resolveK6(): string | null {
  const bundled = join(DATA_DIR, '..', 'bin', 'k6', process.platform === 'win32' ? 'k6.exe' : 'k6');
  if (existsSync(bundled)) return bundled;
  const probe = spawnSync(process.platform === 'win32' ? 'k6.exe' : 'k6', ['version'], { windowsHide: true, timeout: 5000 });
  return probe.status === 0 ? (process.platform === 'win32' ? 'k6.exe' : 'k6') : null;
}

/** 解析 options_json（解析失败抛错，调用方在启动前校验拒绝）。 */
export function parsePerformanceOptions(raw: string): PerformanceOptions {
  const parsed = JSON.parse(raw || '{}') as PerformanceOptions;
  if (typeof parsed !== 'object' || parsed === null) throw new Error('压力配置必须是 JSON 对象');
  return parsed;
}

/**
 * 脚本约束：脚本体禁止声明 export const options（压力配置由 options_json 注入，
 * 双重声明会导致 k6 直接报错）。校验返回错误消息，null 表示通过。
 */
export function validateScriptOptionsConflict(script: string): string | null {
  if (/export\s+const\s+options\b/.test(script)) {
    return '脚本中禁止声明 export const options：压力配置请在「压力配置」表单中设置，由系统统一注入';
  }
  return null;
}

/** 组装注入 options 的完整脚本：k6 官方 options 即可含 vus/duration/stages/thresholds。 */
export function composeScript(script: string, options: PerformanceOptions): string {
  const header = `export const options = ${JSON.stringify(options, null, 2)};\n`;
  return header + script;
}

/** 从 k6 summary 提取阈值判定结果：全部达标 true、存在未达标 false、未定义阈值 null。 */
export function parseThresholdsOk(summary: Record<string, unknown> | null): boolean | null {
  const metrics = summary?.metrics as Record<string, { thresholds?: Record<string, { ok?: boolean }> } & Record<string, unknown>> | undefined;
  if (!metrics) return null;
  const oks: boolean[] = [];
  for (const metric of Object.values(metrics)) {
    // k6 多形态兼容：v1 entry={ok:boolean}；v2.4+ entry 直接是 boolean（结果值），且统计值平铺在 metric 本体
    const thresholdMap = metric?.thresholds ?? (metric?.values as Record<string, { ok?: boolean }> | undefined)?.thresholds;
    if (!thresholdMap) continue;
    for (const entry of Object.values(thresholdMap)) {
      if (typeof entry === 'boolean') { oks.push(entry); continue; }
      if (typeof entry?.ok === 'boolean') oks.push(entry.ok);
    }
  }
  return oks.length ? oks.every(Boolean) : null;
}

/**
 * NDJSON 时间序列采样：按指标分桶取均值，每指标最多 200 个时间桶（首尾保留，防曲线失真）。
 * 返回 [{metric, points:[{t, v}]}]，供前端 TrendAreaChart 直接消费。
 */
export function sampleNdjsonSeries(raw: string, maxBuckets = 200): Array<{ metric: string; points: Array<{ t: number; v: number }> }> {
  const byMetric = new Map<string, Array<{ t: number; v: number }>>();
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let point: K6Point;
    try {
      point = JSON.parse(trimmed) as K6Point;
    } catch {
      continue;
    }
    if (point.type !== 'Point' || typeof point.data?.value !== 'number' || typeof point.metric !== 'string') continue;
    const bucket = byMetric.get(point.metric) ?? [];
    bucket.push({ t: point.data.time ? Date.parse(point.data.time) : 0, v: point.data.value });
    byMetric.set(point.metric, bucket);
  }
  const series: Array<{ metric: string; points: Array<{ t: number; v: number }> }> = [];
  for (const [metric, points] of byMetric) {
    points.sort((a, b) => a.t - b.t);
    if (points.length <= maxBuckets) {
      series.push({ metric, points });
      continue;
    }
    const sampled: Array<{ t: number; v: number }> = [];
    const bucketSize = Math.ceil(points.length / maxBuckets);
    for (let start = 0; start < points.length; start += bucketSize) {
      const slice = points.slice(start, start + bucketSize);
      sampled.push({
        t: Math.round(slice.reduce((sum, p) => sum + p.t, 0) / slice.length),
        v: slice.reduce((sum, p) => sum + p.v, 0) / slice.length,
      });
    }
    series.push({ metric, points: sampled });
  }
  return series;
}

interface ExecOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  killed: boolean;
}

/** 子进程执行：直执 k6.exe（不走 cmd /c，规避引号剥离问题，对齐 tools.ts runFile 惯例）。 */
function execK6(k6Path: string, scriptPath: string, summaryPath: string, ndjsonPath: string, watchdogMs: number, signal: AbortSignal): Promise<ExecOutcome> {
  return new Promise((resolve) => {
    const child = spawn(k6Path, ['run', '--summary-export=' + summaryPath, '--out', 'json=' + ndjsonPath, scriptPath], {
      cwd: performanceDir(),
      windowsHide: true,
      env: process.env,
    });
    let killed = false;
    const killTree = () => {
      if (killed) return;
      killed = true;
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      } else {
        child.kill('SIGKILL');
      }
    };
    const watchdog = setTimeout(killTree, watchdogMs);
    const onAbort = () => killTree();
    signal.addEventListener('abort', onAbort, { once: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.on('close', (code) => {
      clearTimeout(watchdog);
      signal.removeEventListener('abort', onAbort);
      resolve({ exitCode: code, stdout, stderr, killed });
    });
    child.on('error', (error) => {
      clearTimeout(watchdog);
      signal.removeEventListener('abort', onAbort);
      resolve({ exitCode: null, stdout, stderr: stderr + String(error), killed });
    });
  });
}

/** 启动一次压测：终态由 executor 收敛；k6 缺失按 error 态落库并通知。 */
export function launchPerformanceRun(runRow: PerformanceRunRow, script: string, optionsRaw: string, database: AsyncQueryable = asyncDb): void {
  const ctrl = new AbortController();
  runningRuns.set(runRow.id, ctrl);
  const release = () => { runningRuns.delete(runRow.id); };
  // 心跳在真正开始执行时创建（排队中不应续期）；溢出拒绝从未执行，因此不产生 interval。
  queue.enqueue({
    runId: runRow.id,
    execute: () => executeRun(runRow, script, optionsRaw, ctrl, database),
    onError: (error) => {
      // executeRun 的 finally 已释放；入队被拒（从未执行）走这里，必须同样释放 AbortController 句柄。
      release();
      void settleRun(runRow.id, 'error', { error: String(error) }, database);
    },
  });
}

interface QueueTask {
  runId: number;
  execute: () => Promise<void>;
  onError: (error: unknown) => void;
}

const queue = createSerialQueue<QueueTask>({
  run: (task) => task.execute(),
  onTaskError: (task, error) => task.onError(error),
  maxPending: MAX_CONCURRENT_RUNS,
  onOverflow: (task) => task.onError(new Error('压测任务排队已满（上限 2 路），请稍后重试')),
});

async function executeRun(runRow: PerformanceRunRow, script: string, optionsRaw: string, ctrl: AbortController, database: AsyncQueryable): Promise<void> {
  const runId = runRow.id;
  const t0 = Date.now();
  const heartbeat = setInterval(() => {
    void updateRunHeartbeat(runId, now(), database);
  }, 60_000);
  let scriptPath: string | null = null;
  let summaryPath: string | null = null;
  let ndjsonPath: string | null = null;
  try {
    // 排队期间被取消：AbortSignal 已触发时不能再挂监听（不会补发），直接收敛为已取消。
    if (ctrl.signal.aborted) {
      await settleRun(runId, 'canceled', { durationMs: 0 }, database);
      return;
    }
    const k6Path = resolveK6();
    if (!k6Path) {
      await settleRun(runId, 'error', { error: '未检测到 k6 引擎：请安装后重试（winget install k6 或下载 MSI），并把 k6.exe 放入 server/bin/k6/ 或 PATH' }, database);
      return;
    }
    let options: PerformanceOptions;
    try {
      options = parsePerformanceOptions(optionsRaw);
    } catch (error) {
      await settleRun(runId, 'error', { error: `压力配置解析失败：${String(error)}` }, database);
      return;
    }
    const conflict = validateScriptOptionsConflict(script);
    if (conflict) {
      await settleRun(runId, 'error', { error: conflict }, database);
      return;
    }
    const dir = performanceDir();
    scriptPath = join(dir, `run-${runId}.js`);
    summaryPath = join(dir, `run-${runId}.summary.json`);
    ndjsonPath = join(dir, `run-${runId}.ndjson`);
    writeFileSync(scriptPath, composeScript(script, options), 'utf8');
    const watchdogMs = Math.max(MIN_WATCHDOG_MS, watchdogBudgetMs(options) * 2);
    const outcome = await execK6(k6Path, scriptPath, summaryPath, ndjsonPath, watchdogMs, ctrl.signal);
    const durationMs = Date.now() - t0;
    if (outcome.killed && ctrl.signal.aborted) {
      await settleRun(runId, 'canceled', { durationMs }, database);
      return;
    }
    if (outcome.exitCode === null) {
      await settleRun(runId, 'error', { durationMs, error: 'k6 进程启动失败：' + outcome.stderr.slice(-2000) }, database);
      return;
    }
    let summary: Record<string, unknown> = {};
    try {
      summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as Record<string, unknown>;
    } catch {
      // summary 缺失但退出码为 0 的极端场景：按 error 处理，不给前端空指标卡
      await settleRun(runId, 'error', { durationMs, error: 'k6 汇总输出缺失或损坏' }, database);
      return;
    }
    let series: Array<{ metric: string; points: Array<{ t: number; v: number }> }> = [];
    try {
      series = sampleNdjsonSeries(readFileSync(ndjsonPath, 'utf8'));
    } catch {
      series = [];
    }
    // 阈值判定依据 k6 官方退出码语义（官方文档核实）：exit 99 = thresholds broken，
    // exit 0 = 全部达标。summary 的 thresholds 字段在 v2.4 的 --summary-export 中恒为
    // false（已知输出问题，实测确认），只做留档不参与判定。
    const K6_EXIT_THRESHOLD_BROKEN = 99;
    const thresholdsOk = outcome.exitCode === 0 ? true : (outcome.exitCode === K6_EXIT_THRESHOLD_BROKEN ? false : null);
    const status = outcome.exitCode === 0 ? 'passed' : (outcome.exitCode === K6_EXIT_THRESHOLD_BROKEN ? 'failed' : 'failed');
    await settleRun(runId, status, {
      durationMs,
      exitCode: outcome.exitCode,
      summaryJson: JSON.stringify(summary),
      seriesJson: JSON.stringify(series),
      thresholdsOk: thresholdsOk === null ? null : (thresholdsOk ? 1 : 0),
      error: outcome.exitCode !== 0 ? outcome.stderr.slice(-2000) : null,
    }, database);
  } finally {
    clearInterval(heartbeat);
    runningRuns.delete(runId);
    for (const path of [scriptPath, summaryPath]) {
      if (path && existsSync(path)) unlinkSync(path);
    }
    // NDJSON 留档不删（审计与后续重采样）；超期清理由独立维护逻辑按需扩展。
  }
}

/**
 * 运行时长预算（供看门狗 ×2）：k6 的 stages 是顺序执行，真实时长是各段之和；
 * 取最大单段会在多段阶梯加压时提前杀进程。无 stages 时用 duration，缺省 5 分钟。
 * 导出供回归测试直接断言（避免为测试启动真实 k6 进程）。
 */
export function watchdogBudgetMs(options: PerformanceOptions): number {
  const stageTotal = (options.stages ?? [])
    .map((stage) => parseDurationMs(stage.duration))
    .filter((ms) => Number.isFinite(ms))
    .reduce((sum, ms) => sum + ms, 0);
  if (stageTotal > 0) return stageTotal;
  if (options.duration) {
    const duration = parseDurationMs(options.duration);
    if (Number.isFinite(duration) && duration > 0) return duration;
  }
  return 300_000;
}

function parseDurationMs(raw: string): number {
  const match = /^(\d+)(ms|s|m|h)$/.exec(String(raw).trim());
  if (!match) return NaN;
  const value = Number(match[1]);
  switch (match[2]) {
    case 'ms': return value;
    case 's': return value * 1000;
    case 'm': return value * 60_000;
    case 'h': return value * 3_600_000;
    default: return NaN;
  }
}

/** 仅 running 行可被终态更新（对齐 finishRow 竞争守卫）；终态后发通知。 */
async function settleRun(runId: number, status: 'passed' | 'failed' | 'canceled' | 'error', patch: {
  durationMs?: number;
  exitCode?: number;
  summaryJson?: string;
  seriesJson?: string;
  thresholdsOk?: number | null;
  error?: string | null;
}, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const changes = await settleRunningRun({
    runId,
    status,
    exitCode: patch.exitCode ?? null,
    durationMs: patch.durationMs ?? null,
    summaryJson: patch.summaryJson ?? null,
    seriesJson: patch.seriesJson ?? null,
    thresholdsOk: patch.thresholdsOk ?? null,
    error: patch.error ?? null,
    updatedAt: now(),
  }, database);
  const settled = Number(changes) > 0;
  // 通知属旁路：失败只告警，不阻塞运行状态收敛（notifyRunFinished 内部已 catch）。
  if (settled) void notifyRunFinished(runId, status, patch, database);
  return settled;
}

async function notifyRunFinished(runId: number, status: string, patch: { error?: string | null }, database: AsyncQueryable): Promise<void> {
  const run = await findRunById(runId, database);
  if (!run) return;
  const scenarioName = run.scenario_id
    ? (await findScenarioById(run.scenario_id, database))?.name ?? '已删除场景'
    : '独立运行';
  const title = status === 'passed' ? `压测完成：${scenarioName}` : status === 'failed' ? `压测未达标：${scenarioName}` : status === 'canceled' ? `压测已取消：${scenarioName}` : `压测异常终止：${scenarioName}`;
  const content = patch.error
    ? `错误：${patch.error.slice(0, 300)}`
    : status === 'passed' ? '全部阈值达标，点击查看指标详情。' : status === 'failed' ? '存在未达标阈值，点击查看阈值判定表。' : '运行已取消。';
  try {
    if (run.created_by_user_id) {
      await createNotification({
        userId: run.created_by_user_id,
        projectId: run.project_id,
        type: 'performance_run',
        title,
        content,
      }, database);
    }
  } catch (error) {
    console.error('[performanceRunner] 压测通知发送失败', error);
  }
}

/** 取消运行：AbortController 触发进程树杀；行仍为 running 时由 executor 收敛为 canceled。 */
export function cancelPerformanceRun(runId: number, database: AsyncQueryable = asyncDb): boolean {
  const ctrl = runningRuns.get(runId);
  if (!ctrl) return false;
  ctrl.abort();
  return true;
}

/** 服务重启后的 stale 收敛：running 超 30 分钟无心跳按 error 收敛（对齐 extractionTasks）。 */
export async function recoverStalePerformanceRuns(database: AsyncQueryable = asyncDb): Promise<void> {
  const stale = await listStaleRunningRunIds(STALE_RUNNING_MINUTES, database);
  for (const row of stale) {
    await settleRun(row.id, 'error', { error: '服务重启导致运行中断，无心跳超时收敛' }, database);
  }
}

const STALE_RUNNING_MINUTES = 30;
