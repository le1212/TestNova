/**
 * 需求分类驱动的模块树（源头治理）：
 * 项目还没有模块树时，按「端 → 需求点分类」自动生成两级模块，并把未归属模块的用例按所属需求点回填。
 * 供用例生成、用例导入与一次性回填脚本共用；只补空 module_id，不覆盖人工归属。
 */
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import {
  assignCaseModule,
  countModulesByProject,
  findModuleByParentAndName,
  insertModuleBootstrapAudit,
  listCasesMissingModule,
  listProjectModuleRows,
  listRequirementCategoryGroups,
  nextModuleSort,
} from '../repositories/modules.js';
import { insertModule, updateModuleCode } from '../../modtree/public.js';

export interface BootstrappedModule {
  id: number;
  name: string;
  parent_name: string | null;
}

export interface BootstrapResult {
  /** 本次新建的模块（幂等：已存在的不会重复建） */
  created: BootstrappedModule[];
  /** 项目已有模块数（onlyWhenEmpty 跳过时也会返回） */
  existing: number;
  /** 参与建树的「端 + 分类」组合数 */
  groups: number;
}

export interface BackfillResult {
  updated: number;
  /** 无分类或找不到对应模块、保持未分类的用例数 */
  unmatched: number;
}

/**
 * 按「端 → 需求点分类」幂等生成两级模块。
 * onlyWhenEmpty（默认 true）：项目已有任何模块时不动，避免污染人工维护的模块树；
 * 一次性回填脚本可传 false 补齐缺失的分类模块。
 */
export async function bootstrapRequirementModules(
  database: AsyncDatabase,
  projectId: number,
  options: { onlyWhenEmpty?: boolean; auditUser?: string } = {},
): Promise<BootstrapResult> {
  let result: BootstrapResult | undefined;
  await database.tx(async (tx) => {
    result = await bootstrapRequirementModulesInTx(tx, projectId, options);
  });
  return result!;
}

/** 已处于事务内的调用方使用：复用传入 tx，不再开启事务。 */
export async function bootstrapRequirementModulesInTx(
  database: AsyncQueryable,
  projectId: number,
  options: { onlyWhenEmpty?: boolean; auditUser?: string } = {},
): Promise<BootstrapResult> {
  const existing = await countModulesByProject(projectId, database);
  const onlyWhenEmpty = options.onlyWhenEmpty !== false;
  if (onlyWhenEmpty && existing > 0) return { created: [], existing, groups: 0 };

  const groups = await listRequirementCategoryGroups(projectId, database);
  if (!groups.length) return { created: [], existing, groups: 0 };

  const created: BootstrappedModule[] = [];

  const ensureModule = async (
    tx: AsyncQueryable,
    name: string,
    parentId: number | null,
    parentName: string | null,
  ): Promise<number> => {
    const found = await findModuleByParentAndName(projectId, parentId, name, tx);
    if (found) return found.id;
    const sort = await nextModuleSort(projectId, parentId, tx);
    const id = await insertModule({ projectId, name, code: '', sort, parentId }, tx);
    await updateModuleCode(id, `MOD${id}`, tx);
    created.push({ id, name, parent_name: parentName });
    return id;
  };

  const endpointNames = new Map<number | null, string>();
  for (const group of groups) {
    if (!endpointNames.has(group.endpoint_id)) {
      endpointNames.set(group.endpoint_id, group.endpoint_id == null ? '未分端' : group.endpoint_name || `端 ${group.endpoint_id}`);
    }
  }

  // 顶层按端；无端归属的需求点归入「未分端」，避免分类散落到根级造成歧义
  const endpointModuleIds = new Map<number | null, number>();
  for (const [endpointId, name] of endpointNames) {
    endpointModuleIds.set(endpointId, await ensureModule(database, name, null, null));
  }
  for (const group of groups) {
    const parentName = endpointNames.get(group.endpoint_id) || null;
    await ensureModule(database, group.category, endpointModuleIds.get(group.endpoint_id) ?? null, parentName);
  }

  if (created.length && options.auditUser !== '') {
    await insertModuleBootstrapAudit({
      user: options.auditUser || 'system',
      projectId,
      detail: `按需求分类自动创建 ${created.length} 个模块（${[...new Set(endpointNames.values())].join('、')}）`,
    }, database);
  }

  return { created, existing, groups: groups.length };
}

/** 把未归属模块的用例按「所属需求点 → 端 + 分类」回填；只补空，不覆盖人工归属。 */
export async function backfillCaseModulesFromPoints(
  database: AsyncDatabase,
  projectId: number,
  options: { caseIds?: number[] } = {},
): Promise<BackfillResult> {
  let result: BackfillResult | undefined;
  await database.tx(async (tx) => {
    result = await backfillCaseModulesFromPointsInTx(tx, projectId, options);
  });
  return result!;
}

/** 已处于事务内的调用方使用：复用传入 tx，不再开启事务。 */
export async function backfillCaseModulesFromPointsInTx(
  database: AsyncQueryable,
  projectId: number,
  options: { caseIds?: number[] } = {},
): Promise<BackfillResult> {
  const moduleRows = await listProjectModuleRows(projectId, database);
  if (!moduleRows.length) return { updated: 0, unmatched: 0 };
  const moduleByKey = new Map(moduleRows.map((row) => [`${row.parent_name ?? ''}:${row.name}`, Number(row.id)]));

  const caseIds = [...new Set((options.caseIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  const rows = await listCasesMissingModule(projectId, caseIds, database);

  let updated = 0;
  let unmatched = 0;
  for (const row of rows) {
    const category = String(row.category || '').trim();
    const endpointName = row.endpoint_name || '未分端';
    const moduleId = category ? moduleByKey.get(`${endpointName}:${category}`) : undefined;
    if (!moduleId) {
      unmatched += 1;
      continue;
    }
    updated += await assignCaseModule(row.id, moduleId, database);
  }
  return { updated, unmatched };
}
