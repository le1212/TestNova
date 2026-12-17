/**
 * 版本域应用服务：版本读取/列表装配、成员与用例分配、用例集对比、风险登记与权限校验；
 * 数据访问全部下沉到 repositories/versions.ts，本文件不含 SQL。
 * 创建/更新/用例集圈定继续复用 services/versionWrite.ts，避免第二套写入规则。
 */
import { ApiError } from '../errors.js';
import { asyncDb, now } from '../db.js';
import { canAccessProjectAsync } from '../rbac.js';
import type { AuthedUser } from '../auth.js';
import { logAudit } from '../modules/platform/public.js';
import { syncRunningRoundsWithVersionCases } from '../modules/execution/public.js';
import { OPEN_DEFECT_STATUSES } from '../defectStatuses.js';
import { createNotification, notifyFailureHandler } from '../modules/notifications/public.js';
import {
  canManageVersion,
  changeVersionCases,
  createVersion,
  updateVersionFields,
  VersionWriteError,
  VERSION_LIFECYCLE_STATUSES,
} from './versionWrite.js';
import * as versionsRepo from '../modules/versions/index.js';
import * as versionRisks from '../repositories/versionRisks.js';

export type VersionServiceActor = Pick<AuthedUser, 'id' | 'username' | 'display_name' | 'role'> & {
  is_system_admin?: boolean;
};

function actorName(actor: VersionServiceActor): string {
  return actor.display_name || actor.username || 'unknown';
}

/** 保持既有错误体：`{ error }` 单字段契约，不新增 message 键。 */
function apiError(status: number, code: string, extra?: Record<string, unknown>): never {
  throw new ApiError(status, code, { error: code, ...extra });
}

const VERSION_NOT_FOUND = (): never => apiError(404, '版本不存在');

/** 路由 `/:id` 守卫：跨项目与不存在同形返回，不泄露版本存在性。 */
export async function assertVersionVisible(actorId: number, versionId: number): Promise<void> {
  const version = await versionsRepo.findVersionProjectId(versionId);
  if (version && !(await canAccessProjectAsync(actorId, version.project_id))) {
    throw new ApiError(404, '版本不存在', { error: 'version_not_found', message: '版本不存在' });
  }
}

async function requireVersion(versionId: number): Promise<versionsRepo.VersionRow> {
  const version = await versionsRepo.findVersionByIdSync(versionId);
  if (!version) return VERSION_NOT_FOUND();
  return version;
}

/**
 * 管理权版本加载：既有契约先判管理权再判存在性——缺失版本返回 403（而非 404），
 * 保持删除/复制/风险等写接口原有状态码。
 */
async function requireManagedVersion(
  actor: VersionServiceActor,
  versionId: number,
  forbidden: string,
): Promise<versionsRepo.VersionRow> {
  const version = await versionsRepo.findVersionByIdSync(versionId);
  if (!version || !(await canManageVersion(version, actor))) apiError(403, forbidden);
  return version;
}

/** versionWrite 的异常统一转 ApiError，由全局错误中间件按原状态与原 body 透出。 */
async function runVersionWrite<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof VersionWriteError) {
      throw new ApiError(error.status, String(error.payload.error || '版本写入失败'), error.payload);
    }
    throw error;
  }
}

/** 版本列表：最近一轮进度 + 版本累计口径 + 轮次摘要 + 未关闭缺陷 + 最近活动。 */
export async function listVersions(projectId: number): Promise<Array<Record<string, unknown>>> {
  const rows = await versionsRepo.listVersionListRows(projectId);
  // 轮次摘要、未关闭缺陷、最近活动：一次性分组查出后按版本合并，避免逐行关联子查询
  const roundRows = await versionsRepo.listRoundSummariesByProjectId(projectId);
  const roundsByVersion = new Map<number, Array<Record<string, unknown>>>();
  for (const round of roundRows) {
    const list = roundsByVersion.get(round.version_id) || [];
    list.push({
      id: round.id,
      name: round.name,
      status: round.status,
      created_at: round.created_at,
      closed_at: round.closed_at,
    });
    roundsByVersion.set(round.version_id, list);
  }
  const openDefectRows = await versionsRepo.listOpenDefectCountsByProjectId(projectId, OPEN_DEFECT_STATUSES);
  const openDefectByVersion = new Map(openDefectRows.map((row) => [row.version_id, row.n]));
  const cumulativeRows = await versionsRepo.listCumulativeExecStatsByProjectId(projectId);
  const cumulativeByVersion = new Map(cumulativeRows.map((row) => [Number(row.version_id), row]));
  const activityRows = await versionsRepo.listVersionActivityByProjectId(projectId);
  const activityByVersion = new Map(activityRows.map((row) => [row.version_id, row.last_activity_at]));
  return rows.map((row) => {
    const cumulative = cumulativeByVersion.get(Number(row.id)) || ({} as Partial<versionsRepo.CumulativeExecRow>);
    return {
      ...row,
      rounds: roundsByVersion.get(row.id) || [],
      open_defect_count: openDefectByVersion.get(row.id) || 0,
      last_activity_at: activityByVersion.get(row.id) || row.created_at,
      cum_exec_count: Number(cumulative.cum_exec_count || 0),
      cum_pass_count: Number(cumulative.cum_pass_count || 0),
      cum_fail_count: Number(cumulative.cum_fail_count || 0),
      cum_skip_count: Number(cumulative.cum_skip_count || 0),
      cum_blocked_count: Number(cumulative.cum_blocked_count || 0),
    };
  });
}

