/**
 * 自动化测试域应用服务：场景/版本、用例软链接、运行中心、定时任务、环境、项目设置与登录态资产。
 * 业务规则、权限校验、审计与事务边界都在本层；数据访问全部下沉到 repositories/automation.ts，本文件不含 SQL。
 * 运行编排继续复用 scenarioRunLaunch / scenarioRunner / automationSchedule，不重复实现第二套规则。
 */
import type { AuthedUser } from '../../../auth.js';
import { asyncDb, now } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../../../rbac.js';
import { decryptVariables, encryptVariables, type JsonRecord } from './automationShared.js';
import { launchScenarioRun } from './runLaunch.js';
import {
  checksumOf, enqueueScenarioRun, normalizeScenarioSource, runScenarioPreview,
  type ScenarioFormat,
} from './scenarioRunner.js';
import { settleRejectedScenarioRun } from './runInterrupt.js';
import * as automationRepo from '../repositories/scenarios.js';
import * as automationRuns from '../repositories/runs.js';
import * as automationSchedule from '../repositories/schedules.js';
import { assertProjectPermission, canProject, fail, type AutomationPermission } from './orchestratorShared.js';
export type { AutomationPermission } from './orchestratorShared.js';
export { createSchedule, deleteScheduleForActor, listSchedules, previewSchedule, runScheduleNow, toggleSchedule, updateScheduleForActor } from './orchestratorSchedules.js';

export type ScenarioListQuery = {
  format: string;
  keyword: string;
  status: string;
};

/* ---------- 场景 ---------- */

function serializeScenario(
  scenario: automationRepo.ScenarioRow,
  revision: automationRepo.ScenarioRevisionRow | undefined,
  includeSource = false,
) {
  return {
    ...scenario,
    revision_id: revision?.id || null,
    revision_no: revision?.version_no || 0,
    ...(includeSource ? { source: revision?.source || '' } : {}),
  };
}

async function requireScenario(
  actor: AuthedUser,
  scenarioId: number,
  permission: AutomationPermission,
): Promise<automationRepo.ScenarioRow> {
  const scenario = await automationRepo.findScenarioById(scenarioId);
  if (!scenario) fail(404, { error: 'scenario_not_found' });
  await assertProjectPermission(actor, scenario.project_id, permission);
  return scenario;
}

/** 写入新版本：内容未变（checksum 相同）时返回既有版本，不产生空版本。 */
async function writeScenarioRevision(
  scenarioId: number,
  source: string,
  userId: number | undefined,
  database: AsyncQueryable,
): Promise<automationRepo.ScenarioRevisionRow | undefined> {
  const previous = await automationRepo.findLatestScenarioRevision(scenarioId, database);
  const digest = checksumOf(source);
  if (previous?.checksum === digest) return previous;
  const versionNo = Number(previous?.version_no || 0) + 1;
  await automationRepo.insertScenarioRevision({
    scenarioId,
    versionNo,
    source,
    checksum: digest,
    createdByUserId: userId || null,
  }, database);
  return automationRepo.findScenarioRevisionByVersion(scenarioId, versionNo, database);
}

export async function listScenarios(
  actor: AuthedUser,
  projectId: number,
  query: ScenarioListQuery,
): Promise<automationRepo.ScenarioListRow[]> {
  await assertProjectPermission(actor, projectId, 'case.read');
  return automationRepo.listScenarios({
    projectId,
    status: query.status === 'retired' ? 'retired' : 'active',
    format: query.format,
    keyword: query.keyword,
  });
}

