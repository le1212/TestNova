/** 缺陷查询用例：元数据/模板/概览/看板/视图/分析/列表/导出与评论链接。 */
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { ApiError } from '../../../errors.js';
import { now } from '../../../db.js';
import * as defectsRepo from '../repositories/index.js';
import { isSystemAdminAsync } from '../../../rbac.js';
import { readPage, readPageSize } from '../../../http/pagination.js';
import { defectExportRows } from './defectImport.js';
import { addDefectComment, DefectCommentError } from './comments.js';
import { DEFECT_STATUS_FLOW, RESOLUTION_TYPES, OPEN_DEFECT_STATUSES } from '../domain/workflow.js';
import { getDefectDetail } from './detail.js';
import {
  ACTIVE_DEFECT_STATUSES, fail, rethrowApiError, parseJson, normalizeLabels,
  sanitizeFieldDefinitions, recordEvent, requireBug, type DefectActor,
} from './shared.js';

/* ---------------- 查询 / 元数据 ---------------- */

export async function getDefectMeta(actor: DefectActor, rawProjectId: unknown): Promise<any> {
  const projectId = Number(rawProjectId);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireBug(actor, 'bug.read', projectId);
  const [users, versions, modules, requirements, templates] = await Promise.all([
    defectsRepo.listMetaUsers(projectId),
    defectsRepo.listProjectVersions(projectId),
    defectsRepo.listProjectModules(projectId),
    defectsRepo.listProjectRequirements(projectId),
    defectsRepo.listDefectTemplates(projectId),
  ]);
  return {
    statuses: Object.keys(DEFECT_STATUS_FLOW),
    status_flow: DEFECT_STATUS_FLOW,
    severities: ['critical', 'high', 'medium', 'low'],
    priorities: ['P0', 'P1', 'P2', 'P3'],
    types: ['functional', 'ui', 'performance', 'security', 'compatibility', 'data', 'other'],
    resolution_types: RESOLUTION_TYPES,
    users,
    versions,
    modules,
    requirements,
    templates: templates.map((row) => ({
      ...row,
      fields: parseJson(row.fields, {}),
      custom_fields: parseJson(row.custom_fields, []),
    })),
  };
}

export async function createDefectTemplate(actor: DefectActor, body: Record<string, any>): Promise<{ id: number }> {
  const projectId = Number(body?.project_id);
  const name = String(body?.name || '').trim();
  if (!projectId || !name) fail(400, '项目与模板名称必填');
  const id = await defectsRepo.insertDefectTemplate({
    projectId,
    name,
    defectType: body?.defect_type || null,
    fields: JSON.stringify(body?.fields || {}),
    customFields: JSON.stringify(sanitizeFieldDefinitions(body?.custom_fields)),
    createdByUserId: actor?.id || null,
  });
  return { id };
}

export async function updateDefectTemplate(body: Record<string, any>, templateId: number): Promise<{ ok: true }> {
  const changes = await defectsRepo.updateDefectTemplate({
    id: templateId,
    name: body?.name?.trim() || null,
    defectType: body?.defect_type || null,
    fields: body?.fields ? JSON.stringify(body.fields) : null,
    customFields: body?.custom_fields !== undefined ? JSON.stringify(sanitizeFieldDefinitions(body.custom_fields)) : null,
    updatedAt: now(),
  });
  if (!changes) fail(404, '模板不存在');
  return { ok: true };
}

export async function deleteDefectTemplate(templateId: number): Promise<{ ok: true }> {
  const changes = await defectsRepo.deleteDefectTemplate(templateId);
  if (!changes) fail(404, '模板不存在');
  return { ok: true };
}

export async function getDefectOverview(actor: DefectActor, rawProjectId: unknown): Promise<any> {
  const projectId = Number(rawProjectId);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireBug(actor, 'bug.read', projectId);
  const [rows, counts, deleted] = await Promise.all([
    defectsRepo.listDefectStatusCounts(projectId),
    defectsRepo.getDefectOverviewCounts(projectId, actor!.id, OPEN_DEFECT_STATUSES, ACTIVE_DEFECT_STATUSES),
    defectsRepo.countDeletedDefects(projectId),
  ]);
  return {
    by_status: Object.fromEntries(rows.map((row) => [row.status, row.count])),
    open: Number(counts.open || 0),
    unassigned: Number(counts.unassigned || 0),
    overdue: Number(counts.overdue || 0),
    due_soon: Number(counts.due_soon || 0),
    mine: Number(counts.mine || 0),
    pending_confirmation: Number(counts.pending_confirmation || 0),
    pending_verification: Number(counts.pending_verification || 0),
    closed: Number(counts.closed || 0),
    deleted: Number(deleted || 0),
  };
}

