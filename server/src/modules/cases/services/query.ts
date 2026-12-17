/** 用例查询用例：列表/导航/标签/作者/元数据/筛选视图/查重/批量内容。 */
import { asyncDb, now } from '../../../db.js';
import { queryCases, queryCaseIds, queryCaseNavList, type CaseFilter } from './filter.js';
import { CASE_STATUSES, CASE_TYPES, PRIORITIES } from './update.js';
import { readPage, readPageSize } from '../../../http/pagination.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { findTitleDuplicateHit } from './caseReuse.js';
import { findSimilarCases, findSimilarCaseGroups, normalizeSteps, type SimilarCaseHit } from './caseSimilarity.js';
import * as casesRepo from '../repositories/index.js';
import { assertCaseIds, assertPermission, fail, type CaseActor } from './shared.js';

export function parseCaseFilter(query: Record<string, any>): CaseFilter {
  return {
    keyword: query.keyword as string,
    module_ids: query.module_ids ? String(query.module_ids).split(',').map(Number) : undefined,
    no_module: query.no_module === '1' || query.no_module === 'true',
    endpoint_ids: query.endpoint_ids ? String(query.endpoint_ids).split(',').map(Number) : undefined,
    business_domain_ids: query.business_domain_ids ? String(query.business_domain_ids).split(',').map(Number) : undefined,
    priorities: query.priorities ? String(query.priorities).split(',') : undefined,
    types: query.types ? String(query.types).split(',') : undefined,
    tags: query.tags ? String(query.tags).split(',') : undefined,
    statuses: query.statuses ? String(query.statuses).split(',') : undefined,
    authors: query.authors ? String(query.authors).split(',') : undefined,
    author_user_ids: query.author_user_ids ? String(query.author_user_ids).split(',').map(Number) : undefined,
    exec_status: query.exec_status as string,
    has_requirement: query.has_requirement === 'yes' || query.has_requirement === 'no' ? (query.has_requirement as 'yes' | 'no') : undefined,
    has_scenario: query.has_scenario === 'yes' || query.has_scenario === 'no' ? (query.has_scenario as 'yes' | 'no') : undefined,
    scenario_ids: query.scenario_ids ? String(query.scenario_ids).split(',').map(Number).filter(Number.isInteger) : undefined,
    version_id: query.version_id ? Number(query.version_id) : undefined,
    round_id: query.round_id ? Number(query.round_id) : undefined,
    page: readPage(query.page),
    page_size: readPageSize(query.page_size, { fallback: 50, max: 100000 }),
  };
}

export async function listCases(actor: CaseActor | undefined, query: Record<string, any>) {
  const filter = parseCaseFilter(query);
  const projectId = query.project_id ? Number(query.project_id) : undefined;
  await assertPermission(actor, 'case.read', projectId);
  return await queryCases(filter, projectId);
}

export async function listCaseIds(actor: CaseActor | undefined, query: Record<string, any>) {
  const projectId = Number(query.project_id);
  if (!projectId) fail(400, '缺少项目 ID');
  await assertPermission(actor, 'case.read', projectId);
  return await queryCaseIds(parseCaseFilter(query), projectId);
}

export async function listCaseNavItems(actor: CaseActor | undefined, query: Record<string, any>) {
  const projectId = Number(query.project_id);
  if (!projectId) fail(400, '缺少项目 ID');
  await assertPermission(actor, 'case.read', projectId);
  return await queryCaseNavList(parseCaseFilter(query), projectId);
}

export async function listCaseTags(actor: CaseActor | undefined, query: Record<string, any>): Promise<string[]> {
  const projectId = Number(query.project_id);
  await assertPermission(actor, 'case.read', projectId);
  const rows = await casesRepo.listCaseTags(projectId);
  const tags = new Set<string>();
  for (const row of rows) {
    try {
      JSON.parse(row.tags!).forEach((tag: unknown) => {
        if (typeof tag === 'string' && tag) tags.add(tag);
      });
    } catch {}
  }
  return [...tags];
}

export async function listCaseAuthors(actor: CaseActor | undefined, query: Record<string, any>) {
  const projectId = Number(query.project_id);
  await assertPermission(actor, 'case.read', projectId);
  const rows = await casesRepo.listCaseAuthors();
  return rows.map((row) => ({ id: row.id, name: row.display_name || row.username }));
}

export function getCaseMeta() {
  return { priorities: PRIORITIES, statuses: CASE_STATUSES, types: CASE_TYPES };
}

/* ---------- 筛选视图 ---------- */

export async function listFilterViews(actor: CaseActor | undefined, query: Record<string, any>) {
  const projectId = Number(query.project_id);
  await assertPermission(actor, 'case.read', projectId);
  const rows = await casesRepo.listFilterViews(projectId, actor!.id);
  return rows.map((row) => ({ ...row, filters: JSON.parse(row.filters || '{}') }));
}

