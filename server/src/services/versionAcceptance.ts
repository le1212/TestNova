/** 版本验收口径：跨全部轮次按（用例 × 被测端）取最新一次有效执行结果，再按用例汇总。
 *
 *  为什么不能只看最近一轮：版本内的后续轮次通常只回归上一轮的失败/阻塞/跳过用例（批次子集），
 *  其通过率的分母是子集而不是版本用例全集，不能代表验收结论。验收必须回到「每条用例当前是否通过」，
 *  即取该用例每个适用端在全部轮次中的最后一次结果；多端用例任一端未通过即不计通过。
 */
import type { AsyncQueryable } from '../db/async.js';
import {
  listActiveVersionCaseIds,
  listLatestAcceptanceRecords,
  listVersionCaseEndpointPairs,
} from '../repositories/reports.js';
import { listProjectEndpoints } from '../modules/projects/index.js';
import { findVersionProjectId } from '../modules/versions/index.js';

export type AcceptanceResult = 'passed' | 'failed' | 'blocked' | 'skipped';

/** 用例级结论：失败 > 阻塞 > 跳过 > 部分端未执行 > 通过（越靠前越阻断验收）。 */
export type AcceptanceCaseStatus = AcceptanceResult | 'partial';

export interface AcceptanceEndpointStats {
  /** 端名；「不分端」用于未指定适用端的用例。 */
  endpoint: string;
  /** 该端适用用例数（当前适用端为互斥集合，按用例去重）。 */
  cases: number;
  /** 该端已产生有效执行结论的用例数。 */
  executed: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  /** 通过用例 / 已执行用例（百分数，保留一位小数）。 */
  passRate: number;
}

export interface AcceptanceFailedInstance {
  caseId: number;
  title: string;
  priority: string;
  /** 端名；null 表示执行记录未登记端且无法归属。 */
  endpoint: string | null;
  roundName: string | null;
  executedAt: string;
  defectNo: string | null;
}

export interface VersionAcceptance {
  /** 版本用例总数（排除已删除用例）。 */
  totalCases: number;
  /** 已执行用例数：任一适用端产生最新结论的用例。 */
  executed: number;
  unexecuted: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  /** 有执行结论但存在适用端未执行、且无失败/阻塞/跳过的用例。 */
  partial: number;
  /** 全部执行用例中判为通过的占比（百分数，保留一位小数）。 */
  passRate: number;
  /** 已执行用例 / 版本用例总数（百分数，保留一位小数）。 */
  executeRate: number;
  byEndpoint: AcceptanceEndpointStats[];
  /** 已执行用例 ID：供报表与未执行清单共用同一集合，避免口径分叉。 */
  executedCaseIds: number[];
  /** 最新结论为失败的执行实例（用例 × 端），供报告列示当前失败项。 */
  failedInstances: AcceptanceFailedInstance[];
}

const RESULT_RANK: Record<AcceptanceCaseStatus, number> = {
  passed: 0,
  partial: 1,
  skipped: 2,
  blocked: 3,
  failed: 4,
};

const VALID_RESULTS: AcceptanceResult[] = ['passed', 'failed', 'blocked', 'skipped'];

/** 百分比保留一位小数：整数取整会把 99.9% 显示成 100%，与失败条数自相矛盾。 */
function percent(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : 0;
}

interface LatestRow {
  record_id: number;
  case_id: number;
  endpoint_id: number | null;
  result: AcceptanceResult;
  round_name: string | null;
  executed_at: string | null;
  title: string;
  priority: string | null;
  defect_no: string | null;
}