export async function getDefectBoard(actor: DefectActor, query: Record<string, any>): Promise<any> {
  const projectId = Number(query?.project_id);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireBug(actor, 'bug.read', projectId);
  const statuses = Object.keys(DEFECT_STATUS_FLOW);
  const rows = await defectsRepo.listDefectBoardRows({
    projectId,
    view: query?.view ? String(query.view) : undefined,
    keyword: query?.keyword ? String(query.keyword) : undefined,
    userId: actor!.id,
    openStatuses: OPEN_DEFECT_STATUSES,
  });
  const columns = Object.fromEntries(statuses.map((status) => [
    status,
    { status, count: rows.filter((row) => row.status === status).length, rows: rows.filter((row) => row.status === status) },
  ]));
  return { columns, statuses };
}

export async function listDefectViews(actor: DefectActor, rawProjectId: unknown): Promise<any[]> {
  const projectId = Number(rawProjectId);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireBug(actor, 'bug.read', projectId);
  const rows = await defectsRepo.listFilterViews(projectId, actor!.id);
  return rows.map((row) => ({ ...row, filters: parseJson(row.filters, {}) }));
}

export async function getDefectAnalytics(actor: DefectActor, rawProjectId: unknown, query: Record<string, any>): Promise<any> {
  const projectId = Number(rawProjectId);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireBug(actor, 'bug.read', projectId);
  const filters: defectsRepo.DefectAnalyticsFilters = {
    projectId,
    dateFrom: query?.start_date ? String(query.start_date) : null,
    dateTo: query?.end_date ? String(query.end_date) : null,
    versionId: query?.version_id ? Number(query.version_id) : null,
  };
  const activeStatuses = ACTIVE_DEFECT_STATUSES;
  return {
    by_status: await defectsRepo.countDefectsGroupedBy(filters, 'status'),
    by_severity: await defectsRepo.countDefectsGroupedBy(filters, 'severity'),
    by_priority: await defectsRepo.countDefectsGroupedBy(filters, 'priority'),
    trend: await defectsRepo.getDefectTrend(filters),
    timing: await defectsRepo.getDefectTiming(filters),
    counters: await defectsRepo.getDefectCounters(filters, activeStatuses),
    by_version: await defectsRepo.listDefectCountsByVersion(projectId),
    reporter_resolver: await defectsRepo.listReporterResolverMatrix(filters),
  };
}

export async function createDefectView(actor: DefectActor, body: Record<string, any>): Promise<{ id: number }> {
  const name = String(body?.name || '').trim();
  const projectId = Number(body?.project_id);
  if (!name || !projectId) fail(400, '项目与视图名称必填');
  await requireBug(actor, 'bug.read', projectId);
  const scope = await isSystemAdminAsync(actor?.id ?? 0) && body?.scope === 'shared' ? 'shared' : 'private';
  const id = await defectsRepo.insertFilterView({
    projectId,
    ownerUserId: actor!.id,
    name,
    filters: JSON.stringify(body?.filters || {}),
    scope,
    createdBy: actor?.display_name || actor?.username || '',
  });
  return { id };
}

export async function updateDefectView(actor: DefectActor, viewId: number, body: Record<string, any>): Promise<{ ok: true }> {
  const scope = await isSystemAdminAsync(actor?.id ?? 0) && body?.scope === 'shared' ? 'shared' : 'private';
  const changes = await defectsRepo.updateFilterView({
    id: viewId,
    ownerUserId: actor!.id,
    name: body?.name?.trim() || null,
    filters: body?.filters ? JSON.stringify(body.filters) : null,
    scope,
  });
  if (!changes) fail(404, '视图不存在或无权修改');
  return { ok: true };
}

export async function deleteDefectView(actor: DefectActor, viewId: number): Promise<{ ok: true }> {
  const changes = await defectsRepo.deleteFilterView(viewId, actor!.id);
  if (!changes) fail(404, '视图不存在或无权删除');
  return { ok: true };
}