export async function createScenario(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const projectId = Number(body?.project_id);
  await assertProjectPermission(actor, projectId, 'case.write');
  const name = String(body?.name || '').trim();
  const format = String(body?.format || '') as ScenarioFormat;
  const description = String(body?.description || '').trim();
  const timeoutMs = Math.max(1000, Math.min(Number(body?.timeout_ms || 60000), 10 * 60_000));
  if (!name || !['steps', 'script', 'api'].includes(format)) fail(400, { error: '场景名称或格式无效' });
  const normalized = normalizeScenarioSource(format, body?.source);
  if (normalized.error || !normalized.source) fail(400, { error: normalized.error });

  const created = await asyncDb.tx(async (tx) => {
    const scenarioId = await automationRepo.insertScenario({
      projectId,
      name,
      description,
      format,
      ownerUserId: actor.id || null,
      timeoutMs,
    }, tx);
    if (!scenarioId) return undefined;
    // 纯 INSERT 无冲突路径，lastInsertRowid 可靠；按主键回查保证返回完整行
    const scenario = await automationRepo.findScenarioById(scenarioId, tx);
    if (!scenario) return undefined;
    const revision = await writeScenarioRevision(scenario.id, normalized.source!, actor.id, tx);
    return { scenario, revision };
  });
  if (!created) fail(500, { error: 'scenario_create_failed' });
  return serializeScenario(created.scenario, created.revision, true);
}

export async function getScenario(actor: AuthedUser, scenarioId: number): Promise<Record<string, unknown>> {
  const scenario = await requireScenario(actor, scenarioId, 'case.read');
  const revision = await automationRepo.findLatestScenarioRevision(scenario.id);
  return serializeScenario(scenario, revision, true);
}

export async function updateScenario(
  actor: AuthedUser,
  scenarioId: number,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const scenario = await requireScenario(actor, scenarioId, 'case.write');
  const name = String(body?.name ?? scenario.name).trim();
  const status = String(body?.status ?? scenario.status);
  const description = String(body?.description ?? scenario.description).trim();
  const timeoutMs = body?.timeout_ms !== undefined
    ? Math.max(1000, Math.min(Number(body.timeout_ms || 60000), 10 * 60_000))
    : scenario.timeout_ms;
  if (!name || !['active', 'retired'].includes(status)) fail(400, { error: '场景名称或状态无效' });
  let nextSource: string | undefined;
  if (body?.source !== undefined) {
    const normalized = normalizeScenarioSource(scenario.format, body.source);
    if (normalized.error || !normalized.source) fail(400, { error: normalized.error });
    nextSource = normalized.source;
  }

  const updated = await asyncDb.tx(async (tx) => {
    if (nextSource) await writeScenarioRevision(scenario.id, nextSource, actor.id, tx);
    await automationRepo.updateScenario(scenario.id, { name, description, status, timeoutMs, updatedAt: now() }, tx);
    return automationRepo.findScenarioById(scenario.id, tx);
  });
  const revision = await automationRepo.findLatestScenarioRevision(scenario.id);
  return serializeScenario(updated!, revision, true);
}

/** 软删除：置 retired（历史运行事实的 source_snapshot 已冻结，不受影响）。 */
export async function retireScenario(actor: AuthedUser, scenarioId: number): Promise<{ ok: true; status: 'retired' }> {
  const scenario = await requireScenario(actor, scenarioId, 'case.write');
  await automationRepo.retireScenario(scenario.id, now());
  return { ok: true, status: 'retired' };
}

/* ---------- 版本历史 ---------- */

export async function listScenarioRevisions(
  actor: AuthedUser,
  scenarioId: number,
): Promise<automationRepo.ScenarioRevisionSummaryRow[]> {
  const scenario = await requireScenario(actor, scenarioId, 'case.read');
  return automationRepo.listScenarioRevisions(scenario.id);
}

export async function getScenarioRevision(
  actor: AuthedUser,
  scenarioId: number,
  revisionId: number,
): Promise<automationRepo.ScenarioRevisionDetailRow> {
  const scenario = await requireScenario(actor, scenarioId, 'case.read');
  const revision = await automationRepo.findScenarioRevisionDetail(scenario.id, revisionId);
  if (!revision) fail(404, { error: 'revision_not_found' });
  return revision;
}

export async function createScenarioRevision(
  actor: AuthedUser,
  scenarioId: number,
  body: Record<string, unknown> | undefined,
): Promise<automationRepo.ScenarioRevisionRow | undefined> {
  const scenario = await requireScenario(actor, scenarioId, 'case.write');
  const normalized = normalizeScenarioSource(scenario.format, body?.source);
  if (normalized.error || !normalized.source) fail(400, { error: normalized.error });
  return asyncDb.tx(async (tx) => {
    const revision = await writeScenarioRevision(scenario.id, normalized.source!, actor.id, tx);
    await automationRepo.touchScenario(scenario.id, now(), tx);
    return revision;
  });
}

