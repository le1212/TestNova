import { actorName, parseIsoFilter, parseJsonArray, positiveId, requireId, requireProject } from './gitlabShared.js';
export * from './gitlabConnections.js';
export * from './gitlabSettings.js';

/**
 * GitLab 变更回归应用服务：连接/仓库管理、推送历史与候选评审、匹配规则、回归批次编排、
 * 需求点路径映射、同步设置与运行记录、项目概览。
 * 数据访问全部下沉到 repositories/gitlab.ts；本文件不含 SQL，事务只用 asyncDb.tx。
 * 同步、批次、基线、匹配等既有能力继续复用 services/gitlab/*、services/regression/*。
 */
import { fail } from '../errors.js';
import { asyncDb } from '../db.js';
import type { AuthedUser } from '../auth.js';
import { isSystemAdminAsync } from '../rbac.js';
import { readPage, readPageSize } from '../http/pagination.js';
import { logAudit } from '../modules/platform/public.js';
import { createRegressionBatch, listRegressionBatches, aggregateCandidatesByPushes } from './regression/batches.js';
import { batchScenarioSummary, launchBatchScenarioRun } from './regression/automation.js';
import { enqueueScenarioRun } from '../modules/automation/index.js';
import { evaluateRoundExitCriteria } from '../modules/execution/public.js';
import { runCapability } from '../ai/capabilities/index.js';
import type { CapabilityContext } from '../ai/capabilities/index.js';
import * as gitlabRepo from '../repositories/gitlab.js';
import { findModuleInProject } from '../modules/modtree/public.js';
import * as regressionRepo from '../repositories/regression.js';
function capabilityContext(actor: AuthedUser, payload: unknown): CapabilityContext {
  const input = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  return {
    projectId: 0,
    userKey: actor.id,
    userName: actor.display_name || actor.username,
    userRole: actor.role,
    database: asyncDb,
    payload: input,
    audit: (action, detail, projectId) => logAudit(
      actor.display_name || actor.username,
      action,
      `project:${projectId}`,
      detail,
    ),
  };
}

/* ---------------- 推送历史 ---------------- */

export async function listPushes(
  actor: AuthedUser,
  query: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const all = String(query.all || '') === '1';
  const projectId = positiveId(query.project_id);
  if (all) {
    if (!await isSystemAdminAsync(actor.id)) fail(403, '只有系统管理员可以查看全部项目推送');
  } else {
    await requireProject(actor, projectId);
  }
  const repositoryId = positiveId(query.repository_id);
  if (repositoryId) {
    const repo = await gitlabRepo.findRepositoryProjectId(repositoryId);
    if (!repo) fail(404, '仓库不存在');
    if (!all && Number(repo.project_id) !== projectId) fail(400, '仓库不属于当前项目');
  }
  const from = parseIsoFilter(query.from, '开始时间');
  const to = parseIsoFilter(query.to, '结束时间');
  const page = readPage(query.page, 1);
  const pageSize = readPageSize(query.page_size, { fallback: 20, max: 100 });
  const result = await gitlabRepo.listPushPage({
    projectId: all ? null : projectId,
    repositoryId,
    author: String(query.author || '').trim(),
    branch: String(query.branch || '').trim(),
    keyword: String(query.q || '').trim(),
    from,
    to,
    hasPending: String(query.has_pending || '') === '1',
  }, page, pageSize);
  return { total: result.total, page, page_size: pageSize, rows: result.rows };
}

export async function getPushDetail(actor: AuthedUser, rawId: unknown): Promise<Record<string, unknown>> {
  const id = requireId(rawId, '推送 ID 不正确');
  const push = await gitlabRepo.findPushDetail(id);
  if (!push) fail(404, '推送不存在');
  await requireProject(actor, Number(push.project_id));
  const commits = await gitlabRepo.listPushCommits(id);
  const files = await gitlabRepo.listPushFiles(id);
  const candidates = await gitlabRepo.listPushCandidates(id);
  return {
    push: {
      ...push,
      files_complete: Boolean(push.files_complete),
      superseded: Boolean(push.superseded),
    },
    commits,
    files,
    candidates: candidates.map(({ reasons_json, ...row }) => ({
      ...row,
      reasons: parseJsonArray(reasons_json),
    })),
  };
}