export async function createFilterView(actor: CaseActor | undefined, body: Record<string, any> | undefined) {
  if (!body?.project_id || !body.name?.trim()) fail(400, '项目与视图名称必填');
  const projectId = Number(body.project_id);
  await assertPermission(actor, 'case.read', projectId);
  const id = await casesRepo.insertFilterView({
    projectId,
    ownerUserId: actor!.id,
    name: body.name.trim(),
    filters: JSON.stringify(body.filters || {}),
    createdBy: actor?.display_name || actor?.username || '',
  });
  return { id };
}

export async function updateFilterView(actor: CaseActor | undefined, rawViewId: string, body: Record<string, any> | undefined) {
  const view = await casesRepo.findFilterViewProjectId(rawViewId);
  if (!view) fail(404, 'view_not_found');
  await assertPermission(actor, 'case.read', view.project_id);
  const changes = await casesRepo.updateFilterView(
    rawViewId,
    actor!.id,
    body?.name?.trim() || '',
    JSON.stringify(body?.filters || {}),
  );
  if (!changes) fail(404, '视图不存在或无权修改');
  return { ok: true };
}

export async function deleteFilterView(actor: CaseActor | undefined, rawViewId: string) {
  const view = await casesRepo.findFilterViewProjectId(rawViewId);
  if (!view) fail(404, 'view_not_found');
  await assertPermission(actor, 'case.read', view.project_id);
  const changes = await casesRepo.deleteFilterView(rawViewId, actor!.id);
  if (!changes) fail(404, '视图不存在或无权删除');
  return { ok: true };
}

export async function checkCaseTitle(actor: CaseActor | undefined, body: Record<string, any> | undefined) {
  const projectId = Number(body?.project_id);
  const title = String(body?.title || '');
  if (!projectId || !title.trim()) fail(400, '缺少项目 ID 或标题');
  await assertPermission(actor, 'case.read', projectId);
  const excludeId = Number(body?.exclude_id) > 0 ? Number(body?.exclude_id) : null;
  const duplicate = await findTitleDuplicateHit(projectId, title, excludeId);
  let similar: SimilarCaseHit | null = null;
  if (!duplicate) {
    const steps = (body?.steps ?? null) as string | string[] | null;
    similar = (await findSimilarCases(asyncDb, projectId, [{
      title,
      precondition: body?.precondition ?? null,
      steps,
      expected: body?.expected ?? null,
    }], { excludeIds: excludeId ? [excludeId] : [] }))[0] ?? null;
  }
  return { duplicate, similar };
}

export async function listCaseDuplicates(actor: CaseActor | undefined, query: Record<string, any>) {
  const projectId = Number(query.project_id);
  if (!projectId) fail(400, '缺少项目 ID');
  await assertPermission(actor, 'case.read', projectId);
  const groups = await casesRepo.listDuplicateTitleGroups(projectId);
  const out = [];
  for (const group of groups) {
    const rows = await casesRepo.listCasesByTrimmedTitle(projectId, group.title);
    out.push({
      title: group.title,
      count: rows.length,
      cases: rows.map((row) => ({
        id: row.id,
        external_id: row.external_id,
        priority: row.priority,
        module: [row.module1_name, row.module2_name, row.module3_name].filter(Boolean).join(' / ') || '未分类',
        created_at: row.created_at,
        updated_at: row.updated_at,
      })),
    });
  }
  const similar = await findSimilarCaseGroups(asyncDb, projectId);
  return {
    total: out.reduce((sum, group) => sum + group.count - 1, 0),
    groups: out,
    similar_total: similar.total_redundant,
    similar_groups: similar.groups,
  };
}

export async function listCaseBatchContent(actor: CaseActor | undefined, body: Record<string, any> | undefined) {
  const rawIds: unknown[] = Array.isArray(body?.ids) ? body.ids : [];
  const ids = [...new Set(rawIds.map((value) => Number(value)).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return { rows: [] };
  await assertCaseIds(actor, ids, 'case.read');
  const rows = await casesRepo.listCaseContentsByIds(ids);
  return {
    rows: rows.map((row) => ({
      id: row.id,
      precondition: row.precondition,
      steps: normalizeSteps(row.steps),
      expected: row.expected,
    })),
  };
}

export async function bulkUpdateCaseStatus(actor: CaseActor | undefined, body: Record<string, any> | undefined) {
  const ids = (body?.ids || []).map(Number);
  await assertCaseIds(actor, ids, 'case.write');
  const status = body?.status;
  if (ids.length && CASE_STATUSES.includes(status)) {
    await casesRepo.updateCasesStatusByIds(ids, status, now());
    const projects = await casesRepo.listDistinctProjectIdsByCaseIds(ids);
    projects.forEach((project) => scheduleProjectIndex(project.project_id));
  }
  return { ok: true };
}
