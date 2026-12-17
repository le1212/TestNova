/**
 * 测试报告应用服务：项目级权限守卫、审计与报告生成编排，
 * 数据访问全部下沉到 repositories/reports.ts。
 */
import { ApiError } from '../errors.js';
import { asyncDb, now } from '../db.js';
import type { AuthedUser } from '../auth.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../rbac.js';
import { logAudit } from '../modules/platform/public.js';
import { findRoundWithProject } from '../modules/execution/public.js';
import { findVersionProjectId } from '../modules/versions/index.js';
import { generateReport, ReportGenerateError } from './reportGenerate.js';
import * as reports from '../repositories/reports.js';

export type ReportActor = Pick<AuthedUser, 'id' | 'username' | 'display_name'>;

export interface ReportListQuery {
  project_id?: unknown;
  version_id?: unknown;
  round_id?: unknown;
  keyword?: unknown;
}

function apiError(status: number, message: string): never {
  throw new ApiError(status, message, { error: message });
}

function actorName(actor: ReportActor): string | undefined {
  return actor.display_name || actor.username;
}

function permissionDenied(permission: string): never {
  throw new ApiError(403, `缺少权限：${permission}`, { error: 'permission_denied', permission });
}

/** 报告权限：先隐藏无权/不存在项目，再校验项目内对应权限码。 */
async function requireReportPermission(actorId: number, projectId: number, permission: 'report.read' | 'report.write'): Promise<void> {
  if (!(await canAccessProjectAsync(actorId, projectId))) apiError(404, '报告不存在');
  if (!(await hasPermissionAsync(actorId, permission, projectId))) permissionDenied(permission);
}

async function requireReportAssociationProject(projectId: number, versionId: number | null, roundId: number | null): Promise<void> {
  if (versionId) {
    const version = await findVersionProjectId(versionId);
    if (!version || Number(version.project_id) !== projectId) apiError(404, '版本不存在或不属于该项目');
  }
  if (roundId) {
    const round = await findRoundWithProject(roundId);
    if (!round || Number(round.project_id) !== projectId) apiError(404, '轮次不存在或不属于该项目');
  }
}

export async function listReports(
  actor: ReportActor,
  query: ReportListQuery,
): Promise<reports.ReportListRow[]> {
  const projectId = Number(query.project_id);
  if (!projectId) apiError(400, '缺少项目 ID');
  const versionId = Number(query.version_id) || null;
  const roundId = Number(query.round_id) || null;
  await requireReportAssociationProject(projectId, versionId, roundId);
  await requireReportPermission(actor.id, projectId, 'report.read');
  return reports.listReports({
    projectId,
    versionId,
    roundId,
    keyword: String(query.keyword || '').trim(),
  });
}

export async function createReport(
  actor: ReportActor,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number }> {
  const projectId = Number(body?.project_id);
  const name = String(body?.name || '').trim();
  const content = String(body?.content || '').trim();
  if (!projectId || !name || !content) {
    apiError(400, '项目、报告名称和报告内容不能为空');
  }
  const versionId = body?.version_id ? Number(body.version_id) : null;
  const roundId = body?.round_id ? Number(body.round_id) : null;
  await requireReportAssociationProject(projectId, versionId, roundId);
  await requireReportPermission(actor.id, projectId, 'report.write');
  const id = await reports.insertReport({
    projectId,
    versionId,
    roundId,
    name,
    summary: String(body?.summary || ''),
    content,
    createdBy: actor.display_name || actor.username || '',
    updatedAt: now(),
  });
  logAudit(actorName(actor), 'report_create', `report:${id}`, name);
  return { id };
}

/** 按版本（可选指定轮次）聚合执行数据生成报告；同版本+同轮次已有报告时更新其内容。 */
export async function generateReportForProject(
  actor: ReportActor,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number; updated: boolean; ai_applied: boolean }> {
  const projectId = Number(body?.project_id);
  const versionId = Number(body?.version_id);
  if (!projectId || !versionId) apiError(400, '缺少项目或版本 ID');
  await requireReportAssociationProject(projectId, versionId, body?.round_id ? Number(body.round_id) : null);
  await requireReportPermission(actor.id, projectId, 'report.write');
  try {
    return await generateReport(asyncDb, body || {}, actor);
  } catch (error) {
    if (error instanceof ReportGenerateError) {
      throw new ApiError(error.status, String(error.payload.error || '生成报告失败'), error.payload);
    }
    console.error('[report] 生成报告失败:', error);
    apiError(500, '生成报告失败');
  }
}

export async function getReport(actor: ReportActor, rawId: unknown): Promise<reports.ReportDetailRow> {
  const row = await reports.findReportDetail(Number(rawId));
  // 跨项目与不存在同形 404：无 report.read 时按「报告不存在」返回，不泄露其他项目报告的存在性
  if (!row || !(await canAccessProjectAsync(actor.id, Number(row.project_id)))
    || !(await hasPermissionAsync(actor.id, 'report.read', Number(row.project_id)))) {
    apiError(404, '报告不存在');
  }
  return row;
}

export async function updateReport(
  actor: ReportActor,
  rawId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const id = Number(rawId);
  const existing = await reports.findReportById(id);
  if (!existing) apiError(404, '报告不存在');
  await requireReportPermission(actor.id, Number(existing.project_id), 'report.write');

  const versionId = body?.version_id ? Number(body.version_id) : null;
  const roundId = body?.round_id ? Number(body.round_id) : null;
  await requireReportAssociationProject(Number(existing.project_id), versionId, roundId);
  const name = String(body?.name || '').trim();
  const content = String(body?.content || '').trim();
  if (!name || !content) apiError(400, '报告名称和内容不能为空');

  await reports.updateReport({
    id,
    name,
    summary: String(body?.summary || ''),
    versionId,
    roundId,
    content,
    updatedAt: now(),
  });
  logAudit(actorName(actor), 'report_update', `report:${id}`, name);
  return { ok: true };
}

export async function deleteReport(actor: ReportActor, rawId: unknown): Promise<{ ok: true }> {
  const id = Number(rawId);
  const row = await reports.findReportName(id);
  if (!row) apiError(404, '报告不存在');
  await requireReportPermission(actor.id, Number(row.project_id), 'report.write');
  await reports.deleteReport(id);
  logAudit(actorName(actor), 'report_delete', `report:${id}`, row.name);
  return { ok: true };
}