export async function validateScenarioSource(
  actor: AuthedUser,
  scenarioId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ valid: boolean; error: string | null; source?: string }> {
  const scenario = await requireScenario(actor, scenarioId, 'case.read');
  const latest = await automationRepo.findLatestScenarioRevision(scenario.id);
  const normalized = normalizeScenarioSource(scenario.format, body?.source ?? latest?.source);
  return { valid: !normalized.error, error: normalized.error || null, source: normalized.source };
}

/** 场景试运行：以当前草稿（或最新版本）单次执行，不入库运行事实，供编辑器即时反馈。 */
export async function runScenarioPreviewForActor(
  actor: AuthedUser,
  scenarioId: number,
  body: Record<string, unknown> | undefined,
): Promise<Awaited<ReturnType<typeof runScenarioPreview>>> {
  const scenario = await requireScenario(actor, scenarioId, 'case.write');
  const latest = await automationRepo.findLatestScenarioRevision(scenario.id);
  const source = String(body?.source ?? latest?.source ?? '');
  if (!source.trim()) fail(400, { error: '场景暂无可运行的内容' });
  return runScenarioPreview({
    project_id: scenario.project_id,
    format: scenario.format,
    source,
    environment: body?.environment ? String(body.environment) : undefined,
    timeout_ms: scenario.timeout_ms,
  });
}

/* ---------- 用例软链接 ---------- */

export async function listScenarioCases(
  actor: AuthedUser,
  scenarioId: number,
): Promise<automationRepo.ScenarioCaseRow[]> {
  const scenario = await requireScenario(actor, scenarioId, 'case.read');
  return automationRepo.listScenarioCases(scenario.id);
}

export async function addScenarioCase(
  actor: AuthedUser,
  scenarioId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ case_id: number; scenario_id: number }> {
  const scenario = await requireScenario(actor, scenarioId, 'case.write');
  const caseId = Number(body?.case_id);
  const caseRow = await automationRepo.findCaseProjectId(caseId);
  if (!caseRow || caseRow.project_id !== scenario.project_id) fail(400, { error: '用例不存在或不属于当前项目' });
  await automationRepo.insertScenarioCaseLink({ caseId, scenarioId: scenario.id, createdByUserId: actor.id || null });
  return { case_id: caseId, scenario_id: scenario.id };
}

export async function removeScenarioCase(
  actor: AuthedUser,
  scenarioId: number,
  caseId: number,
): Promise<{ ok: true }> {
  const scenario = await requireScenario(actor, scenarioId, 'case.write');
  await automationRepo.deleteScenarioCaseLink(scenario.id, caseId);
  return { ok: true };
}

/** 用例视角的关联场景列表（用例详情/编辑页使用）。 */
export async function listCaseScenarios(
  actor: AuthedUser,
  caseId: number,
): Promise<automationRepo.CaseScenarioRow[]> {
  const caseRow = await automationRepo.findCaseProjectId(caseId);
  if (!caseRow) fail(404, { error: 'case_not_found' });
  await assertProjectPermission(actor, caseRow.project_id, 'case.read');
  return automationRepo.listCaseScenarios(caseId);
}

/* ---------- 场景运行记录（页签用） ---------- */

export async function listScenarioRunsForTab(
  actor: AuthedUser,
  scenarioId: number,
): Promise<{ rows: automationRuns.ScenarioRunsTabRow[]; summary: { total: number; passed: number } }> {
  const scenario = await requireScenario(actor, scenarioId, 'case.read');
  const rows = await automationRuns.listScenarioRunHistory(scenario.id, 20);
  const recent = await automationRuns.listRecentScenarioResults(scenario.id, 10);
  return {
    rows,
    summary: { total: recent.length, passed: recent.filter((item) => item.result === 'passed').length },
  };
}

/* ---------- 运行中心 ---------- */

