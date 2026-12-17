/**
 * 自动化场景定时调度器（对标 MeterSphere 测试计划定时任务）：
 * - 节拍：60s tick（照 qualityDigest），每任务的下次执行时刻持久化为 next_run_at epoch ms
 *   （照 autoSync 的节拍持久化范式），进程重启不丢拍、不错拍。
 * - 触发：到点任务先推进 next_run_at/last_run_at 再发起执行（先记账防丢拍）；
 *   上一次运行仍 queued/running 时本拍跳过（对标 MeterSphere「上次未完成跳过本次」）；
 *   发起失败（队列满/场景不可用/环境缺失）发通知说明原因，next_run_at 照常推进不重试轰炸。
 * - 时间计算：daily/weekly/monthly 本地时区推算；monthly 大日（29-31）在小月自动取当月最后一天；
 *   cron 交由 cron-parser（成熟库，处理 DST/越界），不自研解析器。
 */
import { CronExpressionParser } from 'cron-parser';
import type { AsyncDatabase } from '../../../db/async.js';
import { asyncDb, now } from '../../../db.js';
import * as automationSchedule from '../repositories/schedules.js';
import { createNotification } from '../../notifications/public.js';
import { launchScenarioRun } from './runLaunch.js';

export type ScheduleKind = 'daily' | 'weekly' | 'monthly' | 'cron';

