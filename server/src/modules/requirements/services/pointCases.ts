/**
 * 需求点批量关联用例（从用例库挑选已有用例，一次事务挂接）。
 *
 * 语义与覆盖治理的「存量归属」一致：用例最多归属一个需求点。
 * - 默认只挂接未关联用例；已关联其他需求点的用例计入 skipped，绝不静默改挂；
 * - 显式 relink 时才允许改挂（解除原需求点关联），由调用方要求用户二次确认；
 * - 已在本需求点的用例计入 unchanged，重复提交幂等；
 * - 大 id 列表按批查询，避免 SQLite 绑定变量上限；非法/已删除/跨项目用例计入 invalid。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncDatabase } from '../../../db/async.js';
import { findCasesForPointLinkingAsync, updateCaseRequirementPointAsync } from '../repositories/coverage.js';

/** 单次请求的用例上限：SQLite 单事务更新 1 万行仍在一秒内，超过说明选择范围需收窄。 */
export const MAX_LINK_CASES = 10000;

/** 单批 IN 查询的 id 数量：低于 SQLite 绑定变量上限，也避免超长 SQL 文本。 */
const ID_CHUNK = 500;

export interface LinkCasesResult {
  /** 本次新挂接的未关联用例数 */
  linked: number;
  /** 从其他需求点改挂过来的用例数 */
  relinked: number;
  /** 已关联其他需求点、因未开启改挂而跳过的用例数 */
  skipped: number;
  /** 已在本需求点、无需变更的用例数 */
  unchanged: number;
  /** 不存在 / 已删除 / 不属于当前项目的用例数 */
  invalid: number;
}

export async function linkCasesToRequirementPoint(
  database: AsyncDatabase = asyncDb,
  projectId: number,
  pointId: number,
  caseIds: number[],
  options: { relink?: boolean } = {}
): Promise<LinkCasesResult> {
  const unique = [...new Set((Array.isArray(caseIds) ? caseIds : [])
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0))];
  if (unique.length > MAX_LINK_CASES) throw new Error(`单次最多关联 ${MAX_LINK_CASES} 条用例`);

  const result: LinkCasesResult = { linked: 0, relinked: 0, skipped: 0, unchanged: 0, invalid: 0 };
  if (!unique.length) return result;

  const rows: Array<{ id: number; requirement_point_id: number | null }> = [];
  for (let start = 0; start < unique.length; start += ID_CHUNK) {
    rows.push(...await findCasesForPointLinkingAsync(projectId, unique.slice(start, start + ID_CHUNK), database));
  }
  // 先按 id 落序（结果与请求顺序无关，便于测试与排查）
  rows.sort((left, right) => Number(left.id) - Number(right.id));
  result.invalid = unique.length - rows.length;

  await database.tx(async (tx) => {
    for (const row of rows) {
      const current = row.requirement_point_id == null ? null : Number(row.requirement_point_id);
      if (current === pointId) {
        result.unchanged += 1;
        continue;
      }
      if (current != null && !options.relink) {
        result.skipped += 1;
        continue;
      }
      await updateCaseRequirementPointAsync(Number(row.id), pointId, tx);
      if (current != null) result.relinked += 1;
      else result.linked += 1;
    }
  });
  return result;
}