export async function computeVersionAcceptance(database: AsyncQueryable, versionId: number): Promise<VersionAcceptance> {
  const version = await findVersionProjectId(versionId, database);
  const enabledEndpoints = version
    ? await listProjectEndpoints(version.project_id, false, database)
    : [];
  const endpointName = new Map(enabledEndpoints.map((row) => [Number(row.id), String(row.name)]));

  // 验收范围 = 版本用例集（排除软删用例）；适用端取当前启用端。
  const caseIds = new Set(await listActiveVersionCaseIds(versionId, database));

  const applicable = new Map<number, number[]>();
  if (version && enabledEndpoints.length) {
    const rows = await listVersionCaseEndpointPairs(versionId, version.project_id, database);
    for (const row of rows) {
      const caseId = Number(row.case_id);
      const endpointId = Number(row.endpoint_id);
      if (!caseIds.has(caseId) || !endpointName.has(endpointId)) continue;
      const list = applicable.get(caseId) || [];
      if (!list.includes(endpointId)) list.push(endpointId);
      applicable.set(caseId, list);
    }
  }

  // 每个（用例 × 记录端）取版本内最后一次有效结果；同轮内多次执行由 MAX(id) 收敛。
  const latest = await listLatestAcceptanceRecords(versionId, VALID_RESULTS, database) as LatestRow[];

  // 端归属：记录端有效且仍在该用例适用端内才计入分端；历史未登记端的记录在唯一适用端时归入该端。
  // 归属后按（用例 × 归属端）再收敛一次：同一实例可能同时存在「未登记端」与「已登记端」的历史记录。
  type ResolvedInstance = { row: LatestRow; endpoint: number | null | undefined };
  const instances = new Map<string, ResolvedInstance>();
  for (const row of latest) {
    const caseId = Number(row.case_id);
    if (!caseIds.has(caseId)) continue;
    const required = applicable.get(caseId) || [];
    const recorded = row.endpoint_id === null ? null : Number(row.endpoint_id);
    let endpoint: number | null | undefined;
    if (recorded !== null) {
      // 停用端或已移出适用端的历史结果不再属于当前验收范围。
      if (!endpointName.has(recorded) || (required.length > 0 && !required.includes(recorded))) continue;
      endpoint = recorded;
    } else if (required.length === 0) {
      endpoint = null;
    } else if (required.length === 1) {
      endpoint = required[0];
    } else {
      // 多端用例的历史无端记录无法归属到具体端，只计入用例结论。
      endpoint = undefined;
    }
    const key = `${caseId}:${endpoint === undefined ? 'ambiguous' : endpoint ?? 'none'}`;
    const previous = instances.get(key);
    if (!previous || Number(row.record_id) > Number(previous.row.record_id)) instances.set(key, { row, endpoint });
  }

  const caseStatus = new Map<number, AcceptanceCaseStatus>();
  const covered = new Map<number, Set<number | null>>();
  const endpointAgg = new Map<number | null, Record<AcceptanceResult, number>>();
  const failedInstances: AcceptanceFailedInstance[] = [];

  for (const { row, endpoint } of instances.values()) {
    const caseId = Number(row.case_id);
    const result = row.result;

    const bucket = covered.get(caseId) || new Set<number | null>();
    bucket.add(endpoint === undefined ? null : endpoint);
    covered.set(caseId, bucket);

    const current = caseStatus.get(caseId);
    if (!current || RESULT_RANK[result] > RESULT_RANK[current]) caseStatus.set(caseId, result);

    if (endpoint !== undefined) {
      const agg = endpointAgg.get(endpoint) || { passed: 0, failed: 0, blocked: 0, skipped: 0 };
      agg[result] += 1;
      endpointAgg.set(endpoint, agg);
    }

    if (result === 'failed') {
      failedInstances.push({
        caseId,
        title: String(row.title || ''),
        priority: String(row.priority || ''),
        endpoint: endpoint === undefined || endpoint === null ? null : endpointName.get(endpoint) || null,
        roundName: row.round_name,
        executedAt: String(row.executed_at || ''),
        defectNo: row.defect_no,
      });
    }
  }

  // 执行了但没有覆盖全部适用端：判为「部分端未执行」，避免把多端用例的单端通过当成整体通过。
  for (const caseId of covered.keys()) {
    if (caseStatus.get(caseId) === 'passed') {
      const required = applicable.get(caseId) || [];
      if (required.length > 0) {
        const done = covered.get(caseId)!;
        if (required.some((endpointId) => !done.has(endpointId))) caseStatus.set(caseId, 'partial');
      }
    }
  }

  const tally: Record<AcceptanceCaseStatus, number> = { passed: 0, failed: 0, blocked: 0, skipped: 0, partial: 0 };
  for (const status of caseStatus.values()) tally[status] += 1;
  const executed = caseStatus.size;

  const byEndpoint: AcceptanceEndpointStats[] = [];
  const pushRow = (endpoint: string, cases: number, agg: Record<AcceptanceResult, number> | undefined) => {
    const counts = agg || { passed: 0, failed: 0, blocked: 0, skipped: 0 };
    const rowExecuted = counts.passed + counts.failed + counts.blocked + counts.skipped;
    if (!cases && !rowExecuted) return;
    byEndpoint.push({
      endpoint,
      cases,
      executed: rowExecuted,
      passed: counts.passed,
      failed: counts.failed,
      blocked: counts.blocked,
      skipped: counts.skipped,
      passRate: percent(counts.passed, rowExecuted),
    });
  };
  const applicableCount = new Map<number, number>();
  for (const list of applicable.values()) {
    for (const endpointId of list) applicableCount.set(endpointId, (applicableCount.get(endpointId) || 0) + 1);
  }
  for (const endpoint of enabledEndpoints) {
    const endpointId = Number(endpoint.id);
    pushRow(String(endpoint.name), applicableCount.get(endpointId) || 0, endpointAgg.get(endpointId));
  }
  const unassignedCases = caseIds.size - applicable.size;
  pushRow('不分端', unassignedCases, endpointAgg.get(null) as Record<AcceptanceResult, number> | undefined);

  return {
    totalCases: caseIds.size,
    executed,
    unexecuted: Math.max(0, caseIds.size - executed),
    passed: tally.passed,
    failed: tally.failed,
    blocked: tally.blocked,
    skipped: tally.skipped,
    partial: tally.partial,
    passRate: percent(tally.passed, executed),
    executeRate: percent(executed, caseIds.size),
    executedCaseIds: [...caseStatus.keys()],
    byEndpoint,
    failedInstances,
  };
}
