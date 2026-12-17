/** 自动化定时任务：列表、创建、编辑、启停、立即执行与预览。 */
import type { AuthedUser } from '../../../auth.js';
import { now } from '../../../db.js';
import { logAudit } from '../../platform/public.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../../../rbac.js';
import { computeNextRun, describeSchedule, upcomingRuns, validateScheduleInput, type ScheduleConfig, type ScheduleKind } from './schedule.js';
import * as automationRepo from '../repositories/scenarios.js';
import * as automationRuns from '../repositories/runs.js';
import * as automationSchedule from '../repositories/schedules.js';
import { launchScenarioRun } from './runLaunch.js';
import { actorName, assertProjectPermission, fail } from './orchestratorShared.js';

/* ---------- 定时任务 ---------- */

interface ScheduleBody {
  name?: unknown;
  scenario_ids?: unknown;
  environment?: unknown;
  continue_on_failure?: unknown;
  schedule_kind?: unknown;
  schedule_config?: unknown;
}

/** 表单体 → 落库形态：id 数组保序去重、环境名 trim、节奏配置白名单收敛。 */
function normalizeScheduleBody(body: Record<string, unknown>): { error: string } | {
  name: string;
  scenarioIds: number[];
  environment: string;
  continueOnFailure: boolean;
  kind: ScheduleKind;
  config: ScheduleConfig;
} {
  const input = body as ScheduleBody;
  const name = String(input.name || '').trim();
  if (!name || name.length > 100) return { error: '任务名称必填且不超过 100 字' };
  const scenarioIds = Array.isArray(input.scenario_ids)
    ? [...new Set(input.scenario_ids.map((raw) => Number(raw)).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  if (!scenarioIds.length) return { error: '请至少选择一个要执行的场景' };
  const kind = String(input.schedule_kind || '') as ScheduleKind;
  const rawConfig = (input.schedule_config && typeof input.schedule_config === 'object' ? input.schedule_config : {}) as Record<string, unknown>;
  const config: ScheduleConfig = {
    time: kind === 'daily' || kind === 'weekly' || kind === 'monthly' ? String(rawConfig.time || '') : undefined,
    weekdays: kind === 'weekly' ? (Array.isArray(rawConfig.weekdays) ? rawConfig.weekdays.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : undefined) : undefined,
    days: kind === 'monthly' ? (Array.isArray(rawConfig.days) ? rawConfig.days.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 1 && d <= 31) : undefined) : undefined,
    expression: kind === 'cron' ? String(rawConfig.expression || '').trim() : undefined,
  };
  const configError = validateScheduleInput(kind, config);
  if (configError) return { error: configError };
  return {
    name,
    scenarioIds,
    environment: String(input.environment || '').trim(),
    continueOnFailure: input.continue_on_failure !== false,
    kind,
    config,
  };
}

/** 校验场景与环境归属本项目且环境可用（创建与编辑共用，错误信息区分场景/环境两类）。 */
async function validateScheduleReferences(projectId: number, scenarioIds: number[], environment: string): Promise<void> {
  const validCount = await automationRepo.countActiveScenariosByIds(projectId, scenarioIds);
  if (validCount !== scenarioIds.length) fail(400, { error: '部分场景不存在、已归档或不属于本项目' });
  const environmentRow = await automationRepo.findEnvironmentWithBaseUrl(projectId, environment);
  if (!environmentRow) {
    fail(400, {
      error: environment
        ? '指定的自动化环境不存在或未配置基础地址'
        : '请先在「自动化测试 → 环境管理」中为项目配置基础地址',
    });
  }
}

/** 定时任务写入口：不存在与无权限统一按 404 返回。 */
async function requireScheduleForWrite(actor: AuthedUser, scheduleId: number): Promise<automationSchedule.ScheduleRow> {
  const schedule = await automationSchedule.findScheduleById(scheduleId);
  if (!schedule || !(await canAccessProjectAsync(actor.id, schedule.project_id)) || !(await hasPermissionAsync(actor.id, 'case.write', schedule.project_id))) {
    fail(404, { error: '定时任务不存在' });
  }
  return schedule;
}

export async function listSchedules(
  actor: AuthedUser,
  projectId: number,
): Promise<Array<Record<string, unknown>>> {
  await assertProjectPermission(actor, projectId, 'case.read');
  const rows = await automationSchedule.listSchedules(projectId);
  const scenarioNameRows = await automationSchedule.listScenarioNames(projectId);
  const scenarioNames = new Map(scenarioNameRows.map((row) => [row.id, row.name]));
  const hydrated: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const ids = JSON.parse(String(row.scenario_ids || '[]')) as number[];
    const config = JSON.parse(String(row.schedule_config || '{}')) as ScheduleConfig;
    hydrated.push({
      ...row,
      scenario_ids: ids,
      scenario_count: ids.length,
      scenario_names: ids.map((id) => scenarioNames.get(id)).filter((name): name is string => Boolean(name)),
      schedule_describe: describeSchedule(row.schedule_kind, config),
      run_status: row.last_run_id ? await automationRuns.findRunStatusSummary(row.last_run_id) : null,
    });
  }
  return hydrated;
}