export interface ScheduleConfig {
  /** daily/monthly：HH:mm。 */
  time?: string;
  /** weekly：0-6（周日=0）。 */
  weekdays?: number[];
  /** monthly：1-31。 */
  days?: number[];
  /** cron：5 段标准表达式（分钟 时 日 月 周）。 */
  expression?: string;
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function parseScheduleConfig(raw: string): ScheduleConfig {
  const parsed = JSON.parse(raw || '{}') as ScheduleConfig;
  return parsed && typeof parsed === 'object' ? parsed : {};
}

/** 校验一个 (kind, config) 组合并返回友好错误；供路由与调度器共用同一口径。 */
export function validateScheduleInput(kind: string, config: ScheduleConfig): string | null {
  if (!['daily', 'weekly', 'monthly', 'cron'].includes(kind)) return '调度节奏必须是 每天/每周/每月/高级 cron 之一';
  if (kind === 'daily' || kind === 'monthly') {
    if (!config.time || !HHMM_RE.test(config.time)) return '执行时间必须是 HH:mm 格式（如 09:30）';
  }
  if (kind === 'weekly') {
    if (!config.time || !HHMM_RE.test(config.time)) return '执行时间必须是 HH:mm 格式（如 09:30）';
    const weekdays = config.weekdays;
    if (!Array.isArray(weekdays) || !weekdays.length || weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return '每周执行至少选择一个有效的星期（0-6，周日为 0）';
  }
  if (kind === 'monthly') {
    const days = config.days;
    if (!Array.isArray(days) || !days.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 31)) return '每月执行至少选择一个有效日期（1-31）';
  }
  if (kind === 'cron') {
    try {
      CronExpressionParser.parse(String(config.expression || '').trim(), { currentDate: new Date() });
    } catch (error) {
      return `cron 表达式无效：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return null;
}

/**
 * 计算 fromMs 之后的下一次执行时刻（本地时区，毫秒精度取整到分）。
 * 前置条件：config 已通过 validateScheduleInput。
 */
export function computeNextRun(kind: ScheduleKind, config: ScheduleConfig, fromMs: number): number {
  if (kind === 'cron') {
    const expression = CronExpressionParser.parse(String(config.expression || '').trim(), { currentDate: new Date(fromMs) });
    return expression.next().getTime();
  }
  const [hour, minute] = String(config.time || '00:00').split(':').map(Number);
  const base = new Date(fromMs);
  base.setHours(hour, minute, 0, 0);
  if (base.getTime() > fromMs) return base.getTime(); // 今天的时间点尚未到

  const next = new Date(fromMs);
  next.setHours(hour, minute, 0, 0);
  next.setDate(next.getDate() + 1); // 今天时间点已过 → 从明天找第一个命中日
  if (kind === 'daily') return next.getTime();
  if (kind === 'weekly') {
    const weekdays = new Set(config.weekdays || []);
    for (let i = 0; i < 8; i += 1) {
      if (weekdays.has(next.getDay())) return next.getTime();
      next.setDate(next.getDate() + 1);
    }
    return next.getTime(); // 不可达（weekdays 非空校验过），兜底防死循环
  }
  // monthly：本月内逐个尝试有效日期，返回第一个晚于 fromMs 的命中点（同月后续日期不能被跳过）。
  // 29-31 在小月自动映射到当月最后一天（前端已承诺此语义），映射后去重（如 11 月的 30 与 31 同为 30 日）。
  const days = [...new Set(config.days || [])].sort((a, b) => a - b);
  for (let i = 0; i < 366; i += 1) {
    const year = next.getFullYear();
    const month = next.getMonth();
    const lastDay = new Date(year, month + 1, 0).getDate();
    const effectiveDays = [...new Set(days.map((day) => Math.min(day, lastDay)))].sort((a, b) => a - b);
    for (const day of effectiveDays) {
      const candidate = new Date(year, month, day, hour, minute, 0, 0);
      if (candidate.getTime() > fromMs) return candidate.getTime();
    }
    // 本月已无命中（或时间已过）：跳到下月 1 日再找
    next.setDate(1);
    next.setMonth(month + 1);
  }
  return next.getTime();
}

/** 供前端预览未来 N 次执行时间（表单「即将执行」展示）。 */
export function upcomingRuns(kind: ScheduleKind, config: ScheduleConfig, count = 3, fromMs = Date.now()): number[] {
  const times: number[] = [];
  let cursor = fromMs;
  for (let i = 0; i < count; i += 1) {
    cursor = computeNextRun(kind, config, cursor);
    times.push(cursor);
  }
  return times;
}

/** 节奏的中文摘要（列表列与通知文案共用，避免两处口径漂移）。 */
export function describeSchedule(kind: ScheduleKind, config: ScheduleConfig): string {
  if (kind === 'cron') return `cron：${String(config.expression || '').trim()}`;
  const time = String(config.time || '');
  if (kind === 'daily') return `每天 ${time}`;
  if (kind === 'weekly') {
    const names = (config.weekdays || []).slice().sort((a, b) => a - b).map((d) => DAY_NAMES[d] ?? `周${d}`);
    return `每周 ${names.join('、')} ${time}`;
  }
  const days = (config.days || []).slice().sort((a, b) => a - b).join('、');
  return `每月 ${days} 日 ${time}`;
}

type ScheduleRow = automationSchedule.DueScheduleRow;

/** 通知文案统一走任务创建人（notifyRunFinished 深链只覆盖完成态，发起失败在这里补齐）。 */
async function notifyLaunchFailure(schedule: ScheduleRow, database: AsyncDatabase, reason: string): Promise<void> {
  if (!schedule.created_by_user_id) return;
  await createNotification({
    userId: schedule.created_by_user_id,
    projectId: schedule.project_id,
    type: 'automation_run',
    title: '定时任务发起失败',
    content: `定时任务「${schedule.name}」本次未能发起执行：${reason}`,
  }, database);
}

/**
 * 扫描一轮到期任务并触发执行，返回触发数。可注入 database（测试用 :memory: 夹具）。
 * 逐任务独立 try/catch：单个任务异常不影响同拍其他任务。
 */
export async function scanAutomationSchedules(database: AsyncDatabase = asyncDb, atMs: number = Date.now()): Promise<number> {
  const due = await automationSchedule.listDueSchedules(atMs, database);
  let triggered = 0;
  for (const schedule of due) {
    try {
      triggered += (await triggerSchedule(schedule, database, atMs)) ? 1 : 0;
    } catch (error) {
      console.error(`[automation-schedule] 任务 ${schedule.id}（${schedule.name}）触发异常：`, error instanceof Error ? error.message : error);
    }
  }
  return triggered;
}

async function triggerSchedule(schedule: ScheduleRow, database: AsyncDatabase, atMs: number): Promise<boolean> {
  const config = parseScheduleConfig(schedule.schedule_config);
  const kind = schedule.schedule_kind;
  // 先记账再执行（照 autoSync「跑完立刻写」防丢拍）：即使本次发起失败，节拍也照常推进
  const nextRunAt = computeNextRun(kind, config, Math.max(atMs, schedule.next_run_at ?? atMs));
  const recordedAt = now();
  await automationSchedule.advanceScheduleClock({ id: schedule.id, nextRunAt, lastRunAt: recordedAt, updatedAt: recordedAt }, database);

  // 上一次运行尚未结束：本拍跳过（防分钟级 cron 堆积；运行完成后自然恢复节拍）
  const pending = await automationSchedule.findPendingScheduleRun(schedule.id, database);
  if (pending) {
    console.warn(`[automation-schedule] 任务 ${schedule.id}（${schedule.name}）上次运行 #${pending.id} 仍未结束，本次跳过`);
    return false;
  }

  const scenarioIds = JSON.parse(schedule.scenario_ids || '[]') as unknown[];
  const outcome = await launchScenarioRun({
    projectId: schedule.project_id,
    scenarioIds: scenarioIds.map((id) => Number(id)),
    environment: schedule.environment_name,
    continueOnFailure: schedule.continue_on_failure !== 0,
    scheduleId: schedule.id,
    createdByUserId: schedule.created_by_user_id,
  }, database);
  if (!outcome.ok) {
    await notifyLaunchFailure(schedule, database, outcome.message);
    console.warn(`[automation-schedule] 任务 ${schedule.id}（${schedule.name}）发起失败：${outcome.message}`);
    return false;
  }
  await automationSchedule.setScheduleLastRun(schedule.id, outcome.runId, database);
  console.log(`[automation-schedule] 任务 ${schedule.id}（${schedule.name}）已触发运行 #${outcome.runId}（${outcome.totalCount} 个场景）`);
  return true;
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

/** 每分钟扫描一次到期任务；幂等启动，防重入，失败只记日志不拖垮进程（照 qualityDigest 原样）。 */
export function startAutomationScheduleScheduler(): void {
  if (timer) return;
  // 内部 try/catch/finally 兜住，返回的 Promise 不会 reject。
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const count = await scanAutomationSchedules();
      if (count) console.log(`[automation-schedule] 本拍触发 ${count} 个定时任务`);
    } catch (error) {
      console.error('[automation-schedule] 调度扫描失败：', error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  timer = setInterval(() => void tick(), 60_000);
  timer.unref?.();
}
