/**
 * AI 工具专属写模型：仅承载 AI 工具语义无法由通用仓储直接表达的行写入。
 *
 * 过渡说明：AI 工具上下文注入同步 Database，因此函数均为 `*Sync`（执行记录写入
 * 已下沉到执行域仓储）；事务编排在 services/agentExecution.ts。通用实体写入优先复用
 * cases/defects/versions 等既有仓储，本文件只补模块删除级联与回收站恢复这两类写路径。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { updateCaseRow } from '../../cases/public.js';

/** 从回收站恢复用例并同步刷新 updated_at（AI 工具的恢复语义）。 */
export async function restoreCaseWithUpdatedAt(
  caseId: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE cases SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL`,
    [updatedAt, caseId],
  );
  return Number(result.changes || 0);
}

/** 删除模块前把其下用例转为未分类。 */
export async function clearCasesModuleForModules(
  moduleIds: readonly number[],
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!moduleIds.length) return 0;
  const result = await database.run(
    `UPDATE cases SET module_id = NULL, updated_at = ? WHERE module_id IN (${moduleIds.map(() => '?').join(',')})`,
    [updatedAt, ...moduleIds],
  );
  return Number(result.changes || 0);
}

/** 删除模块行（调用方已保证子树范围）。 */
export async function deleteModuleRows(moduleIds: readonly number[], database: AsyncQueryable = asyncDb): Promise<void> {
  if (!moduleIds.length) return;
  await database.run(`DELETE FROM modules WHERE id IN (${moduleIds.map(() => '?').join(',')})`, [...moduleIds]);
}

/** AI 工具更新用例：保留未提供字段，只覆盖显式变更。 */
export async function updateAgentCaseSync(
  caseId: number,
  existing: Record<string, any>,
  change: Record<string, any>,
  moduleId: number | null,
  updatedAt: string,
): Promise<void> {
  await updateCaseRow(caseId, {
    external_id: existing.external_id ?? null,
    module_id: moduleId,
    requirement_point_id: existing.requirement_point_id ?? null,
    endpoint_id: existing.endpoint_id ?? null,
    business_domain_id: existing.business_domain_id ?? null,
    title: change.title ?? existing.title,
    priority: change.priority ?? existing.priority,
    type: change.type !== undefined ? change.type : (existing.type ?? null),
    tags: change.tags ?? existing.tags ?? '[]',
    precondition: change.precondition ?? existing.precondition ?? '',
    steps: change.steps ?? existing.steps ?? '[]',
    expected: change.expected ?? existing.expected ?? '',
    author: existing.author ?? '',
    status: change.status ?? existing.status,
    custom: existing.custom ?? '{}',
  }, updatedAt);
}

/** AI 工具移动用例：保留其余字段，只替换 module_id。 */
export async function moveAgentCaseSync(
  caseId: number,
  existing: Record<string, any>,
  moduleId: number,
  updatedAt: string,
): Promise<void> {
  await updateAgentCaseSync(caseId, existing, {}, moduleId, updatedAt);
}
