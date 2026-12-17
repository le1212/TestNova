/** 性能测试应用服务：场景 CRUD、运行编排、历史对比与引擎状态；SQL 在 repositories/performance.ts。 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from '../errors.js';
import { now } from '../db.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../rbac.js';
import { logAudit } from '../modules/platform/public.js';
import {
  cancelPerformanceRun,
  launchPerformanceRun,
  parsePerformanceOptions,
  performanceDir,
  recoverStalePerformanceRuns,
  resolveK6,
  sampleNdjsonSeries,
  validateScriptOptionsConflict,
} from './performanceRunner.js';
import * as performance from '../repositories/performance.js';

const MAX_SCRIPT_BYTES = 512 * 1024;

export type PerformanceActor = { id: number; display_name?: string; username?: string };

function actorName(actor: PerformanceActor): string {
  return actor.display_name || actor.username || 'unknown';
}

function apiError(status: number, code: string, message: string): never {
  throw new ApiError(status, message, { error: code, message });
}

async function assertProject(actorId: number, projectId: number): Promise<void> {
  if (!(await canAccessProjectAsync(actorId, projectId))) {
    apiError(404, 'project_not_found', '项目不存在或无权访问');
  }
}

async function assertProjectWrite(actorId: number, projectId: number): Promise<void> {
  await assertProject(actorId, projectId);
  if (!(await hasPermissionAsync(actorId, 'performance.write', projectId))) {
    apiError(403, 'permission_denied', '缺少权限：performance.write');
  }
}

function scenarioBodyError(name: string, script: string, optionsRaw: string): string | null {
  if (!name.trim()) return '场景名称必填';
  if (Buffer.byteLength(script, 'utf8') > MAX_SCRIPT_BYTES) return `脚本过大（上限 ${Math.floor(MAX_SCRIPT_BYTES / 1024)}KB）`;
  try {
    parsePerformanceOptions(optionsRaw);
  } catch (error) {
    return `压力配置必须是合法 JSON 对象：${String(error)}`;
  }
  return validateScriptOptionsConflict(script);
}

export function getK6Status(): { available: boolean; path: string | null } {
  const k6Path = resolveK6();
  return { available: Boolean(k6Path), path: k6Path };
}

export async function listScenarios(
  actorId: number,
  projectId: number,
  keyword: string,
): Promise<{ scenarios: unknown[]; latest_runs: Record<number, unknown> }> {
  await assertProject(actorId, projectId);
  const [scenarios, latestRuns] = await Promise.all([
    performance.listActiveScenarios(projectId, keyword.trim()),
    // 场景卡片按场景取最近一次运行，不依赖运行列表窗口
    performance.listLatestRunsByScenario(projectId),
  ]);
  const latestByScenario: Record<number, unknown> = {};
  for (const row of latestRuns) {
    const scenarioId = Number(row.scenario_id);
    if (scenarioId) latestByScenario[scenarioId] = row;
  }
  return { scenarios, latest_runs: latestByScenario };
}

export async function createScenario(actor: PerformanceActor, body: Record<string, unknown>): Promise<{ scenario: unknown }> {
  const projectId = Number(body.project_id);
  await assertProjectWrite(actor.id, projectId);
  const name = String(body.name || '').trim();
  const script = String(body.script || '');
  const optionsRaw = typeof body.options_json === 'string' ? body.options_json : JSON.stringify(body.options || {});
  const description = String(body.description || '');
  const error = scenarioBodyError(name, script, optionsRaw);
  if (error) apiError(400, 'invalid_body', error);
  if (await performance.findActiveScenarioByName(projectId, name)) {
    apiError(409, 'duplicate_name', `同名场景已存在：${name}`);
  }
  const id = await performance.insertScenario({ projectId, name, script, optionsJson: optionsRaw, description, userId: actor.id });
  logAudit(actorName(actor), 'performance_scenario_create', `performance_scenario:${id}`, `创建压测场景 ${name}`);
  return { scenario: await performance.findScenarioById(id) };
}

export async function updateScenario(actor: PerformanceActor, id: number, body: Record<string, unknown>): Promise<{ scenario: unknown }> {
  const scenario = await performance.findScenarioById(id);
  if (!scenario) {
    apiError(404, 'scenario_not_found', '场景不存在或无权访问');
  }
  await assertProjectWrite(actor.id, scenario.project_id);
  const name = String(body.name ?? scenario.name).trim();
  const script = String(body.script ?? scenario.script);
  const optionsRaw = body.options_json !== undefined
    ? (typeof body.options_json === 'string' ? body.options_json : JSON.stringify(body.options))
    : scenario.options_json;
  const description = String(body.description ?? scenario.description);
  const error = scenarioBodyError(name, script, optionsRaw);
  if (error) apiError(400, 'invalid_body', error);
  if (await performance.findActiveScenarioByName(scenario.project_id, name, scenario.id)) {
    apiError(409, 'duplicate_name', `同名场景已存在：${name}`);
  }
  await performance.updateScenario(scenario.id, { name, script, optionsJson: optionsRaw, description, updatedAt: now() });
  logAudit(actorName(actor), 'performance_scenario_update', `performance_scenario:${scenario.id}`, `更新压测场景 ${name}`);
  return { scenario: await performance.findScenarioById(scenario.id) };
}

export async function deleteScenario(actor: PerformanceActor, id: number): Promise<{ ok: true }> {
  const scenario = await performance.findScenarioById(id);
  if (!scenario) {
    apiError(404, 'scenario_not_found', '场景不存在或无权访问');
  }
  await assertProjectWrite(actor.id, scenario.project_id);
  await performance.retireScenario(scenario.id, now());
  logAudit(actorName(actor), 'performance_scenario_delete', `performance_scenario:${scenario.id}`, `删除压测场景 ${scenario.name}`);
  return { ok: true };
}

export async function startRun(actor: PerformanceActor, scenarioId: number): Promise<{ run: unknown }> {
  const scenario = await performance.findScenarioById(scenarioId);
  if (!scenario) {
    apiError(404, 'scenario_not_found', '场景不存在或无权访问');
  }
  await assertProjectWrite(actor.id, scenario.project_id);
  if (scenario.status !== 'active') apiError(400, 'scenario_retired', '场景已删除，无法运行');
  if (!resolveK6()) {
    apiError(400, 'k6_missing', '未检测到 k6 引擎：请先安装（winget install k6），并把 k6.exe 放入 server/bin/k6/ 或 PATH');
  }
  const error = scenarioBodyError(scenario.name, scenario.script, scenario.options_json);
  if (error) apiError(400, 'invalid_body', error);
  const runId = await performance.insertRun(scenario.id, scenario.project_id, actor.id);
  const freshRun = await performance.findRunById(runId);
  if (!freshRun) throw new Error('压测运行记录创建后读取失败');
  launchPerformanceRun({ ...freshRun, status: 'running' }, scenario.script, scenario.options_json);
  logAudit(actorName(actor), 'performance_run_start', `performance_run:${runId}`, `启动压测 ${scenario.name}`);
  return { run: await performance.findRunById(runId) };
}

export async function listRuns(
  actorId: number,
  projectId: number,
  limit: number,
): Promise<{ runs: unknown[]; total: number; stats: performance.PerformanceRunStats }> {
  await assertProject(actorId, projectId);
  const requested = Math.min(100, Math.max(1, limit));
  const [runs, stats] = await Promise.all([
    performance.listRuns(projectId, requested),
    performance.getRunStats(projectId),
  ]);
  // runs 是最近窗口；total/stats 是全量口径，前端不得把窗口条数当历史总数。
  return { runs, total: stats.total, stats };
}

export async function getRun(actorId: number, id: number): Promise<{ run: unknown; previous: unknown; history: unknown[] }> {
  const run = await performance.findRunById(id);
  if (!run || !await canAccessProjectAsync(actorId, run.project_id)) apiError(404, 'run_not_found', '运行记录不存在或无权访问');
  let previous: unknown = null;
  let history: unknown[] = [];
  if (run.scenario_id && run.status !== 'running') {
    previous = await performance.findPreviousRun(run.scenario_id, run.created_at) ?? null;
    history = await performance.listRunHistory(run.scenario_id, 10);
  }
  return { run, previous, history };
}

export async function cancelRun(actor: PerformanceActor, id: number): Promise<{ ok: true; signaled: boolean }> {
  const run = await performance.findRunById(id);
  if (!run) apiError(404, 'run_not_found', '运行记录不存在或无权访问');
  await assertProjectWrite(actor.id, run.project_id);
  if (run.status !== 'running') apiError(400, 'not_running', '该运行已结束，无需取消');
  const signaled = cancelPerformanceRun(run.id);
  logAudit(actorName(actor), 'performance_run_cancel', `performance_run:${run.id}`, `取消压测运行（信号已发送：${signaled}）`);
  return { ok: true, signaled };
}

export async function getRawSeries(actorId: number, id: number): Promise<{ series: unknown[] }> {
  const run = await performance.findRunById(id);
  if (!run || !await canAccessProjectAsync(actorId, run.project_id)) apiError(404, 'run_not_found', '运行记录不存在或无权访问');
  const ndjsonPath = join(performanceDir(), `run-${run.id}.ndjson`);
  try {
    return { series: sampleNdjsonSeries(readFileSync(ndjsonPath, 'utf8')) };
  } catch {
    return { series: [] };
  }
}

/** 启动恢复：清理服务重启留下的 running 孤儿（进程启动时调用一次）。 */
export async function recoverPerformanceOnBoot(): Promise<void> {
  await recoverStalePerformanceRuns();
}
