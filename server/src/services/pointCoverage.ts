/**
 * 需求点覆盖治理（P0）：
 * - 覆盖报告：零覆盖需求点清单（回归 v2 的必测追溯链依赖「需求点 → 挂接用例」）；
 * - 存量归属预览：用词面相似度把未挂接用例匹配到最贴合的需求点（复用 caseSimilarity 引擎），只出建议不写库；
 * - 归属应用：按预览结果批量落 requirement_point_id（幂等，仅更新当前为空的行）；
 * - AI 补齐：零覆盖点批量生成用例（复用 generateCases + /cases/import-ai 落库管线，生成即落链）。
 *
 * SQL 全部位于 repositories/coverage.ts；本文件仅保留口径与相似度编排。
 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import {
  countUnlinkedCasesAsync,
  findCasesForPointLinkingAsync,
  findCoverageSummaryCountsAsync,
  findValidRequirementPointIdsAsync,
  listUncoveredPointsAsync,
  listUnlinkedCasesForPreviewAsync,
  pointCaseExistsSql,
  pointCaseCountSql,
  pointLinkCoveredSql,
  updateCaseRequirementPointAsync,
} from '../modules/requirements/public.js';

/** 过渡：routes 仍从这里引用点级覆盖 SQL 片段，路由 SQL 下沉后删除。 */
export { pointCaseExistsSql, pointCaseCountSql, pointLinkCoveredSql };

/**
 * 点级覆盖口径（全站唯一来源）：E2E 用例验证流程串联，不计入需求点覆盖；
 * 链路覆盖单独统计「该点被任一已有 E2E 用例的场景经过」，两者不可互相替代。
 */

export interface PointCoverageRow {
  point_id: number;
  requirement_id: number;
  requirement_name: string;
  point_title: string;
  point_description: string | null;
  priority: string;
  /** 点级专项用例数（不含 E2E） */
  case_count: number;
  /** 该点是否被已有 E2E 用例的场景经过（链路覆盖，不等于点级覆盖） */
  link_covered: number;
}

const LINK_PREVIEW_LIMIT = 500;

/** 零覆盖需求点清单：无点级专项用例挂接（E2E 不计入；按优先级排序，供治理工作台与 AI 补齐消费）。 */
export function listUncoveredPoints(projectId: number, limit = 500, database: AsyncQueryable = asyncDb): Promise<PointCoverageRow[]> {
  return listUncoveredPointsAsync(projectId, limit, database);
}

export interface ProjectCoverageSummary {
  total_points: number;
  /** 点级覆盖：有点级专项用例（不含 E2E） */
  covered_points: number;
  uncovered_points: number;
  coverage_rate: number;
  /** 链路覆盖：被任一已有 E2E 用例的场景经过的点数（不含 E2E 之外的用例） */
  link_covered_points: number;
  unlinked_cases: number;
  /** 未挂接用例中，按相似度预览可归入零覆盖需求点的数量（仅预览口径，非承诺） */
  linkable_preview_count: number | null;
}

/** 项目覆盖总览：给治理工作台首屏，linkable_preview_count 由调用方按需填充（懒计算）。 */
export async function coverageSummary(projectId: number, linkablePreviewCount: number | null = null, database: AsyncQueryable = asyncDb): Promise<ProjectCoverageSummary> {
  const row = await findCoverageSummaryCountsAsync(projectId, database);
  const total = Number(row?.total_points || 0);
  const covered = Number(row?.covered_points || 0);
  const linkCovered = Number(row?.link_covered_points || 0);
  const unlinked = await countUnlinkedCasesAsync(projectId, database);
  return {
    total_points: total,
    covered_points: covered,
    uncovered_points: total - covered,
    coverage_rate: total ? Math.round((covered / total) * 100) : 0,
    link_covered_points: linkCovered,
    unlinked_cases: unlinked,
    linkable_preview_count: linkablePreviewCount,
  };
}

export interface CaseLinkSuggestion {
  case_id: number;
  external_id: string | null;
  title: string;
  module_name: string | null;
  point_id: number;
  point_title: string;
  requirement_name: string;
  similarity: number;
}

/**
 * 存量用例归属预览：每条未挂接用例与每个零覆盖需求点做内容比对，
 * 取相似度最高且 ≥ 阈值的点。词面 Dice 引擎（与用例查重同源），零模型成本、可解释。
 */