/** 批量与单独执行同一端点：scenario_ids 为空数组是 400，单条即单独执行。 */
export async function startRun(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number | undefined; total_count: number; status: 'queued' }> {
  const projectId = Number(body?.project_id);
  await assertProjectPermission(actor, projectId, 'case.write');
  const ids: number[] = Array.isArray(body?.scenario_ids)
    ? body.scenario_ids.map((raw: unknown) => Number(raw)).filter((id: number) => Number.isInteger(id) && id > 0)
    : [];
  const outcome = await launchScenarioRun({
    projectId,
    scenarioIds: ids,
    environment: String(body?.environment || '').trim(),
    continueOnFailure: body?.continue_on_failure !== false,
  });
  if (!outcome.ok) {
    const status = outcome.code === 'queue_full' ? 409 : 400;
    fail(status, {
      error: outcome.code === 'queue_full' ? 'automation_queue_full' : outcome.code,
      message: outcome.message,
      ...(outcome.runId ? { id: outcome.runId } : {}),
    });
  }
  return { id: outcome.runId, total_count: outcome.totalCount, status: 'queued' };
}

export async function listRuns(actor: AuthedUser, projectId: number): Promise<automationRuns.ScenarioRunListRow[]> {
  await assertProjectPermission(actor, projectId, 'case.read');
  return automationRuns.listScenarioRuns(projectId, 50);
}

/** 运行可见性：不存在、跨项目、无权限统一按 404 返回（不泄露运行存在性）。 */
async function requireRunAccess(
  actor: AuthedUser,
  runId: number,
  permission: AutomationPermission = 'case.read',
): Promise<void> {
  const run = await automationRuns.findRunProjectId(runId);
  if (!run || !(await canAccessProjectAsync(actor.id, run.project_id)) || !(await hasPermissionAsync(actor.id, permission, run.project_id))) {
    fail(404, { error: '自动化任务不存在' });
  }
}

export async function getRun(
  actor: AuthedUser,
  runId: number,
): Promise<Record<string, unknown> | undefined> {
  await requireRunAccess(actor, runId);
  return automationRuns.findScenarioRunWithCreator(runId);
}

export async function listRunItems(
  actor: AuthedUser,
  runId: number,
): Promise<Array<Record<string, unknown>>> {
  await requireRunAccess(actor, runId);
  const rows = await automationRuns.listRunItems(runId);
  const attempts = await automationRuns.listRunAttempts(runId);
  const attemptsByItem = new Map<number, unknown[]>();
  for (const attempt of attempts) {
    const list = attemptsByItem.get(Number(attempt.run_item_id)) || [];
    list.push({ ...attempt, artifacts: JSON.parse(String(attempt.artifacts || '[]')) });
    attemptsByItem.set(Number(attempt.run_item_id), list);
  }
  return rows.map((row) => {
    const item = row as { id: number } & Record<string, unknown>;
    const attemptsForItem = (attemptsByItem.get(Number(item.id)) || []) as Array<{ artifacts?: Array<{ stored_name?: string; kind?: string }> }>;
    // item 级附件 = 最后一次尝试的附件（截图/trace 随尝试保存）
    return { ...item, artifacts: attemptsForItem.length ? attemptsForItem[attemptsForItem.length - 1].artifacts || [] : [], attempts: attemptsForItem };
  });
}

export async function cancelRun(actor: AuthedUser, runId: number): Promise<{ ok: true }> {
  await requireRunAccess(actor, runId, 'case.write');
  const changed = await asyncDb.tx(async (tx) => {
    const result = await automationRuns.cancelScenarioRun(runId, now(), tx);
    if (result) {
      // 已排队未开始的项直接落为 skipped，避免运行中心长时间显示「等待中」
      await automationRuns.skipQueuedRunItems(runId, now(), tx);
    }
    return result;
  });
  if (!changed) fail(409, { error: '任务已结束，无法取消' });
  return { ok: true };
}

