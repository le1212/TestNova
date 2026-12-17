/** 用例适用端服务：多对多维护与「用例 × 端」执行实例展开。数据访问在 repositories/caseEndpoints.ts。 */
import { asyncDb } from '../../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import {
  deleteCaseEndpoints,
  insertCaseEndpoint,
  listCaseEndpointIds,
  listCaseEndpointNames,
  listCaseEndpointPairs,
  listEndpointNamesByIds,
  listProjectEndpoints,
} from '../repositories/caseEndpoints.js';

export async function caseEndpointIds(caseId: number, database: AsyncQueryable = asyncDb): Promise<number[]> {
  return listCaseEndpointIds(caseId, database);
}

export async function setCaseEndpoints(caseId: number, endpointIds: number[], database: AsyncDatabase = asyncDb): Promise<void> {
  await database.tx(async (tx) => {
    await replaceCaseEndpoints(caseId, endpointIds, tx);
  });
}

/** 已处于异步事务内的调用方使用：不自行开启事务，直接复用传入连接。 */
export async function replaceCaseEndpoints(caseId: number, endpointIds: number[], database: AsyncQueryable = asyncDb): Promise<void> {
  await deleteCaseEndpoints(caseId, database);
  for (const endpointId of [...new Set(endpointIds)]) {
    await insertCaseEndpoint(caseId, Number(endpointId), database);
  }
}

/**
 * 展开某用例在轮次内的执行实例（端维度）。
 * - 用例未标注适用端 → 单实例 [null]（不分端）；
 * - 轮次范围非空时与适用端取交集，交集为空时回退单实例 [null]（保证用例仍可执行）。
 * database 可注入：回归批次与测试在同一事务/内存库内复用同一口径。
 */
export async function roundInstancesForCase(caseId: number, scopeEndpoints: number[], database: AsyncQueryable = asyncDb): Promise<Array<number | null>> {
  const applicable = await caseEndpointIds(caseId, database);
  if (!applicable.length) return [null];
  const scoped = scopeEndpoints.length ? applicable.filter((id) => scopeEndpoints.includes(id)) : applicable;
  return scoped.length ? scoped : [null];
}

/** 批量版 roundInstancesForCase：一次查全部用例的适用端，消除执行页首屏逐用例 2 次查询的 N+1。 */
export async function roundInstancesByCaseIds(caseIds: number[], scopeEndpoints: number[], database: AsyncQueryable = asyncDb): Promise<Map<number, Array<number | null>>> {
  const map = new Map<number, Array<number | null>>(caseIds.map((id) => [Number(id), [null]]));
  if (!caseIds.length) return map;
  const rows = await listCaseEndpointPairs(caseIds.map(Number), database);
  const byCase = new Map<number, number[]>();
  for (const row of rows) {
    const list = byCase.get(Number(row.case_id)) || [];
    list.push(Number(row.endpoint_id));
    byCase.set(Number(row.case_id), list);
  }
  for (const caseId of caseIds) {
    const applicable = byCase.get(Number(caseId)) || [];
    if (!applicable.length) continue; // 未标注适用端 → 保持 [null]
    const scoped = scopeEndpoints.length ? applicable.filter((id) => scopeEndpoints.includes(id)) : applicable;
    map.set(Number(caseId), scoped.length ? scoped : [null]);
  }
  return map;
}

export async function endpointNamesByIds(endpointIds: Array<number | null>, database: AsyncQueryable = asyncDb): Promise<Map<number | null, string | null>> {
  const map = new Map<number | null, string | null>([[null, null]]);
  const ids = [...new Set(endpointIds.filter((id): id is number => id !== null))];
  if (!ids.length) return map;
  const rows = await listEndpointNamesByIds(ids, database);
  for (const row of rows) map.set(Number(row.id), row.name);
  return map;
}

/** 批量取一组用例的涉及端名称（保持端排序），返回 case_id → 名称数组。 */
export async function endpointNamesByCaseIds(caseIds: number[], database: AsyncQueryable = asyncDb): Promise<Map<number, string[]>> {
  const map = new Map<number, string[]>(caseIds.map((id) => [Number(id), []]));
  if (!caseIds.length) return map;
  const rows = await listCaseEndpointNames(caseIds.map(Number), database);
  for (const row of rows) map.get(Number(row.case_id))?.push(String(row.name));
  return map;
}

/**
 * 把端参数（端 ID / 名称 / 标识，可混用；单个值或数组均可）解析为本项目内的端 ID 去重集合。
 * 未命中时返回错误并列出已启用端，供调用方（模型）自行纠正。
 */
export async function resolveEndpointTerms(projectId: number, terms: unknown, database: AsyncQueryable = asyncDb): Promise<{ ok: true; ids: number[] } | { ok: false; error: string }> {
  const list = Array.isArray(terms) ? terms : [terms];
  const rows = await listProjectEndpoints(projectId, database);
  const enabledLabels = rows
    .filter((row) => row.enabled)
    .map((row) => `${row.name}(${row.endpoint_key})`);
  const byLabel = new Map<string, number>();
  for (const row of rows) {
    byLabel.set(String(row.endpoint_key).trim().toLowerCase(), Number(row.id));
    byLabel.set(String(row.name).trim().toLowerCase(), Number(row.id));
  }
  const ids: number[] = [];
  for (const term of list) {
    const label = String(term ?? '').trim();
    if (!label) continue;
    const asNumber = Number(label);
    const byId = Number.isInteger(asNumber) && asNumber > 0 ? rows.find((row) => Number(row.id) === asNumber) : undefined;
    const resolved = byId ? Number(byId.id) : byLabel.get(label.toLowerCase());
    if (!resolved) {
      return { ok: false, error: `未找到端「${label}」。当前项目可用端：${enabledLabels.length ? enabledLabels.join('、') : '（无已启用端）'}` };
    }
    ids.push(resolved);
  }
  return { ok: true, ids: [...new Set(ids)] };
}