export async function previewCasePointLinks(projectId: number, options: { limit?: number; minSimilarity?: number } = {}, database: AsyncQueryable = asyncDb): Promise<{ suggestions: CaseLinkSuggestion[]; scanned_cases: number; uncovered_points: number }> {
  const limit = Math.max(1, Math.min(LINK_PREVIEW_LIMIT, options.limit ?? 300));
  const minSimilarity = Math.max(0.3, Math.min(0.95, options.minSimilarity ?? 0.5));

  const uncovered = await listUncoveredPointsAsync(projectId, 2000, database);

  const cases = await listUnlinkedCasesForPreviewAsync(projectId, limit, database);

  // 相似度方向：把每个零覆盖需求点的标题作为「查询用例」，在未挂接用例库里找最相似的一条。
  // 不复用 caseSimilarity 引擎：其 0.75 阈值 + 1.67 长度比闸门按「查重」口径设计（宁漏勿错），
  // 而覆盖归属是「建议 + 人工确认」场景，需要更宽的召回（0.45 起报）。自算 Dice：
  // 归一化（半角/小写/去标点）与引擎同口径，字符 bigram 对中文短标题足够可靠，零模型成本。
  function similarityOf(left: string, right: string): number {
    const a = normalizeForSimilar(left);
    const b = normalizeForSimilar(right);
    if (a.length < 2 || b.length < 2) return 0;
    const gramsA = new Set<string>();
    const gramsB = new Set<string>();
    for (let index = 0; index < a.length - 1; index++) gramsA.add(a.slice(index, index + 2));
    for (let index = 0; index < b.length - 1; index++) gramsB.add(b.slice(index, index + 2));
    let shared = 0;
    for (const gram of gramsA) if (gramsB.has(gram)) shared++;
    return Math.round((2 * shared / (gramsA.size + gramsB.size)) * 1000) / 1000;
  }

  function normalizeForSimilar(text: string): string {
    return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  }

  const caseTitles = cases.map((row) => ({ id: Number(row.id), title: String(row.title || '') }));
  const suggestions: CaseLinkSuggestion[] = [];
  for (const point of uncovered) {
    if (normalizeForSimilar(point.point_title).length < 2) continue;
    let best: { id: number; similarity: number } | null = null;
    for (const item of caseTitles) {
      const similarity = similarityOf(point.point_title, item.title);
      if (similarity < minSimilarity) continue;
      if (!best || similarity > best.similarity || (similarity === best.similarity && item.id < best.id)) {
        best = { id: item.id, similarity };
      }
    }
    if (!best) continue;
    const row = cases.find((item) => Number(item.id) === best!.id)!;
    suggestions.push({
      case_id: Number(row.id),
      external_id: row.external_id ?? null,
      title: String(row.title || ''),
      module_name: row.module_name ?? null,
      point_id: point.point_id,
      point_title: point.point_title,
      requirement_name: point.requirement_name,
      similarity: best.similarity,
    });
  }
  suggestions.sort((left, right) => right.similarity - left.similarity || left.case_id - right.case_id);
  return { suggestions, scanned_cases: cases.length, uncovered_points: uncovered.length };
}

export interface ApplyLinksResult {
  updated: number;
  skipped: number;
  invalid: Array<{ case_id: number; reason: string }>;
}

/**
 * 应用归属建议：幂等——只更新当前 requirement_point_id 为空的用例；
 * 点与用例都重新校验同项目归属，前端传来的建议可能已过期。
 */
export async function applyCasePointLinks(projectId: number, links: Array<{ case_id: number; point_id: number }>): Promise<ApplyLinksResult> {
  const uniqueLinks = new Map<number, number>();
  for (const link of Array.isArray(links) ? links : []) {
    const caseId = Number(link?.case_id);
    const pointId = Number(link?.point_id);
    if (!Number.isInteger(caseId) || caseId <= 0 || !Number.isInteger(pointId) || pointId <= 0) continue;
    if (!uniqueLinks.has(caseId)) uniqueLinks.set(caseId, pointId);
  }
  if (!uniqueLinks.size) return { updated: 0, skipped: 0, invalid: [] };

  const caseRows = await findCasesForPointLinkingAsync(projectId, [...uniqueLinks.keys()]);
  const caseById = new Map(caseRows.map((row) => [Number(row.id), row]));

  const pointRows = await findValidRequirementPointIdsAsync(projectId, [...new Set(uniqueLinks.values())]);
  const validPointIds = new Set(pointRows.map((row) => Number(row.id)));

  let updated = 0;
  let skipped = 0;
  const invalid: Array<{ case_id: number; reason: string }> = [];
  await asyncDb.tx(async (tx) => {
    for (const [caseId, pointId] of uniqueLinks.entries()) {
      const caseRow = caseById.get(caseId);
      if (!caseRow) {
        invalid.push({ case_id: caseId, reason: '用例不存在或不属于当前项目' });
        continue;
      }
      if (caseRow.requirement_point_id != null) {
        skipped++;
        continue;
      }
      if (!validPointIds.has(pointId)) {
        invalid.push({ case_id: caseId, reason: '需求点不存在或已覆盖' });
        continue;
      }
      await updateCaseRequirementPointAsync(caseId, pointId, tx);
      updated++;
    }
  });
  return { updated, skipped, invalid };
}
