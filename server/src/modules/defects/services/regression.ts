/**
 * 缺陷回归验证联动（P0，对标 MeterSphere「解决→回归验证」语义与 Jira 重开验证工单通行做法）：
 * - notifyRegressionRelatedUsers：缺陷流转到已解决/待验证时，通知关联用例的最近执行人
 *   （通知对象=执行记录的 executor 文本反查用户 + round_case_execution.executor_user_id）。
 * - createDefectRegressionRound：缺陷详情「发起回归验证」——把关联用例固化成回归轮次
 *   （scope_source='regression' 既有机制 + regression_of_defect_id 溯源列），并写缺陷活动流。
 * 两者都只编排既有设施：通知走 createNotification 单一写入口，轮次走 insertRoundWithCases。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import { createNotifications, notifyFailureHandler } from '../../notifications/public.js';
import { insertRoundWithCases } from '../../execution/public.js';
import { recordEvent } from './shared.js';
import { statusLabel } from '../domain/labels.js';
import * as regressionRepo from '../../../repositories/regression.js';
import { findVersionProjectId } from '../../versions/index.js';
import { listUsers } from '../../settings/index.js';

/**
 * 解决态联动通知：给关联用例的最近执行人发「缺陷已解决，请回归验证」。
 * 每次流转 resolved/pending_verification 时触发；执行人=操作者本人或验证人时跳过（避免自扰）。
 */
export async function notifyRegressionRelatedUsers(
  defectId: number,
  projectId: number,
  actorUserId: number | undefined,
  title: string,
  status: string,
  database: AsyncDatabase = asyncDb,
): Promise<number> {
  const caseIds = await regressionRepo.listDefectCaseIds(defectId, database);
  if (!caseIds.length) return 0;
  const executions = await regressionRepo.listRecentCaseExecutors(caseIds, database);
  const nameToId = new Map<string, number>();
  const rows = await listUsers(database);
  for (const user of rows) {
    if (user.display_name) nameToId.set(user.display_name, Number(user.id));
    if (user.username && !nameToId.has(user.username)) nameToId.set(user.username, Number(user.id));
  }
  const targets = new Set<number>();
  for (const item of executions) {
    if (item.executor_user_id) targets.add(Number(item.executor_user_id));
    if (item.executor && nameToId.has(item.executor)) targets.add(nameToId.get(item.executor)!);
  }
  targets.delete(actorUserId || 0);
  if (!targets.size) return 0;
  const label = statusLabel(status);
  const notified = await createNotifications([...targets], {
    projectId,
    defectId,
    type: 'status_changed',
    title: `缺陷「${title}」${label}，请关注回归验证`,
    content: `该缺陷关联了你最近执行过的用例（${caseIds.length} 条），建议针对修复内容做一轮回归验证。`,
  }, database);
  return notified.length;
}

/** 发起回归验证可用的关联用例：生效状态、未删除。 */
export async function regressionEligibleCases(defectId: number): Promise<Array<{ id: number; title: string; external_id: string | null }>> {
  return regressionRepo.listDefectRegressionEligibleCases(defectId);
}

export interface DefectRegressionInput {
  defectId: number;
  projectId: number;
  userId: number | null;
  userName: string;
  caseIds?: number[];
  scopeEndpoints?: number[];
  versionId?: number | null;
  goal?: string;
}

/**
 * 从缺陷发起回归验证轮次：关联用例固化为 scope_source='regression' 的轮次并写溯源列。
 * 版本取缺陷的 found_in/fixed_in 版本，缺位时回落项目最新版本；无任何可用版本时报错
 * （回归轮必须挂版本——执行统计与准出门禁都按版本口径）。
 */
export async function createDefectRegressionRound(
  input: DefectRegressionInput,
  database: AsyncDatabase = asyncDb,
): Promise<{ round_id: number; case_count: number; version_id: number }> {
  const defect = await regressionRepo.findDefectRegressionContext(input.defectId, database);
  if (!defect || Number(defect.project_id) !== input.projectId) throw new Error('缺陷不存在或无权访问');

  const eligible = await regressionRepo.listDefectRegressionEligibleCases(input.defectId, database);
  const eligibleIds = eligible.map((row) => Number(row.id));
  const wanted = input.caseIds?.length ? input.caseIds.filter((id) => eligibleIds.includes(Number(id))) : eligibleIds;
  if (!wanted.length) throw new Error('没有可回归的关联用例（用例须为生效状态且关联本缺陷）');

  const versionId = Number(input.versionId || defect.fixed_in_version_id || defect.found_in_version_id || 0)
    || Number(await regressionRepo.findLatestProjectVersionId(input.projectId, database) || 0);
  if (!versionId) throw new Error('项目没有可用版本，无法创建回归轮次');
  const version = await findVersionProjectId(versionId, database);
  if (!version || Number(version.project_id) !== input.projectId) throw new Error('版本不存在或不属于当前项目');

  const caseRows = await regressionRepo.listActiveCaseRowsByIds(input.projectId, wanted, database);
  if (!caseRows.length) throw new Error('用例已失效，无法创建回归轮次');

  const goal = input.goal?.trim() || `缺陷回归验证：${defect.title}`;
  // 同步 db.transaction 不支持异步回调：改用 asyncDb.tx（内部 insertRoundWithCases 已经是异步写入）
  const round = await database.tx(async (tx) => {
    const created = await insertRoundWithCases(tx, {
      versionId,
      name: `回归·${defect.title}`.slice(0, 80),
      createdBy: input.userName,
      scopeEndpoints: input.scopeEndpoints || [],
      caseRows,
      plan: { phase_type: 'regression', goal },
      scopeSource: 'regression',
    });
    await regressionRepo.setRoundRegressionDefect(created.id, input.defectId, tx);
    return created;
  });
  await recordEvent(input.defectId, input.userId || undefined, 'regression_started', { round_id: null, status: defect.status }, {
    round_id: round.id,
    case_count: caseRows.length,
    version_id: versionId,
    status: 'regression',
  });

  // 回归发起后通知验证人与负责人（关联用例执行人的常规通知在流转时已发过）
  const recipients = [defect.verifier_user_id, defect.assignee_user_id].filter(Boolean).map(Number).filter((id) => id !== input.userId);
  if (recipients.length) {
    void createNotifications([...new Set(recipients)], {
      projectId: input.projectId,
      defectId: input.defectId,
      roundId: round.id,
      type: 'verification',
      title: `缺陷「${defect.title}」已发起回归验证`,
      content: `回归轮次包含 ${caseRows.length} 条关联用例，点击进入执行。`,
    }, database).catch(notifyFailureHandler('回归验证通知'));
  }
  return { round_id: round.id, case_count: caseRows.length, version_id: versionId };
}

/** 缺陷发起过的回归轮次（详情页展示）。 */
export async function listDefectRegressionRounds(defectId: number, database: AsyncQueryable = asyncDb): Promise<Array<{ id: number; name: string; status: string; created_at: string; case_count: number }>> {
  return regressionRepo.listDefectRegressionRoundRows(defectId, database);
}