export async function createVersionRecord(
  actor: VersionServiceActor,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number }> {
  return runVersionWrite(() => createVersion(asyncDb, body || {}, actor));
}

export async function updateVersion(
  actor: VersionServiceActor,
  versionId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  await runVersionWrite(() => updateVersionFields(asyncDb, versionId, body || {}, actor));
  return { ok: true };
}

// 版本生命周期：active（测试中）→ released（已发布）。发布仅是标记：不再提示超期/进度落后，
// 数据与操作入口不受限，可随时重新开启。
export async function setVersionStatus(
  actor: VersionServiceActor,
  versionId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true; status: string }> {
  const version = await requireVersion(versionId);
  if (!(await canManageVersion(version, actor))) apiError(403, '只有版本创建者或管理员可以变更版本状态');
  const status = String(body?.status || '');
  if (!(VERSION_LIFECYCLE_STATUSES as readonly string[]).includes(status)) apiError(400, '状态仅支持 active / released');
  await versionsRepo.updateVersionStatus(version.id, status);
  logAudit(
    actorName(actor),
    status === 'released' ? 'version_release' : 'version_reopen',
    `version:${version.id}`,
    status === 'released' ? '标记版本已发布' : '重新开启版本',
  );
  return { ok: true, status };
}

export async function deleteVersion(actor: VersionServiceActor, versionId: number): Promise<{ ok: true }> {
  const version = await requireManagedVersion(actor, versionId, '只有版本创建者或管理员可以删除版本');
  await versionsRepo.deleteVersionById(version.id);
  logAudit(actorName(actor), 'version_delete', `version:${version.id}`, '删除版本及其执行记录');
  return { ok: true };
}

/** 版本详情：用例集（含归属人）、轮次进度、两套执行结果口径与用例分配。 */
export async function getVersionDetail(versionId: number): Promise<Record<string, unknown>> {
  const version = await requireVersion(versionId);
  const cases = await versionsRepo.listVersionCases(version.id);
  const rounds = await versionsRepo.listRoundsWithCountsByVersionId(version.id);
  // 与列表接口同口径：最新一轮 = 版本范围内有执行记录的最新轮次；回归批次轮次不参与版本进度口径
  let latestRoundId = await versionsRepo.findLatestExecutedVersionRoundId(version.id);
  if (latestRoundId === null) latestRoundId = await versionsRepo.findLatestVersionRoundId(version.id);
  // 两套口径并存，消费方各取所需：
  // - latest_records：最近一轮（有执行记录的版本轮次）内每用例的最新结果，用于「承接上一轮遗留」；
  // - version_latest_records：本版本内每用例最近一次有效结果（跨轮次），用于用例集「最近执行」列与筛选。
  // 轮次范围可为子集，若用轮次口径当版本口径，轮次范围外的用例会被误判为「未执行」。
  // 只下发列表面板用得到的字段：snapshot/attachments 体积大且前端未使用。
  const latestRecords = latestRoundId !== null
    ? await versionsRepo.listLatestRoundRecords(latestRoundId)
    : [];
  const versionLatestRecords = await versionsRepo.listVersionLatestRecords(version.id);
  const assignments = await versionsRepo.listVersionAssignments(version.id);
  return {
    version,
    cases,
    rounds,
    assignments,
    latest_records: latestRecords,
    version_latest_records: versionLatestRecords,
    latest_round_id: latestRoundId,
  };
}

export async function listFailedCases(versionId: number): Promise<versionsRepo.VersionFailedCaseRow[]> {
  const version = await requireVersion(versionId);
  return versionsRepo.listFailedCasesByVersionId(version.id);
}

export async function listMembers(versionId: number): Promise<{
  members: versionsRepo.VersionMemberRow[];
  candidates: versionsRepo.MemberCandidateRow[];
}> {
  const version = await requireVersion(versionId);
  const members = await versionsRepo.listVersionMembers(version.id);
  const candidates = await versionsRepo.listMemberCandidates();
  return { members, candidates };
}