export async function createSchedule(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const projectId = Number(body?.project_id);
  await assertProjectPermission(actor, projectId, 'case.write');
  const normalized = normalizeScheduleBody(body || {});
  if ('error' in normalized) fail(400, { error: normalized.error });
  await validateScheduleReferences(projectId, normalized.scenarioIds, normalized.environment);
  const exists = await automationSchedule.findScheduleByName(projectId, normalized.name);
  if (exists) fail(409, { error: '同名定时任务已存在' });
  // next_run_at 立即计算：启用即生效，不等下一次重启或 tick 补算
  const nextRunAt = computeNextRun(normalized.kind, normalized.config, Date.now());
  await automationSchedule.insertSchedule({
    projectId,
    name: normalized.name,
    scenarioIds: JSON.stringify(normalized.scenarioIds),
    environmentName: normalized.environment,
    continueOnFailure: normalized.continueOnFailure ? 1 : 0,
    kind: normalized.kind,
    config: JSON.stringify(normalized.config),
    nextRunAt,
    createdByUserId: actor.id || null,
  });
  logAudit(actorName(actor), 'automation_schedule_create', normalized.name, `项目 ${projectId} 节奏：${describeSchedule(normalized.kind, normalized.config)}`);
  return { ok: true };
}

export async function updateScheduleForActor(
  actor: AuthedUser,
  scheduleId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const schedule = await requireScheduleForWrite(actor, scheduleId);
  const normalized = normalizeScheduleBody(body || {});
  if ('error' in normalized) fail(400, { error: normalized.error });
  await validateScheduleReferences(schedule.project_id, normalized.scenarioIds, normalized.environment);
  const duplicate = await automationSchedule.findScheduleByNameExcludingId(schedule.project_id, normalized.name, schedule.id);
  if (duplicate) fail(409, { error: '同名定时任务已存在' });
  // 配置变化重算 next_run_at；启用态不变时也不保留旧节拍（节奏改了，旧到点时刻失效）
  const nextRunAt = schedule.enabled ? computeNextRun(normalized.kind, normalized.config, Date.now()) : null;
  await automationSchedule.updateSchedule(schedule.id, {
    name: normalized.name,
    scenarioIds: JSON.stringify(normalized.scenarioIds),
    environmentName: normalized.environment,
    continueOnFailure: normalized.continueOnFailure ? 1 : 0,
    kind: normalized.kind,
    config: JSON.stringify(normalized.config),
    nextRunAt,
    updatedAt: now(),
  });
  logAudit(actorName(actor), 'automation_schedule_update', normalized.name, `任务 #${schedule.id} 节奏改为：${describeSchedule(normalized.kind, normalized.config)}`);
  return { ok: true };
}

export async function toggleSchedule(actor: AuthedUser, scheduleId: number): Promise<{ ok: true; enabled: boolean }> {
  const schedule = await requireScheduleForWrite(actor, scheduleId);
  const enabled = schedule.enabled ? 0 : 1;
  const nextRunAt = enabled
    ? computeNextRun(schedule.schedule_kind, JSON.parse(schedule.schedule_config) as ScheduleConfig, Date.now())
    : null;
  await automationSchedule.setScheduleEnabled(schedule.id, enabled, nextRunAt, now());
  logAudit(actorName(actor), enabled ? 'automation_schedule_enable' : 'automation_schedule_disable', schedule.name, `任务 #${schedule.id}`);
  return { ok: true, enabled: Boolean(enabled) };
}

/** 立即执行一次：trigger_type=batch 且不写 schedule_id（不占用定时节拍，照 qualityDigest manual 语义）。 */
export async function runScheduleNow(
  actor: AuthedUser,
  scheduleId: number,
): Promise<{ id: number | undefined; total_count: number; status: 'queued' }> {
  const schedule = await requireScheduleForWrite(actor, scheduleId);
  const scenarioIds = JSON.parse(schedule.scenario_ids || '[]') as number[];
  const outcome = await launchScenarioRun({
    projectId: schedule.project_id,
    scenarioIds,
    environment: schedule.environment_name,
    continueOnFailure: schedule.continue_on_failure !== 0,
    createdByUserId: actor.id || null,
  });
  if (!outcome.ok) {
    const status = outcome.code === 'queue_full' ? 409 : 400;
    fail(status, { error: outcome.code, message: outcome.message });
  }
  logAudit(actorName(actor), 'automation_schedule_run_now', schedule.name, `任务 #${schedule.id} 立即执行 → 运行 #${outcome.runId}`);
  return { id: outcome.runId, total_count: outcome.totalCount, status: 'queued' };
}

export async function deleteScheduleForActor(actor: AuthedUser, scheduleId: number): Promise<{ ok: true }> {
  const schedule = await requireScheduleForWrite(actor, scheduleId);
  await automationSchedule.deleteSchedule(schedule.id);
  logAudit(actorName(actor), 'automation_schedule_delete', schedule.name, `任务 #${schedule.id}`);
  return { ok: true };
}

/** 预览未来 3 次执行时间：表单即时反馈，避免保存后才发现节奏配错。 */
export async function previewSchedule(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<{ next_runs: number[] }> {
  const projectId = Number(body?.project_id);
  await assertProjectPermission(actor, projectId, 'case.write');
  const normalized = normalizeScheduleBody({
    schedule_kind: body?.schedule_kind,
    schedule_config: body?.schedule_config,
    scenario_ids: [1],
    name: 'preview',
    environment: body?.environment,
  });
  if ('error' in normalized) fail(400, { error: normalized.error });
  return { next_runs: upcomingRuns(normalized.kind, normalized.config, 3) };
}