export async function findDuplicateDefects(actor: DefectActor, query: Record<string, any>): Promise<{ rows: any[] }> {
  const projectId = Number(query?.project_id);
  const keyword = String(query?.keyword || '').trim();
  const excludeId = Number(query?.exclude_id || 0);
  if (!projectId || keyword.length < 2) return { rows: [] };
  await requireBug(actor, 'bug.read', projectId);
  const rows = await defectsRepo.listDuplicateCandidates(projectId, excludeId, keyword);
  return { rows };
}

export async function listDefects(actor: DefectActor, query: Record<string, any>): Promise<any> {
  const projectId = Number(query?.project_id);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireBug(actor, 'bug.read', projectId);
  let viewFilters: Record<string, any> = {};
  if (query?.view_id) {
    const view = await defectsRepo.findFilterView(Number(query.view_id), projectId, actor!.id);
    if (view) viewFilters = parseJson(view.filters, {});
  }
  const sourceQuery: Record<string, any> = { ...viewFilters, ...query };
  let deleted = false;
  if (String(sourceQuery.deleted) === '1') {
    if (actor?.role !== 'admin') fail(403, '只有管理员可以查看已删除缺陷');
    deleted = true;
  }
  const csvQuery = (key: string) => String(sourceQuery[key] || '').split(',').map((item) => item.trim()).filter(Boolean);
  const createdFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(sourceQuery.created_from || '')) ? String(sourceQuery.created_from) : '';
  const createdTo = /^\d{4}-\d{2}-\d{2}$/.test(String(sourceQuery.created_to || '')) ? String(sourceQuery.created_to) : '';
  const page = readPage(sourceQuery.page);
  const pageSize = readPageSize(sourceQuery.page_size, { fallback: 50, max: 100 });
  const sortBy = String(sourceQuery.sort_by || sourceQuery.sort || 'default');
  const sortOrder = String(sourceQuery.sort_order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const result = await defectsRepo.queryDefectPage({
    projectId,
    deleted,
    defectId: sourceQuery.defect_id ? Number(sourceQuery.defect_id) : undefined,
    keyword: sourceQuery.keyword ? String(sourceQuery.keyword) : undefined,
    statuses: csvQuery('status'),
    severities: csvQuery('severity'),
    priorities: csvQuery('priority'),
    defectTypes: csvQuery('defect_type'),
    sources: csvQuery('source'),
    resolutionTypes: csvQuery('resolution_type'),
    reporterUserId: sourceQuery.reporter_user_id ? Number(sourceQuery.reporter_user_id) : undefined,
    verifierUserId: sourceQuery.verifier_user_id ? Number(sourceQuery.verifier_user_id) : undefined,
    versionId: sourceQuery.version_id ? Number(sourceQuery.version_id) : undefined,
    label: sourceQuery.label ? String(sourceQuery.label) : undefined,
    createdFrom,
    createdTo,
    due: sourceQuery.due ? String(sourceQuery.due) : undefined,
    view: sourceQuery.view ? String(sourceQuery.view) : undefined,
    userId: actor!.id,
    sortBy,
    sortOrder,
    pageSize,
    offset: (page - 1) * pageSize,
  }, OPEN_DEFECT_STATUSES, ACTIVE_DEFECT_STATUSES);
  return {
    total: result.total,
    page,
    page_size: pageSize,
    rows: result.rows.map((row) => ({ ...row, labels: normalizeLabels(parseJson(row.labels, [])) })),
  };
}

/* ---------------- 导出 ---------------- */

export async function exportDefects(actor: DefectActor, query: Record<string, any>): Promise<{ body: Buffer | string; contentType: string; contentDisposition: string }> {
  const projectId = Number(query?.project_id);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireBug(actor, 'bug.export', projectId);
  const format = ['xlsx', 'csv'].includes(String(query?.format)) ? String(query.format) : 'xlsx';
  const status = String(query?.status || '');
  const keyword = String(query?.keyword || '').trim();
  const rows = await defectsRepo.listDefectExportRows(projectId, status ? status.split(',') : [], keyword);
  const data = defectExportRows(rows);
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  if (format === 'csv') {
    return {
      contentType: 'text/csv; charset=utf-8',
      contentDisposition: `attachment; filename="defects.csv"; filename*=UTF-8''${encodeURIComponent(`缺陷导出_${stamp}.csv`)}`,
      body: '\uFEFF' + Papa.unparse(data, { header: true }),
    };
  }
  const worksheet = XLSX.utils.json_to_sheet(data);
  worksheet['!cols'] = data.length ? Object.keys(data[0]).map((key) => ({ wch: Math.min(Math.max(key.length * 2 + 2, 10), 46) })) : [];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, '缺陷');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  return {
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    contentDisposition: `attachment; filename="defects.xlsx"; filename*=UTF-8''${encodeURIComponent(`缺陷导出_${stamp}.xlsx`)}`,
    body: buffer,
  };
}