export async function setMembers(
  actor: VersionServiceActor,
  versionId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true; user_ids: number[] }> {
  const version = await requireVersion(versionId);
  if (!(await canManageVersion(version, actor))) apiError(403, '只有版本创建者或管理员可以管理协作成员');
  const requested = Array.isArray(body?.user_ids) ? body.user_ids.map(Number).filter(Number.isFinite) : [];
  const ids = [...new Set([actor.id, ...requested])];
  const valid = await versionsRepo.listValidMemberUserIds(ids);
  const previous = new Set(await versionsRepo.listVersionMemberIds(version.id));
  await asyncDb.tx(async (tx) => {
    await versionsRepo.deleteVersionMembersExcept(version.id, actor.id, tx);
    for (const userId of valid) {
      await versionsRepo.insertVersionMemberIgnore(version.id, userId, actor.id, tx);
    }
  });
  // 新加入的协作成员收一条站内通知（触发器自动流转到绑定的微信群）；操作者本人不通知
  const operator = await versionsRepo.findUserDisplayName(actor.id);
  for (const userId of valid) {
    if (userId === actor.id || previous.has(userId)) continue;
    // 版本协作通知走异步旁路：失败不影响成员写入与响应
    void createNotification({
      userId,
      projectId: version.project_id,
      versionId: version.id,
      type: 'version_member',
      title: '你已被加入版本协作',
      content: `「${version.name}」：${operator?.name || ''} 将你添加为协作成员`,
    }).catch(notifyFailureHandler('版本协作通知'));
  }
  return { ok: true, user_ids: valid };
}

export async function setAssignments(
  actor: VersionServiceActor,
  versionId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const version = await requireVersion(versionId);
  if (!(await canManageVersion(version, actor))) apiError(403, '只有版本创建者或管理员可以分配用例');
  const assignments = Array.isArray(body?.assignments) ? body.assignments : [];
  const memberIds = new Set(await versionsRepo.listVersionMemberIds(version.id));
  const caseIds = new Set(await versionsRepo.listVersionCaseIds(version.id));
  await asyncDb.tx(async (tx) => {
    for (const item of assignments) {
      const caseId = Number((item as { case_id?: unknown })?.case_id);
      const userId = Number((item as { user_id?: unknown })?.user_id);
      if (!caseIds.has(caseId) || !memberIds.has(userId)) continue;
      await versionsRepo.upsertVersionCaseAssignment({
        versionId: version.id,
        caseId,
        assigneeUserId: userId,
        assignedByUserId: actor.id,
      }, tx);
    }
  });
  return { ok: true };
}

export async function addVersionCases(
  actor: VersionServiceActor,
  versionId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ added: number; total: number; sync: unknown }> {
  const result = await runVersionWrite(() => changeVersionCases(
    asyncDb,
    versionId,
    { ...(body || {}), mode: 'add' },
    actor,
  ));
  return { added: result.added, total: result.total, sync: result.sync };
}

export async function removeVersionCases(
  actor: VersionServiceActor,
  versionId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true; sync: unknown }> {
  const version = await requireManagedVersion(actor, versionId, '只有版本创建者或管理员可以调整版本用例集');
  const ids = (Array.isArray(body?.case_ids) ? body.case_ids : []).map(Number);
  if (ids.length) await versionsRepo.deleteVersionCases(version.id, ids);
  // 兼容既有契约：同步结果未 await，JSON 序列化为 {}；轮次同步仍在后台执行。
  const sync = syncRunningRoundsWithVersionCases(version.id);
  return { ok: true, sync };
}

export async function copyVersionCases(
  actor: VersionServiceActor,
  versionId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ copied: number; sync: unknown }> {
  const version = await requireManagedVersion(actor, versionId, '只有版本创建者或管理员可以复制用例集');
  const source = await versionsRepo.listVersionCaseIds(Number(body?.from_version_id));
  await asyncDb.tx(async (tx) => {
    for (const caseId of source) {
      await versionsRepo.insertVersionCaseIgnore(version.id, caseId, tx);
    }
  });
  // 兼容既有契约：同步结果未 await，JSON 序列化为 {}；轮次同步仍在后台执行。
  const sync = syncRunningRoundsWithVersionCases(version.id);
  return { copied: source.length, sync };
}

