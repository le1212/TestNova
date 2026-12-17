/** 需求测试点/用例生成：pointsB。 */
/** Requirement test-point extraction, case generation and failure analysis. */
import { type ScopedRequirementPoint, type ScopedTestPoint, TEST_POINT_DESIGN_RULES, TEST_POINT_OUTPUT_CONTRACT, chunkScopedPoints, loadPointAnalysisContext, scopedPointPromptText, EXTRACTION_JSON_OPTS, TEST_POINT_ARRAY_KEYS, pickTestPointArray, attributeScopedPoint, withChunkRetry, SCOPED_POINT_MAX_PER_CALL, SCOPED_POINT_MAX_RETRY, isSplittableFailure, aiCallConcurrency, REFLECT_MAX_INPUT_CHARS, reflectMissingPoints, REFLECT_MAX_OUTPUT, scopedPointKey } from './caseDesign-pointsA.js';
import { AiError, jsonCompletion, salvageJsonArrayByKeys } from './client.js';
import { mapWithConcurrency } from './concurrency.js';
import { skillContext } from './skills.js';

/** 长文档分块后逐块调用模型（单次十秒级），以小并发池执行；并发再高容易触发服务限流（client 已带 429 退避）。 */
export async function extractTestPointsForPoints(
  projectId: number,
  points: ScopedRequirementPoint[],
  opts?: { signal?: AbortSignal; docContext?: string; onProgress?: (_done: number, _total: number) => void }
): Promise<{ points: ScopedTestPoint[]; failures: string[] }> {
  const signal = opts?.signal;
  const scopeQuery = points.slice(0, 5).map((p) => `${p.title} ${p.description || ''}`).join('\n');
  const system =
    (await skillContext(projectId, scopeQuery, [], { inlineFiles: true })) +
    (opts?.docContext ? `\n${opts.docContext}\n术语含义与业务规则以【文档理解】为准；文档未写的内容按"无据禁出"处理。` : '') +
    `\n你是资深黑盒与 UI 测试专家。严格按下方注入的测试设计规范（Skill 及其附属文件，若无则按你自身的测试设计方法论）为输入的每个需求点（带编号，如 需求点#12）提取高价值测试点。当前需求文本就是唯一事实来源，不需要检索其他知识库。
${TEST_POINT_DESIGN_RULES}
point_id 必须填该测试点归属的需求点编号（数字）。
不要把控件名称或“验证页面适配”当作测试点。
有输入规则才用等价类/边界值；有多条件结果才用决策表/因果图；有状态、次数限制或锁定才用状态迁移；有业务链路才覆盖正常/异常/备选场景。
非功能维度按“有据必提、无据禁出”双闸处理，且每条 point 都要能指回需求原文依据：
- 兼容/响应式/可用性：需求涉及 Web/UI（页面、弹窗、浏览器、移动端或分辨率适配）时必须覆盖；测试点必须按端形态描述，小程序端没有浏览器、多标签页与 localStorage，浏览器专属验证（如多浏览器兼容、bfcache、标签页同步）不得写成小程序端的测试点；
- 需求点行首标注【端：X】时，该需求点的所有测试点只能描述 X 端的真实操作与形态，禁止出现其他端的操作（管理端不写小程序/App 的导航栈、微信授权、拨号盘，小程序/App 端不写浏览器、多标签页、localStorage）；原文若混写其他端内容，按标注端收敛，不得据此产出其他端测试点；
- 性能/安全/并发：需求有明确依据（SLA 或容量指标、高频/大批量场景、鉴权/敏感数据/越权入口、并发竞争）时必须覆盖；没有任何依据时一条不许出，禁止为凑分类编造。\n${TEST_POINT_OUTPUT_CONTRACT}`;
  const chunks = chunkScopedPoints(points);
  const analysisById = await loadPointAnalysisContext(points);
  /** 单次调用的输出条数预算放在 user 消息里：降级重跑时只换预算，不必重建 system */
  const budgetedPrompt = (chunkText: string, maxPerCall: number) =>
    `【输出预算】本次调用最多输出 ${maxPerCall} 条测试点（覆盖本批全部需求点），优先保留价值最高、维度互不重复的条目，其余由补漏轮补齐。\n\n${chunkText}\n\n${TEST_POINT_OUTPUT_CONTRACT}`;
  const extractOnce = async (chunk: ScopedRequirementPoint[], maxPerCall: number): Promise<{ points: ScopedTestPoint[]; salvaged: number }> => {
    const chunkText = chunk.map((point) => scopedPointPromptText(point, analysisById)).join('\n\n');
    try {
      const result = await jsonCompletion(budgetedPrompt(chunkText, maxPerCall), { system, signal, ...EXTRACTION_JSON_OPTS, expectedKeys: [...TEST_POINT_ARRAY_KEYS] });
      // 键在但值不是数组（形状重试后仍跑偏）视为该段失败，不能静默当 0 点成功；键全缺时 jsonCompletion 已带期望键重试并抛出带原始返回的详细错误
      const rawPoints = pickTestPointArray(result);
      if (!rawPoints) throw new AiError('AI 返回内容中没有测试点数组（输出可能被截断）');
      return { points: rawPoints.map((raw) => attributeScopedPoint(raw, chunk)).filter((p): p is ScopedTestPoint => !!p), salvaged: 0 };
    } catch (error) {
      // 输出撞到 max_tokens：从截断文本里抢救已闭合的测试点，保住的条目仍可用（详情由补漏轮补齐）
      const raw = error instanceof AiError ? error.raw : undefined;
      const points = raw
        ? salvageJsonArrayByKeys(raw, TEST_POINT_ARRAY_KEYS)
          .map((rawPoint) => attributeScopedPoint(rawPoint, chunk))
          .filter((p): p is ScopedTestPoint => !!p)
        : [];
      if (!points.length) throw error;
      return { points, salvaged: points.length };
    }
  };
  /** 截断/JSON 失败时按需求点对半拆开重跑：比“压缩输出”更能保住详细度，也避免整段失败拖垮批量任务。 */
  const extractChunk = async (chunk: ScopedRequirementPoint[], depth = 0): Promise<{ points: ScopedTestPoint[]; error: string }> => {
    const failureOf = (error: unknown) => ({ points: [] as ScopedTestPoint[], error: error instanceof Error ? error.message : '提取失败' });
    const emptyGap = () => ({ points: [] as ScopedTestPoint[], error: 'AI 未产出任何测试点，请重试或人工补充' });
    if (signal?.aborted) return { points: [], error: '任务已取消' };
    const outcomeOf = (outcome: { points: ScopedTestPoint[]; salvaged: number }) => ({
      points: outcome.points,
      error: outcome.salvaged ? `输出被截断，已保留 ${outcome.salvaged} 条，建议重新提取补齐` : '',
    });
    try {
      const first = outcomeOf(await withChunkRetry(() => extractOnce(chunk, SCOPED_POINT_MAX_PER_CALL), signal));
      if (first.points.length) return first;
      // 空清单不能当成功：降低条数预算再要一次（模型偶发漏产），仍为空按覆盖缺口上报，绝不静默跳过
      try {
        const retried = outcomeOf(await extractOnce(chunk, SCOPED_POINT_MAX_RETRY));
        return retried.points.length ? retried : emptyGap();
      } catch (retryError) {
        return failureOf(retryError);
      }
    } catch (initialError) {
      // 单点无法按需求点拆批：先用更低条数预算重跑一档（实测可避开同一截断）
      if (chunk.length === 1 && isSplittableFailure(initialError) && !signal?.aborted) {
        try {
          const retried = outcomeOf(await withChunkRetry(() => extractOnce(chunk, SCOPED_POINT_MAX_RETRY), signal));
          return retried.points.length ? retried : emptyGap();
        } catch (retryError) {
          return failureOf(retryError);
        }
      }
      const middle = Math.ceil(chunk.length / 2);
      const halves = depth < 2 && chunk.length > 1 && isSplittableFailure(initialError)
        ? [chunk.slice(0, middle), chunk.slice(middle)] as const
        : null;
      if (!halves) return failureOf(initialError);
      const [left, right] = await Promise.all([extractChunk(halves[0], depth + 1), extractChunk(halves[1], depth + 1)]);
      return { points: [...left.points, ...right.points], error: [left.error, right.error].filter(Boolean).join('；') };
    }
  };
  let completed = 0;
  opts?.onProgress?.(0, chunks.length);
  const outcomes = await mapWithConcurrency(chunks, aiCallConcurrency(), async (chunk) => {
    try {
      const outcome = await extractChunk(chunk);
      const scoped = outcome.points;
      const chunkLabel = chunk.map((point) => `「${point.title}」`).join('');
      const chunkError = outcome.error ? `需求点${chunkLabel}：${outcome.error}` : '';
      // 拆批后一半成功、一半失败：保留成功部分，同时把失败段上报，不能整段丢弃
      if (!scoped.length && chunkError) return { points: [], error: chunkError };
      const chunkText = chunk.map((point) => scopedPointPromptText(point, analysisById)).join('\n\n');
      // 自检补漏：按当前需求点自身体量设闸，批量提取不再因为同批点多而整体失去补漏能力
      if (chunkText.length <= REFLECT_MAX_INPUT_CHARS && !signal?.aborted) {
        // 首轮输出预算有限，长点靠多轮小批补漏续生成；一轮没有新增即停止，避免无意义的模型调用
        for (let round = 0; round < 2 && !signal?.aborted; round += 1) {
          try {
            const missingRaw = await reflectMissingPoints(chunkText, scoped, system, signal, REFLECT_MAX_OUTPUT);
            const seenPoints = new Set(scoped.map((point) => scopedPointKey(point)));
            let added = 0;
            for (const raw of missingRaw) {
              const scopedPoint = attributeScopedPoint(raw, chunk);
              if (!scopedPoint || seenPoints.has(scopedPointKey(scopedPoint))) continue;
              seenPoints.add(scopedPointKey(scopedPoint));
              scoped.push(scopedPoint);
              added += 1;
            }
            if (!added) break;
          } catch (error: any) {
            console.warn(`[ai] ${chunkLabel} 自检补漏失败（保留现有结果）：${error?.message || error}`);
            break;
          }
        }
      }
      return { points: scoped, error: chunkError };
    } finally {
      completed += 1;
      opts?.onProgress?.(completed, chunks.length);
    }
  });
  const merged: ScopedTestPoint[] = [];
  const seen = new Set<string>();
  const failures: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.error) failures.push(outcome.error);
    for (const point of outcome.points) {
      const key = scopedPointKey(point);
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(point);
      }
    }
  }
  if (!merged.length) throw new AiError(`未能提取出测试点。${failures[0] || '模型未返回有效测试点，请重试'}`);
  if (failures.length) console.warn(`[ai] 提取测试点部分需求点未完整覆盖（${failures.length} 个）：${failures.join('；')}`);
  return { points: merged, failures };
}

export interface ScenarioDraftStep {
  label: string;
  requirement_point_id: number | null;
  requirement_point_title: string | null;
}

export interface ScenarioDraft {
  name: string;
  kind: 'main' | 'alternative' | 'exception';
  description: string;
  steps: ScenarioDraftStep[];
}