/* ---------------- 评论 / 链接 ---------------- */

export async function listDefectComments(actor: DefectActor, defectId: number): Promise<any[]> {
  const projectId = await defectsRepo.findDefectProjectId(defectId);
  if (!projectId) fail(404, '缺陷不存在');
  await requireBug(actor, 'bug.read', projectId);
  const rows = await defectsRepo.listDefectComments(defectId);
  return rows.map((row) => ({ ...row, attachments: parseJson(row.attachments, []) }));
}

export async function addDefectCommentForActor(actor: DefectActor, defectId: number, body: Record<string, any>): Promise<any> {
  const projectId = await defectsRepo.findDefectProjectId(defectId);
  if (!projectId) fail(404, '缺陷不存在');
  // 评论是协作写操作：项目访客只有 bug.read，不得到他人缺陷下留言。
  await requireBug(actor, 'bug.create', projectId);
  try {
    return await addDefectComment(defectId, body || {}, actor || {});
  } catch (error) {
    if (error instanceof DefectCommentError) {
      throw new ApiError(error.status, String(error.payload.error || '评论失败'), error.payload);
    }
    throw error;
  }
}

export async function addDefectLink(actor: DefectActor, defectId: number, body: Record<string, any>): Promise<any> {
  const projectId = await defectsRepo.findDefectProjectId(defectId);
  if (!projectId) fail(404, '缺陷不存在');
  await requireBug(actor, 'bug.create', projectId);
  const kind = String(body?.kind || '');
  const targetId = Number(body?.target_id);
  if (!targetId) fail(400, '关联对象不存在');
  try {
    if (kind === 'case') {
      if (!(await defectsRepo.caseExistsInProject(targetId, projectId))) throw new Error('用例不属于当前项目');
      const relationType = String(body?.relation_type || 'relates');
      const allowed = ['found_by', 'blocks', 'relates', 'duplicates'];
      if (!allowed.includes(relationType)) throw new Error(`关联类型仅支持：${allowed.join('、')}`);
      await defectsRepo.insertDefectCase(defectId, targetId, relationType);
    } else if (kind === 'execution') {
      if (!(await defectsRepo.execRecordExistsInProject(targetId, projectId))) throw new Error('执行记录不属于当前项目');
      await defectsRepo.insertDefectExecRecord(defectId, targetId);
    } else if (kind === 'version') {
      if (!(await defectsRepo.versionExistsInProject(targetId, projectId))) throw new Error('版本不属于当前项目');
      await defectsRepo.insertDefectVersion(defectId, targetId);
    } else if (kind === 'requirement') {
      if (!(await defectsRepo.requirementExistsInProject(targetId, projectId))) throw new Error('需求不属于当前项目');
      await defectsRepo.insertDefectRequirement(defectId, targetId, null);
    } else if (kind === 'requirement_point') {
      if (!(await defectsRepo.requirementPointExistsInProject(targetId, projectId))) throw new Error('需求点不属于当前项目');
      await defectsRepo.insertRequirementPointLink(defectId, targetId);
    } else {
      fail(400, '不支持的关联类型');
    }
    await recordEvent(defectId, actor?.id, 'link_added', null, { kind, target_id: targetId });
    return await getDefectDetail(defectId);
  } catch (error: unknown) {
    rethrowApiError(error, 400, '添加关联失败');
  }
}

export async function removeDefectLink(actor: DefectActor, defectId: number, kind: string, targetId: number): Promise<any> {
  const projectId = await defectsRepo.findDefectProjectId(defectId);
  if (!projectId) fail(404, '缺陷不存在');
  await requireBug(actor, 'bug.create', projectId);
  const supported = await defectsRepo.deleteDefectLink(kind, defectId, targetId);
  if (!supported) fail(400, '不支持的关联类型');
  await recordEvent(defectId, actor?.id, 'link_removed', { kind, target_id: targetId }, null);
  return await getDefectDetail(defectId);
}