export async function diffVersionCases(
  versionId: number,
  fromVersionId: number,
): Promise<{ added: versionsRepo.CaseSummaryRow[]; removed: versionsRepo.CaseSummaryRow[]; added_count: number; removed_count: number }> {
  if (!fromVersionId) apiError(400, '缺少对比版本');
  const current = new Set(await versionsRepo.listVersionCaseIds(versionId));
  const previous = new Set(await versionsRepo.listVersionCaseIds(fromVersionId));
  const addedIds = [...current].filter((caseId) => !previous.has(caseId));
  const removedIds = [...previous].filter((caseId) => !current.has(caseId));
  return {
    added: await versionsRepo.listCaseSummariesByIds(addedIds),
    removed: await versionsRepo.listCaseSummariesByIds(removedIds),
    added_count: addedIds.length,
    removed_count: removedIds.length,
  };
}

/** 风险登记（测试计划 P2）：版本级风险，进入计划报告与 AI 准出评估。 */
const RISK_LEVELS = ['high', 'medium', 'low'];
const RISK_STATUSES = ['open', 'mitigated', 'closed'];

function normalizeRiskInput(body: Record<string, unknown> | undefined, { partial = false } = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!partial || 'title' in (body || {})) {
    const title = String(body?.title || '').trim();
    if (!title) throw new Error('风险描述不能为空');
    out.title = title.slice(0, 200);
  }
  if (!partial || 'level' in (body || {})) {
    const level = String(body?.level || 'medium');
    if (!RISK_LEVELS.includes(level)) throw new Error('风险级别非法');
    out.level = level;
  }
  if (!partial || 'status' in (body || {})) {
    const status = String(body?.status || 'open');
    if (!RISK_STATUSES.includes(status)) throw new Error('风险状态非法');
    out.status = status;
  }
  if (!partial || 'mitigation' in (body || {})) {
    out.mitigation = body?.mitigation == null ? null : String(body.mitigation).trim().slice(0, 1000) || null;
  }
  if (!partial || 'owner' in (body || {})) {
    out.owner = body?.owner == null ? null : String(body.owner).trim().slice(0, 50) || null;
  }
  return out;
}

export async function listRisks(versionId: number): Promise<versionRisks.VersionRiskRow[]> {
  const version = await requireVersion(versionId);
  return versionRisks.listVersionRisks(version.id);
}

export async function createRisk(
  actor: VersionServiceActor,
  versionId: number,
  body: Record<string, unknown> | undefined,
): Promise<versionRisks.VersionRiskRow | undefined> {
  const version = await requireManagedVersion(actor, versionId, '只有版本创建者或管理员可以登记风险');
  let risk: Record<string, unknown>;
  try {
    risk = normalizeRiskInput(body);
  } catch (error) {
    apiError(400, (error as Error)?.message || '风险字段非法');
  }
  const riskId = await versionRisks.insertVersionRisk({
    versionId: version.id,
    title: String(risk.title),
    level: String(risk.level),
    status: String(risk.status),
    mitigation: (risk.mitigation as string | null) ?? null,
    owner: (risk.owner as string | null) ?? null,
    createdByUserId: actor.id ?? null,
  });
  logAudit(actorName(actor), 'version_risk_create', `version:${version.id}`, String(risk.title));
  return versionRisks.findVersionRiskById(riskId);
}

export async function updateRisk(
  actor: VersionServiceActor,
  versionId: number,
  riskId: number,
  body: Record<string, unknown> | undefined,
): Promise<versionRisks.VersionRiskRow | undefined> {
  const version = await requireManagedVersion(actor, versionId, '只有版本创建者或管理员可以更新风险');
  const existing = await versionRisks.findVersionRisk(riskId, version.id);
  if (!existing) apiError(404, '风险不存在');
  let patch: Record<string, unknown>;
  try {
    patch = normalizeRiskInput(body, { partial: true });
  } catch (error) {
    apiError(400, (error as Error)?.message || '风险字段非法');
  }
  if (!Object.keys(patch).length) apiError(400, '缺少需要更新的风险字段');
  await versionRisks.updateVersionRisk(existing.id, patch as versionRisks.VersionRiskPatch, now());
  logAudit(actorName(actor), 'version_risk_update', `version:${version.id}`, `风险#${existing.id} ${existing.title}`);
  return versionRisks.findVersionRiskById(existing.id);
}

export async function deleteRisk(
  actor: VersionServiceActor,
  versionId: number,
  riskId: number,
): Promise<{ ok: true }> {
  const version = await requireManagedVersion(actor, versionId, '只有版本创建者或管理员可以删除风险');
  const existing = await versionRisks.findVersionRisk(riskId, version.id);
  if (!existing) apiError(404, '风险不存在');
  await versionRisks.deleteVersionRisk(existing.id);
  logAudit(actorName(actor), 'version_risk_delete', `version:${version.id}`, `风险#${existing.id} ${existing.title}`);
  return { ok: true };
}
