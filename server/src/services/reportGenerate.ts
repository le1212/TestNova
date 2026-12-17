/**
 * 测试报告生成服务：按版本/轮次生成报告（统计模板 + 可选 AI 叙事增强），REST 与 MCP 同源。
 * 同一版本/轮次重复生成时覆盖既有报告（updated=true），与页面「重新生成」语义一致。
 */
import { asyncDb, now } from '../db.js';
import { logAudit } from '../modules/platform/public.js';
import { buildReportData, renderReportMarkdown, type ReportAiInsight } from './reportGenerator.js';
import { runCapability } from '../ai/capabilities/index.js';
import type { CapabilityContext } from '../ai/capabilities/index.js';
import type { AsyncQueryable } from '../db/async.js';
import { findReportByVersionRound, insertReport, updateReport } from '../repositories/reports.js';
import { findVersionByIdSync } from '../modules/versions/index.js';

export class ReportGenerateError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '生成报告失败'));
    this.name = 'ReportGenerateError';
  }
}

export interface ReportActor {
  id?: number;
  username?: string;
  display_name?: string;
  role?: string;
}

/** 生成（或覆盖）报告；ai=true 时尝试 AI 叙事增强，失败自动回退统计模板（与页面行为一致）。 */
export async function generateReport(
  database: AsyncQueryable,
  input: { project_id?: unknown; version_id?: unknown; round_id?: unknown; ai?: unknown },
  actor: ReportActor,
): Promise<{ id: number; updated: boolean; ai_applied: boolean }> {
  const projectId = Number(input.project_id);
  const versionId = Number(input.version_id);
  const roundId = input.round_id ? Number(input.round_id) : null;
  if (!projectId || !versionId) {
    throw new ReportGenerateError(400, { error: '缺少项目或版本 ID' });
  }
  // 归属校验：版本必须属于该项目，防止跨项目读写
  const version = await findVersionByIdSync(versionId, database);
  if (!version || Number(version.project_id) !== projectId) {
    throw new ReportGenerateError(404, { error: '版本不存在或不属于该项目' });
  }
  const data = await buildReportData(versionId, roundId);
  if (!data) {
    throw new ReportGenerateError(404, { error: '版本不存在或轮次不属于该版本' });
  }
  let ai: ReportAiInsight | null = null;
  if (input.ai === true) {
    try {
      const payload = { project_id: projectId, version_id: versionId, round_id: roundId ?? undefined };
      const capability: CapabilityContext = {
        projectId: 0,
        userKey: actor.id!,
        userName: actor.display_name || actor.username,
        userRole: actor.role,
        // capability 上下文仍用同步连接：取注入库的底层句柄（raw 逃生舱），未注入时回落全局 db
        database: asyncDb,
        payload,
        audit: (action, detail, auditProjectId) => logAudit(actor.display_name || actor.username, action, `project:${auditProjectId}`, detail),
      };
      const result = await runCapability('report-narrative', payload, capability);
      ai = result.data as ReportAiInsight;
    } catch (error) {
      console.warn(`[report] AI 增强生成失败，回退统计模板: ${error instanceof Error ? error.message : error}`);
    }
  }
  const rendered = renderReportMarkdown(data, ai);
  const existing = await findReportByVersionRound(projectId, versionId, roundId, database);
  let id: number;
  let updated = false;
  if (existing) {
    await updateReport({
      id: Number(existing.id),
      name: rendered.name,
      summary: rendered.summary,
      versionId,
      roundId,
      content: rendered.content,
      updatedAt: now(),
    }, database);
    id = Number(existing.id);
    updated = true;
  } else {
    id = await insertReport({
      projectId,
      versionId,
      roundId,
      name: rendered.name,
      summary: rendered.summary,
      content: rendered.content,
      createdBy: actor.display_name || actor.username || '',
      updatedAt: now(),
    }, database);
  }
  logAudit(actor.display_name || actor.username, updated ? 'report_regenerate' : 'report_generate', `report:${id}`, rendered.name);
  return { id, updated, ai_applied: Boolean(ai) };
}
