/**
 * AI 用量账本服务：模型调用的记账与汇总。
 *
 * 记账永不抛错（try/catch 吞掉并降级为控制台告警）：用量统计是旁路观测，不能影响业务调用；
 * 汇总口径统一走本文件，设置页与后续报表不各写一套 SQL。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import * as aiUsageRepo from '../repositories/aiUsage.js';

export interface AiUsageEntry {
  source: string;
  model: string;
  kind: 'nonstream' | 'stream';
  promptTokens: number;
  completionTokens: number;
  /** 供应商未返回 usage、按本地估算记账时置 true（面板会标注「估算」）。 */
  estimated: boolean;
}

const MAX_SOURCE_LEN = 64;
const MAX_MODEL_LEN = 120;

/** 记一笔用量：任何异常都不外抛（异步版同样保证返回的 Promise 不会 reject）。 */
export async function recordAiUsage(entry: AiUsageEntry, database: AsyncQueryable = asyncDb): Promise<void> {
  try {
    const promptTokens = Math.max(0, Math.round(Number(entry.promptTokens) || 0));
    const completionTokens = Math.max(0, Math.round(Number(entry.completionTokens) || 0));
    await aiUsageRepo.insertUsage({
      source: String(entry.source || '').slice(0, MAX_SOURCE_LEN),
      model: String(entry.model || '').slice(0, MAX_MODEL_LEN),
      kind: entry.kind === 'stream' ? 'stream' : 'nonstream',
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      estimated: entry.estimated ? 1 : 0,
    }, database);
  } catch (error) {
    console.warn('[ai-usage] 用量记账失败（不影响业务调用）：', error instanceof Error ? error.message : error);
  }
}

/** 用量账本保留策略：超过 180 天的行删除（旁路观测数据，不承担审计职责；审计另有 audit_logs）。 */
export async function pruneAiUsage(database: AsyncQueryable = asyncDb, retentionDays = 180): Promise<number> {
  try {
    return await aiUsageRepo.deleteUsageBefore(`-${Math.max(1, Math.round(retentionDays))} days`, database);
  } catch (error) {
    console.warn('[ai-usage] 历史用量清理失败：', error instanceof Error ? error.message : error);
    return 0;
  }
}

let retentionTimer: ReturnType<typeof setInterval> | null = null;

/** 启动时清理一次 + 每 24 小时清理一次；与备份等常驻任务同模式。 */
export function startAiUsageRetention(): void {
  // pruneAiUsage 内部已吞错，返回的 Promise 不会 reject，可直接交给定时器。
  void pruneAiUsage();
  if (retentionTimer) return;
  retentionTimer = setInterval(() => void pruneAiUsage(), 24 * 60 * 60 * 1000);
}

export interface AiUsageSummary {
  window_days: number;
  totals: {
    calls: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated_calls: number;
  };
  by_model: Array<{ model: string; calls: number; total_tokens: number }>;
  by_day: Array<{ day: string; calls: number; total_tokens: number }>;
}

/** 近 N 天用量汇总（按模型/按天），N 收口到 1..90，避免异常入参扫全表。 */
export async function getAiUsageSummary(days: number, database: AsyncQueryable = asyncDb): Promise<AiUsageSummary> {
  const windowDays = Math.min(90, Math.max(1, Math.round(Number(days) || 7)));
  const totals = await aiUsageRepo.sumUsage(windowDays, database);
  const byModel = await aiUsageRepo.groupUsageByModel(windowDays, database);
  const byDay = await aiUsageRepo.groupUsageByDay(windowDays, database);
  return {
    window_days: windowDays,
    totals: {
      calls: Number(totals?.calls || 0),
      prompt_tokens: Number(totals?.prompt_tokens || 0),
      completion_tokens: Number(totals?.completion_tokens || 0),
      total_tokens: Number(totals?.total_tokens || 0),
      estimated_calls: Number(totals?.estimated_calls || 0),
    },
    by_model: byModel.map((row) => ({ model: String(row.model), calls: Number(row.calls), total_tokens: Number(row.total_tokens) })),
    by_day: byDay.map((row) => ({ day: String(row.day), calls: Number(row.calls), total_tokens: Number(row.total_tokens) })),
  };
}