export async function updateCandidate(
  actor: AuthedUser,
  rawId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true; id: number; status: string }> {
  const id = requireId(rawId, '候选 ID 不正确');
  const status = String(body?.status || '');
  if (!['pending', 'accepted', 'rejected'].includes(status)) fail(400, '候选状态不正确');
  const candidate = await gitlabRepo.findCandidateWithProject(id);
  if (!candidate) fail(404, '候选不存在');
  await requireProject(actor, Number(candidate.project_id), 'execution.write');
  await gitlabRepo.updateCandidateStatus(id, status);
  return { ok: true, id, status };
}

export async function aggregateCandidates(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<unknown> {
  const projectId = positiveId(body?.project_id);
  await requireProject(actor, projectId);
  const rawPushIds = Array.isArray(body?.push_ids) ? body.push_ids : [];
  const pushIds = [...new Set(rawPushIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!pushIds.length) fail(400, '请选择推送');
  if (pushIds.length > 100) fail(400, '单次最多汇总 100 条推送');
  const validPushIds = await gitlabRepo.listValidPushIds(projectId!, pushIds);
  if (validPushIds.length !== pushIds.length) fail(404, '部分推送不属于当前项目或已被清理，请刷新后重试');
  return aggregateCandidatesByPushes(asyncDb, projectId!, pushIds);
}

export async function bulkUpdateCandidates(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true; updated: number; status: string }> {
  const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  const status = String(body?.status || '');
  if (!ids.length) fail(400, '请选择候选');
  if (ids.length > 500) fail(400, '单次最多处理 500 条候选');
  if (!['pending', 'accepted', 'rejected'].includes(status)) fail(400, '候选状态不正确');
  const rows = await gitlabRepo.listCandidatesWithProject(ids);
  if (rows.length !== ids.length) fail(404, '部分候选不存在，请刷新后重试');
  const projectIds = [...new Set(rows.map((row) => Number(row.project_id)))];
  for (const projectId of projectIds) await requireProject(actor, projectId, 'execution.write');
  await asyncDb.tx(async (tx) => {
    for (const row of rows) {
      await gitlabRepo.updateCandidateStatus(Number(row.id), status, tx);
    }
  });
  return { ok: true, updated: rows.length, status };
}

export async function analyzePush(actor: AuthedUser, rawId: unknown): Promise<unknown> {
  const id = requireId(rawId, '推送 ID 不正确');
  const push = await gitlabRepo.findPushProject(id);
  if (!push) fail(404, '推送不存在');
  await requireProject(actor, Number(push.project_id), 'execution.write');
  try {
    const result = await runCapability('regression-match', { push_id: id }, capabilityContext(actor, { push_id: id }));
    await gitlabRepo.updatePushAnalysis(id, 'complete', null);
    return result.data;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await gitlabRepo.updatePushAnalysis(id, 'failed', message.slice(0, 500));
    fail(400, `AI 分析失败：${message}`);
  }
}

export async function bulkAnalyzePushes(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<{ analyzed: number; candidates: number; created: number; errors: string[] }> {
  const ids = [...new Set((Array.isArray(body?.push_ids) ? body.push_ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) fail(400, '请选择推送');
  if (ids.length > 100) fail(400, '单次最多分析 100 条推送');
  const rows = await gitlabRepo.listPushesWithProject(ids);
  if (rows.length !== ids.length) fail(404, '部分推送不存在，请刷新后重试');
  const projectIds = [...new Set(rows.map((row) => Number(row.project_id)))];
  for (const projectId of projectIds) await requireProject(actor, projectId, 'execution.write');
  let candidates = 0;
  let created = 0;
  const errors: string[] = [];
  for (const row of rows) {
    try {
      const result = await runCapability(
        'regression-match',
        { push_id: Number(row.id) },
        capabilityContext(actor, { push_id: Number(row.id) }),
      );
      const analyzed = result.data as { candidates: number; created: number };
      candidates += analyzed.candidates;
      created += analyzed.created;
      await gitlabRepo.updatePushAnalysis(Number(row.id), 'complete', null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`推送 #${row.id}：${message}`);
      await gitlabRepo.updatePushAnalysis(Number(row.id), 'failed', message.slice(0, 500));
    }
  }
  return { analyzed: rows.length, candidates, created, errors };
}

/* ---------------- 匹配规则 ---------------- */

interface RuleInput {
  rule_type: 'case_tag';
  pattern: string;
  module_id: number | null;
  repository_id: number | null;
  include_subtree: boolean;
  priority: number;
  enabled: boolean;
  note: string;
}

/** AI 匹配为主通道后，规则只剩「用例标签筛选」一种：把打了特定标签的用例常驻候选。 */
async function normalizeRuleInput(body: Record<string, unknown> | undefined, projectId: number): Promise<RuleInput> {
  const ruleType = String(body?.rule_type || 'case_tag');
  if (ruleType !== 'case_tag') fail(400, '匹配已由 AI 完成，仅支持「用例标签」规则；路径/提交规则已退役');
  const pattern = String(body?.pattern || '').trim();
  if (!pattern) fail(400, '标签名不能为空');
  if (pattern.length > 100) fail(400, '标签名不能超过 100 字符');
  const moduleProvided = body?.module_id !== undefined && body?.module_id !== null && body?.module_id !== '';
  const moduleId = moduleProvided ? positiveId(body?.module_id) : null;
  if (moduleProvided && !moduleId) fail(400, '目标模块不正确');
  if (moduleId) {
    const module = await findModuleInProject(moduleId, projectId);
    if (!module) fail(400, '目标模块不属于当前项目');
  }
  const repositoryProvided = body?.repository_id !== undefined && body?.repository_id !== null && body?.repository_id !== '';
  const repositoryId = repositoryProvided ? positiveId(body?.repository_id) : null;
  if (repositoryProvided && !repositoryId) fail(400, '适用仓库不正确');
  if (repositoryId) {
    const repo = await gitlabRepo.findRepositoryInProject(repositoryId, projectId);
    if (!repo) fail(400, '仓库不属于当前项目');
  }
  const priorityValue = body?.priority === undefined ? 100 : Number(body.priority);
  if (!Number.isFinite(priorityValue)) fail(400, '优先级必须是数字');
  return {
    rule_type: 'case_tag',
    pattern,
    module_id: moduleId,
    repository_id: repositoryId,
    include_subtree: body?.include_subtree === undefined ? true : Boolean(body.include_subtree),
    priority: Math.max(0, Math.min(1000, Math.round(priorityValue))),
    enabled: body?.enabled === undefined ? true : Boolean(body.enabled),
    note: String(body?.note || '').trim().slice(0, 500),
  };
}

export async function listRules(actor: AuthedUser, rawProjectId: unknown): Promise<Array<Record<string, unknown>>> {
  const projectId = positiveId(rawProjectId);
  await requireProject(actor, projectId);
  const rows = await gitlabRepo.listRuleRows(projectId!);
  return rows.map((row) => ({ ...row, enabled: Boolean(row.enabled), include_subtree: Boolean(row.include_subtree) }));
}

export async function createRule(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const projectId = positiveId(body?.project_id);
  await requireProject(actor, projectId, 'case.write');
  const input = await normalizeRuleInput(body, projectId!);
  const id = await gitlabRepo.insertRule({
    projectId: projectId!,
    repositoryId: input.repository_id,
    ruleType: input.rule_type,
    pattern: input.pattern,
    moduleId: input.module_id,
    includeSubtree: input.include_subtree,
    priority: input.priority,
    enabled: input.enabled,
    note: input.note || null,
    createdByUserId: actor.id,
  });
  logAudit(actorName(actor), 'regression_rule_create', `regression_rule:${id}`, `${input.rule_type}=${input.pattern}`);
  return { id, ...input };
}

export async function updateRule(
  actor: AuthedUser,
  rawId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const id = requireId(rawId, '规则 ID 不正确');
  const current = await gitlabRepo.findRuleById(id);
  if (!current) fail(404, '规则不存在');
  await requireProject(actor, Number(current.project_id), 'case.write');
  const input = await normalizeRuleInput(
    { ...current, ...body, project_id: current.project_id },
    Number(current.project_id),
  );
  await gitlabRepo.updateRule(id, {
    repositoryId: input.repository_id,
    ruleType: input.rule_type,
    pattern: input.pattern,
    moduleId: input.module_id,
    includeSubtree: input.include_subtree,
    priority: input.priority,
    enabled: input.enabled,
    note: input.note || null,
  });
  logAudit(actorName(actor), 'regression_rule_update', `regression_rule:${id}`, `${input.rule_type}=${input.pattern}`);
  return { id, ...input };
}

export async function deleteRule(actor: AuthedUser, rawId: unknown): Promise<{ ok: true }> {
  const id = requireId(rawId, '规则 ID 不正确');
  const current = await gitlabRepo.findRuleById(id);
  if (!current) fail(404, '规则不存在');
  await requireProject(actor, Number(current.project_id), 'case.write');
  await gitlabRepo.deleteRule(id);
  logAudit(actorName(actor), 'regression_rule_delete', `regression_rule:${id}`, `${current.rule_type}=${current.pattern}`);
  return { ok: true };
}

/* ---------------- 回归批次 ---------------- */

export async function createBatch(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<unknown> {
  const projectId = positiveId(body?.project_id);
  await requireProject(actor, projectId, 'execution.write');
  try {
    const result = await createRegressionBatch({
      projectId: projectId!,
      versionId: Number(body?.version_id),
      name: String(body?.name || ''),
      goal: String(body?.goal || ''),
      caseIds: Array.isArray(body?.case_ids) ? body.case_ids : [],
      pushIds: Array.isArray(body?.push_ids) ? body.push_ids : [],
      scopeEndpoints: Array.isArray(body?.scope_endpoints) ? body.scope_endpoints.map(Number).filter(Boolean) : [],
      exitCriteria: body?.exit_criteria == null ? null : String(body.exit_criteria),
      createdByUserId: actor.id,
      createdByName: actorName(actor),
    }, asyncDb);
    logAudit(
      actorName(actor),
      'regression_batch_create',
      `regression_batch:${result.batch_id}`,
      `${result.case_count} 条用例，${result.push_count} 条推送，轮次 #${result.round_id}`,
    );
    return result;
  } catch (error) {
    fail(400, error instanceof Error ? error.message : '创建回归批次失败');
  }
}

export async function listBatches(actor: AuthedUser, rawProjectId: unknown): Promise<unknown> {
  const projectId = positiveId(rawProjectId);
  await requireProject(actor, projectId);
  return listRegressionBatches(asyncDb, projectId!, 100);
}

export async function getBatch(actor: AuthedUser, rawId: unknown): Promise<Record<string, unknown>> {
  const id = requireId(rawId, '批次 ID 不正确');
  const batch = await gitlabRepo.findBatchDetail(id);
  if (!batch) fail(404, '回归批次不存在');
  await requireProject(actor, Number(batch.project_id));
  const pushes = await gitlabRepo.listBatchPushes(id);
  const cases = await gitlabRepo.listBatchCases(id);
  const round = await gitlabRepo.findRoundById(Number(batch.round_id));
  const exit = round ? await evaluateRoundExitCriteria(asyncDb, round) : null;
  return { batch, pushes, cases, exit };
}

export async function getBatchAutomation(actor: AuthedUser, rawId: unknown): Promise<unknown> {
  const id = requireId(rawId, '批次 ID 不正确');
  const batch = await regressionRepo.findBatchProjectId(id);
  if (!batch) fail(404, '回归批次不存在');
  await requireProject(actor, Number(batch.project_id));
  return batchScenarioSummary(id);
}

export async function runBatchAutomation(
  actor: AuthedUser,
  rawId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const id = requireId(rawId, '批次 ID 不正确');
  const batch = await regressionRepo.findBatchProjectId(id);
  if (!batch) fail(404, '回归批次不存在');
  await requireProject(actor, Number(batch.project_id), 'case.write');
  const launched = await launchBatchScenarioRun(id, actor.id, { environment: String(body?.environment || '') });
  if (!launched.queued || !launched.run_id) fail(400, launched.message);
  const enqueued = enqueueScenarioRun(launched.run_id);
  if (enqueued === 'rejected') fail(409, '自动化运行排队已满，请稍后重试');
  logAudit(
    actorName(actor),
    'regression_batch_automation',
    `regression_batch:${id}`,
    `触发 ${launched.scenario_count} 个自动化场景，运行 #${launched.run_id}`,
  );
  return { run_id: launched.run_id, scenario_count: launched.scenario_count, status: 'queued' };
}