/** 只重跑失败项：沿用原运行的冻结快照与环境，仅携带失败/错误的场景。 */
export async function retryFailedRun(
  actor: AuthedUser,
  runId: number,
): Promise<{ id: number; total_count: number; status: 'queued'; retried_from: number }> {
  await requireRunAccess(actor, runId, 'case.write');
  const source = await automationRuns.findRunForRetry(runId);
  if (!source) fail(404, { error: '自动化任务不存在' });
  if (['queued', 'running'].includes(source.status)) fail(409, { error: '任务尚未结束，无法重跑' });
  const failedItems = await automationRuns.listFailedRunItems(runId);
  if (!failedItems.length) fail(400, { error: '该任务没有失败的场景' });

  const newRunId = await asyncDb.tx(async (tx) => {
    const id = await automationRuns.insertScenarioRun({
      projectId: source.project_id,
      triggerType: failedItems.length > 1 ? 'batch' : 'single',
      continueOnFailure: source.continue_on_failure,
      environmentName: source.environment_name,
      totalCount: failedItems.length,
      createdByUserId: actor.id || null,
    }, tx);
    if (!id) return 0;
    for (const item of failedItems) {
      await automationRuns.insertScenarioRunItem({
        runId: id,
        scenarioId: item.scenario_id,
        revisionId: item.revision_id,
        format: item.format,
        sourceSnapshot: item.source_snapshot,
      }, tx);
    }
    return id;
  });
  if (!newRunId) fail(500, { error: 'run_create_failed' });
  const enqueued = enqueueScenarioRun(newRunId);
  if (enqueued === 'rejected') {
    // 显式落失败终态再回绝：与 onOverflow 异步回调双保险，拒绝结果不留假 queued 孤儿
    await settleRejectedScenarioRun(newRunId, '自动化运行排队超出上限，已取消，可重新触发');
    fail(409, { error: 'automation_queue_full', message: '自动化运行排队已满，请稍后重试', id: newRunId });
  }
  return { id: newRunId, total_count: failedItems.length, status: 'queued', retried_from: runId };
}

/* ---------- 环境 ---------- */

function variableKeys(variables: string): string[] {
  return Object.keys(decryptVariables(variables));
}

export async function listEnvironments(
  actor: AuthedUser,
  projectId: number,
): Promise<Array<Record<string, unknown>>> {
  if (!projectId || !(await canProject(actor, projectId))) {
    fail(403, { error: '无权查看该项目的自动化环境' });
  }
  const rows = await automationRepo.listEnvironments(projectId);
  return rows.map(({ variables, ...environment }) => ({
    ...environment,
    variable_keys: variableKeys(variables),
  }));
}

export async function createEnvironment(
  actor: AuthedUser,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const projectId = Number(body?.project_id);
  const name = String(body?.name || '').trim();
  const baseUrl = String(body?.base_url || '').trim().replace(/\/$/, '');
  if (!projectId || !(await canProject(actor, projectId, 'automation.write'))) {
    fail(403, { error: '无权配置该项目的自动化环境' });
  }
  if (!name) fail(400, { error: '环境名称不能为空' });
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) fail(400, { error: '基础地址必须以 http:// 或 https:// 开头' });
  await automationRepo.upsertEnvironment({
    projectId,
    name,
    baseUrl,
    variables: encryptVariables((body?.variables || {}) as JsonRecord),
    updatedAt: now(),
  });
  const environment = await automationRepo.findEnvironmentByName(projectId, name);
  if (!environment) fail(500, { error: 'environment_create_failed' });
  return { ...environment, variable_keys: variableKeys(environment.variables || '') };
}

export async function getEnvironment(actor: AuthedUser, environmentId: number): Promise<Record<string, unknown>> {
  const row = await automationRepo.findEnvironmentDetailById(environmentId);
  if (!row) fail(404, { error: '环境不存在' });
  if (!(await canProject(actor, row.project_id))) fail(403, { error: '无权查看该项目的自动化环境' });
  const variables = decryptVariables(row.variables || '');
  const keys = Object.keys(variables);
  return { ...row, variables: Object.fromEntries(keys.map((key) => [key, '********'])), variable_keys: keys };
}

