/**
 * 需求文档删除：预检与执行共用同一份统计口径。
 *
 * 删除文档会通过外键级联删掉需求点、测试点、留言与原文；用例则是独立测试资产，
 * cases.requirement_point_id 外键为 ON DELETE SET NULL（迁移 007），文档删除后用例保留、
 * 只失去来源需求点。默认保持这一语义（保资产、断追溯），只有调用方显式选择
 * deleteCases 时才把这批活跃用例一并软删除（写 deleted_at，可回收站恢复）。
 *
 * 预检与删除必须共用本文件的统计，否则确认框上写的数量与真正删掉的数量会漂移。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import { logAudit } from '../../platform/public.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { countRequirementDeleteImpact } from '../repositories/points.js';
import {
  deleteRequirement,
  findRequirementRowAsync,
  softDeleteRequirementCases,
} from '../repositories/requirements.js';
import { requireProjectPermission } from './access.js';

export interface RequirementDeleteImpact {
  /** 随文档级联删除的需求点数 */
  point_count: number;
  /** 随文档级联删除的测试点数 */
  test_point_count: number;
  /** 当前仍生效、挂在本文档需求点下的用例数（已软删用例不计入） */
  case_count: number;
}

export interface RequirementDeleteResult extends RequirementDeleteImpact {
  /** 本次实际软删除的用例数；未选择同时删除时为 0 */
  deleted_cases: number;
}

export interface RequirementDeleteOptions {
  /** true = 同时软删除关联用例；默认 false，只解除关联 */
  deleteCases?: boolean;
}

/** 删除影响：文档不存在时返回 null，由路由输出 404。 */
export async function requirementDeleteImpact(
  database: AsyncQueryable,
  requirementId: number,
): Promise<RequirementDeleteImpact | null> {
  if (!(await findRequirementRowAsync(requirementId, database))) return null;
  return countRequirementDeleteImpact(requirementId, database);
}

/**
 * 删除文档（硬删）并可选软删关联用例。
 * 事务内先统计、再按需软删用例、最后删文档：用例的 requirement_point_id 由外键在删文档时置空，
 * 因此软删必须发生在级联之前，否则无法再按需求点定位这批用例。
 */
export async function deleteRequirementDocument(
  database: AsyncDatabase,
  requirementId: number,
  options: RequirementDeleteOptions = {},
): Promise<RequirementDeleteResult | null> {
  return database.tx(async (tx) => {
    const impact = await requirementDeleteImpact(tx, requirementId);
    if (!impact) return null;

    let deletedCases = 0;
    if (options.deleteCases && impact.case_count > 0) {
      deletedCases = await softDeleteRequirementCases(requirementId, tx);
    }

    await deleteRequirement(requirementId, tx);
    return { ...impact, deleted_cases: deletedCases };
  });
}

/** 路由用包装：先按文档归属校验 story.read，再做删除影响预检。 */
export async function requirementDeleteImpactById(actorId: number, requirementId: number): Promise<RequirementDeleteImpact | null> {
  const doc = await findRequirementRowAsync(requirementId, asyncDb);
  if (!doc) return null;
  await requireProjectPermission(actorId, Number(doc.project_id), 'story.read', 'requirement_not_found', '需求文档不存在');
  return requirementDeleteImpact(asyncDb, requirementId);
}

/** 路由用包装：删除文档并在成功后刷新索引、写审计；文档不存在返回 null。 */
export async function deleteRequirementDocumentById(
  requirementId: number,
  options: RequirementDeleteOptions,
  user: { id?: number; display_name?: string; username?: string } | undefined,
): Promise<RequirementDeleteResult | null> {
  const doc = await findRequirementRowAsync(requirementId, asyncDb);
  if (!doc) return null;
  await requireProjectPermission(user?.id, Number(doc.project_id), 'story.write', 'requirement_not_found', '需求文档不存在');
  const result = await deleteRequirementDocument(asyncDb, requirementId, options);
  if (!result) return null;
  if (doc.project_id) scheduleProjectIndex(Number(doc.project_id));
  let caseNote = '；无关联用例';
  if (result.deleted_cases) caseNote = `，同时软删除关联用例 ${result.deleted_cases} 条`;
  else if (result.case_count) caseNote = `；保留关联用例 ${result.case_count} 条并解除需求点关联`;
  logAudit(
    user?.display_name || user?.username,
    'req_delete',
    `req:${doc.id}`,
    `删除需求文档（含需求点、测试点与留言）${caseNote}`,
  );
  return result;
}
