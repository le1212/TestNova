/**
 * 测试点 → 用例的存量关联修复：
 * 只在同一需求点下找候选，避免跨模块误挂；预览只出建议，应用时逐条复核归属并幂等写入 case_test_points。
 */
import { asyncDb } from '../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../db/async.js';
import { fingerprintSimilarity, similarityFingerprint } from '../modules/cases/public.js';
import {
  findCasesForLinking,
  findTestPointsForLinking,
  insertCaseTestPointLink,
  listCaseCandidatesForLinking,
  listUnlinkedTestPointsForLinking,
} from '../modules/requirements/public.js';

export interface CaseCandidateRow {
  id: number;
  title: string;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
  requirement_point_id: number | null;
}

export interface CaseLinkSuggestion {
  test_point_id: number;
  test_point_title: string;
  requirement_point_id: number;
  requirement_point_title: string;
  case_id: number;
  case_title: string;
  similarity: number;
}

export interface PreviewCaseLinksOptions {
  requirementPointId?: number | null;
  testPointIds?: number[];
  minSimilarity?: number;
}

export interface PreviewCaseLinksResult {
  scanned_test_points: number;
  scanned_cases: number;
  suggestions: CaseLinkSuggestion[];
  min_similarity: number;
}

export interface ApplyCaseLinksResult {
  linked: number;
  invalid: Array<{ test_point_id: number; case_id: number; reason: string }>;
}

/** 测试点与用例的文本指纹：标题用来做主匹配，正文用来补充语义。 */
function linkTextOf(values: Array<string | null | undefined>): string {
  return values.map((value) => String(value || '').trim()).filter(Boolean).join('；');
}

interface IndexedCase extends CaseCandidateRow {
  titleFp: ReturnType<typeof similarityFingerprint>;
  bodyFp: ReturnType<typeof similarityFingerprint>;
}

/** 预览是纯读操作：用例指纹只算一次，避免 122 个测试点 × 1400 条用例反复建 bigram 集合。 */
function indexCase(testCase: CaseCandidateRow): IndexedCase {
  return {
    ...testCase,
    titleFp: similarityFingerprint(testCase.title),
    bodyFp: similarityFingerprint(linkTextOf([testCase.title, testCase.precondition, testCase.steps, testCase.expected])),
  };
}

/** 预览：只处理当前没有任何有效用例关联的测试点，返回每条测试点最相似的一条候选用例。 */
export async function previewTestPointCaseLinks(
  database: AsyncQueryable = asyncDb,
  projectId: number,
  requirementId: number,
  options: PreviewCaseLinksOptions = {}
): Promise<PreviewCaseLinksResult> {
  const requestedIds = [...new Set((options.testPointIds ?? [])
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0))];
  const minSimilarity = Math.max(0.3, Math.min(0.9, options.minSimilarity ?? 0.45));
  const testPoints = await listUnlinkedTestPointsForLinking(
    requirementId,
    { requirementPointId: options.requirementPointId, testPointIds: requestedIds },
    500,
    database,
  );
  const cases = await listCaseCandidatesForLinking(requirementId, projectId, 3000, database);
  const casesByPoint = new Map<number, IndexedCase[]>();
  for (const testCase of cases) {
    const pointId = Number(testCase.requirement_point_id);
    if (!casesByPoint.has(pointId)) casesByPoint.set(pointId, []);
    casesByPoint.get(pointId)!.push(indexCase(testCase));
  }
  const suggestions: CaseLinkSuggestion[] = [];
  for (const testPoint of testPoints) {
    const candidates = casesByPoint.get(Number(testPoint.requirement_point_id)) || [];
    if (!candidates.length) continue;
    const titleFp = similarityFingerprint(String(testPoint.title || ''));
    const bodyFp = similarityFingerprint(linkTextOf([testPoint.title, testPoint.expected, testPoint.source_excerpt, testPoint.detail]));
    let best: { testCase: IndexedCase; score: number } | null = null;
    for (const testCase of candidates) {
      const titleScore = fingerprintSimilarity(titleFp, testCase.titleFp);
      const bodyScore = fingerprintSimilarity(bodyFp, testCase.bodyFp);
      const score = Math.round(Math.max(titleScore, bodyScore * 0.9) * 1000) / 1000;
      if (score < minSimilarity) continue;
      if (!best || score > best.score || (score === best.score && testCase.id < best.testCase.id)) {
        best = { testCase, score };
      }
    }
    if (!best) continue;
    suggestions.push({
      test_point_id: Number(testPoint.id),
      test_point_title: String(testPoint.title || ''),
      requirement_point_id: Number(testPoint.requirement_point_id),
      requirement_point_title: String(testPoint.requirement_point_title || ''),
      case_id: Number(best.testCase.id),
      case_title: String(best.testCase.title || ''),
      similarity: best.score,
    });
  }
  suggestions.sort((left, right) => right.similarity - left.similarity || left.test_point_id - right.test_point_id);
  return {
    scanned_test_points: testPoints.length,
    scanned_cases: cases.length,
    suggestions,
    min_similarity: minSimilarity,
  };
}

/** 应用：逐条复核测试点与用例的归属，幂等写入；无效建议跳过并返回原因。 */
export async function applyTestPointCaseLinks(
  database: AsyncDatabase = asyncDb,
  projectId: number,
  requirementId: number,
  suggestions: Array<{ test_point_id?: unknown; case_id?: unknown }>
): Promise<ApplyCaseLinksResult> {
  const testPointIds = [...new Set(suggestions.map((item) => Number(item?.test_point_id)).filter((id) => Number.isInteger(id) && id > 0))];
  const caseIds = [...new Set(suggestions.map((item) => Number(item?.case_id)).filter((id) => Number.isInteger(id) && id > 0))];
  const testPointRows = await findTestPointsForLinking(testPointIds, requirementId, database);
  const caseRows = await findCasesForLinking(caseIds, database);
  const testPointById = new Map(testPointRows.map((row) => [Number(row.id), row]));
  const caseById = new Map(caseRows.map((row) => [Number(row.id), row]));
  let linked = 0;
  const invalid: ApplyCaseLinksResult['invalid'] = [];
  await database.tx(async () => {
    for (const suggestion of suggestions) {
      const testPointId = Number(suggestion?.test_point_id);
      const caseId = Number(suggestion?.case_id);
      const testPoint = testPointById.get(testPointId);
      const testCase = caseById.get(caseId);
      if (!testPoint) {
        invalid.push({ test_point_id: testPointId, case_id: caseId, reason: '测试点不存在或不属于当前需求文档' });
        continue;
      }
      if (!testCase || Number(testCase.project_id) !== projectId) {
        invalid.push({ test_point_id: testPointId, case_id: caseId, reason: '用例不存在、已删除或不属于当前项目' });
        continue;
      }
      // 同一需求点校验：两侧都必须显式归属（双 NULL 的 Number(null)=0 会空转通过，产生跨文档脏链）
      if (testCase.requirement_point_id == null || testPoint.requirement_point_id == null
        || Number(testCase.requirement_point_id) !== Number(testPoint.requirement_point_id)) {
        invalid.push({ test_point_id: testPointId, case_id: caseId, reason: '用例与测试点不属于同一需求点' });
        continue;
      }
      linked += await insertCaseTestPointLink(caseId, testPointId, projectId, 'manual_repair', database);
    }
  });
  return { linked, invalid };
}