export async function updateEnvironment(
  actor: AuthedUser,
  environmentId: number,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const existing = await automationRepo.findEnvironmentById(environmentId);
  if (!existing) fail(404, { error: '环境不存在' });
  if (!(await canProject(actor, existing.project_id, 'automation.write'))) fail(403, { error: '无权配置该项目的自动化环境' });
  const name = String(body?.name ?? existing.name).trim();
  const baseUrl = String(body?.base_url ?? existing.base_url).trim().replace(/\/$/, '');
  if (!name) fail(400, { error: '环境名称不能为空' });
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) fail(400, { error: '基础地址必须以 http:// 或 https:// 开头' });
  let variables = existing.variables;
  if (body?.variables !== undefined) {
    const currentVariables = decryptVariables(variables || '');
    const requestedVariables = body.variables && typeof body.variables === 'object' && !Array.isArray(body.variables)
      ? body.variables as Record<string, unknown>
      : {};
    const retainedKeys = new Set<string>(Array.isArray(body?.retain_variable_keys) ? body.retain_variable_keys.map(String) : []);
    const nextVariables: Record<string, unknown> = {};
    for (const key of retainedKeys) {
      if (Object.prototype.hasOwnProperty.call(currentVariables, key)) nextVariables[key] = currentVariables[key];
    }
    for (const [key, value] of Object.entries(requestedVariables)) {
      if (key.trim()) nextVariables[key.trim()] = value;
    }
    variables = encryptVariables(nextVariables as Record<string, never>);
  }
  try {
    await automationRepo.updateEnvironment(existing.id, { name, baseUrl, variables, updatedAt: now() });
  } catch (error: unknown) {
    if (String((error as Error)?.message || '').includes('UNIQUE')) fail(409, { error: '该项目中已存在同名环境' });
    throw error;
  }
  const environment = await automationRepo.findEnvironmentSnapshotById(existing.id);
  if (!environment) fail(404, { error: '环境不存在' });
  return { ...environment, variable_keys: variableKeys(environment.variables || '') };
}

export async function deleteEnvironmentForActor(actor: AuthedUser, environmentId: number): Promise<{ ok: true }> {
  const environment = await automationRepo.findEnvironmentProjectId(environmentId);
  if (!environment) fail(404, { error: '环境不存在' });
  if (!(await canProject(actor, environment.project_id, 'automation.write'))) fail(403, { error: '无权配置该项目的自动化环境' });
  await automationRepo.deleteEnvironment(environmentId);
  return { ok: true };
}

/* ---------- 项目自动化设置 ---------- */

export async function getProjectSettings(
  actor: AuthedUser,
  projectId: number,
): Promise<Record<string, unknown>> {
  if (!(await canProject(actor, projectId))) fail(403, { error: '无权查看项目自动化设置' });
  return (await automationRepo.findProjectAutomationSettings(projectId)) || { retry_count: 1, parallel_workers: 1 };
}

export async function saveProjectSettings(
  actor: AuthedUser,
  projectId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ retry_count: number; parallel_workers: number; session_name: string | null }> {
  // 部分更新：未传的字段沿用现有值
  const existing = await automationRepo.findProjectAutomationSettingsInputs(projectId);
  const retryCount = Math.max(0, Math.min(3, Number(body?.retry_count ?? existing?.retry_count ?? 1)));
  const parallelWorkers = Math.max(1, Math.min(4, Number(body?.parallel_workers ?? existing?.parallel_workers ?? 1)));
  const sessionName = body?.session_name !== undefined ? String(body.session_name).trim() : String(existing?.session_name || '');
  if (!(await canProject(actor, projectId, 'automation.write'))) fail(403, { error: '无权修改项目自动化设置' });
  await automationRepo.upsertProjectAutomationSettings({
    projectId,
    retryCount,
    parallelWorkers,
    sessionName: sessionName || null,
    updatedByUserId: actor.id || null,
    updatedAt: now(),
  });
  return { retry_count: retryCount, parallel_workers: parallelWorkers, session_name: sessionName || null };
}

/* ---------- 登录态资产 ---------- */

export async function listSessions(
  actor: AuthedUser,
  projectId: number,
): Promise<automationRepo.AutomationSessionRow[]> {
  if (!(await canProject(actor, projectId))) fail(403, { error: '无权查看登录态资产' });
  return automationRepo.listAutomationSessions(projectId);
}

export async function deleteSession(
  actor: AuthedUser,
  projectId: number,
  name: string,
): Promise<{ ok: true }> {
  if (!(await canProject(actor, projectId, 'automation.write'))) fail(403, { error: '无权删除登录态资产' });
  await automationRepo.deleteAutomationSession(projectId, name);
  return { ok: true };
}
