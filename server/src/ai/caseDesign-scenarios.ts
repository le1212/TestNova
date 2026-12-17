/** 需求测试点/用例生成：scenarios。 */
/** Requirement test-point extraction, case generation and failure analysis. */
import { type ScenarioDraft, type ScenarioDraftStep } from './caseDesign-pointsB.js';
import { type ScopedRequirementPoint, matchRequirementPoint, splitRequirementForExtraction, EXTRACTION_JSON_OPTS, withChunkRetry, isSplittableFailure, splitTextAtParagraph, aiCallConcurrency, normalizeForMatch } from './caseDesign-pointsA.js';
import { AiError, jsonCompletion, salvageJsonArrayByKeys } from './client.js';
import { mapWithConcurrency } from './concurrency.js';
import { skillContext } from './skills.js';

/** 长文档分块后逐块调用模型（单次十秒级），以小并发池执行；并发再高容易触发服务限流（client 已带 429 退避）。 */
export const SCENARIO_KINDS = ['main', 'alternative', 'exception'];
export const SCENARIO_ARRAY_KEYS = ['scenarios', 'scenes'] as const;

/** 模型输出 → 场景草案：point_id 受控匹配，无有效步骤/名称的条目丢弃；首轮与截断抢救共用。 */
export function toScenarioDrafts(rawScenarios: unknown, points: ScopedRequirementPoint[]): ScenarioDraft[] {
  if (!Array.isArray(rawScenarios)) return [];
  const drafts: ScenarioDraft[] = [];
  for (const raw of rawScenarios) {
    const name = String(raw?.name || '').trim();
    if (!name) continue;
    const steps: ScenarioDraftStep[] = [];
    for (const rawStep of Array.isArray(raw?.steps) ? raw.steps : []) {
      const label = String(rawStep?.label || rawStep?.step || '').trim();
      const citedId = Number(rawStep?.point_id);
      let pointId = points.some((p) => p.id === citedId) ? citedId : null;
      if (pointId === null) pointId = matchRequirementPoint({ point: label }, points);
      const matched = pointId === null ? null : points.find((p) => p.id === pointId) || null;
      const text = matched?.title || label;
      if (!text) continue;
      steps.push({ label: text, requirement_point_id: matched?.id ?? null, requirement_point_title: matched?.title ?? null });
    }
    if (!steps.length) continue;
    drafts.push({
      name,
      kind: SCENARIO_KINDS.includes(String(raw?.kind)) ? (String(raw.kind) as ScenarioDraft['kind']) : 'main',
      description: String(raw?.description || '').trim(),
      steps,
    });
  }
  return drafts;
}

export interface ScenarioExtractionProgress {
  /** 已完成的顶层分块数 */
  done: number;
  total: number;
  /** 已产出的场景草案数（合并去重前，仅用于进度展示） */
  scenarios: number;
  /** 已失败的分块数 */
  failed: number;
}

export interface ScenarioExtractionOptions {
  /** 后台任务取消用：中止在途请求并跳过剩余分块 */
  signal?: AbortSignal;
  /** 每完成一个分块回调一次，供任务层落进度 */
  onProgress?: (_progress: ScenarioExtractionProgress) => void;
}

export interface ScenarioExtractionOutcome {
  scenarios: ScenarioDraft[];
  /** 失败分块的可读原因；部分失败时已产出的场景仍然可用 */
  failures: string[];
}

/**
 * 从需求文档提取业务场景链：模型只负责提名步骤与需求点编号，
 * 服务端做受控匹配（编号校验 → 标题匹配兜底），结果交人工采纳后才落库。
 */
export async function extractScenarios(
  projectId: number,
  requirement: { name: string; version?: string; description?: string; raw_content?: string },
  points: ScopedRequirementPoint[],
  opts: ScenarioExtractionOptions = {}
): Promise<ScenarioExtractionOutcome> {
  const signal = opts.signal;
  const catalog = points.map((p) => `需求点#${p.id}${p.priority ? `[${p.priority}]` : ''} ${p.title}`).join('\n');
  const docText = [
    requirement.name ? `文档：${requirement.name}` : '',
    requirement.version ? `版本：${requirement.version}` : '',
    requirement.raw_content || requirement.description || '',
  ].filter(Boolean).join('\n');
  const system =
    (await skillContext(projectId, `提取业务场景 ${requirement.name}`)) +
    `\n你是资深业务分析师与测试架构师。请阅读需求文档，梳理端到端的业务场景链（用户旅程 / 业务流程），而不是零散功能点。
每个场景是一串按业务发生顺序排列的步骤；步骤尽量挂到需求点清单中的编号（point_id），确实没有对应需求点的步骤才留空 point_id 并把 label 写清楚。
主流程（main）、备选流（alternative）、异常流（exception）分开输出；异常流只保留需求中有依据的异常分支，不要臆造。
输出 JSON：{"scenarios":[{"name":"场景名称","kind":"main|alternative|exception","description":"触发条件与业务价值","steps":[{"label":"步骤描述","point_id":12}]}]}。
需求点清单（point_id 只能取以下编号）：
${catalog || '（本文档暂无需求点，所有步骤 point_id 一律留空）'}`;
  const chunks = splitRequirementForExtraction(docText || '（无正文）');
  let done = 0;
  let emitted = 0;
  let failedChunks = 0;
  const reportProgress = () => {
    opts.onProgress?.({ done, total: chunks.length, scenarios: emitted, failed: failedChunks });
  };
  reportProgress();

  /** 单块提取：模型输出归一化 + 需求点受控匹配 */
  const extractOnce = async (text: string, index: number): Promise<ScenarioDraft[]> => {
    const result = await jsonCompletion(`【需求文档片段 ${index + 1}/${chunks.length}】\n${text}`, {
      system,
      ...EXTRACTION_JSON_OPTS,
      expectedKeys: [...SCENARIO_ARRAY_KEYS],
      signal,
    });
    const rawScenarios = result?.scenarios ?? result?.scenes;
    if (!Array.isArray(rawScenarios)) throw new AiError('AI 返回内容中没有场景数组（输出可能被截断）');
    return toScenarioDrafts(rawScenarios, points);
  };

  /** 截断/JSON 形状异常时对半拆开重跑：比整段丢弃更能保住详细度，避免一段失败拖垮整篇提取 */
  const extractChunk = async (text: string, index: number, depth = 0): Promise<{ scenarios: ScenarioDraft[]; error: string }> => {
    try {
      return { scenarios: await withChunkRetry(() => extractOnce(text, index), signal), error: '' };
    } catch (error) {
      if (signal?.aborted) return { scenarios: [], error: '任务已取消' };
      const halves = depth < 2 && isSplittableFailure(error) ? splitTextAtParagraph(text) : null;
      if (!halves) {
        // 已拆到最短仍失败：从截断文本抢救已闭合的场景，避免整段作废
        const raw = error instanceof AiError ? error.raw : undefined;
        const rescued = raw ? toScenarioDrafts(salvageJsonArrayByKeys(raw, SCENARIO_ARRAY_KEYS), points) : [];
        if (rescued.length) return { scenarios: rescued, error: `输出被截断，已保留 ${rescued.length} 个场景，建议重新提取补齐` };
        return { scenarios: [], error: error instanceof Error ? error.message : '提取失败' };
      }
      const [left, right] = await Promise.all([
        extractChunk(halves[0], index, depth + 1),
        extractChunk(halves[1], index, depth + 1),
      ]);
      return { scenarios: [...left.scenarios, ...right.scenarios], error: [left.error, right.error].filter(Boolean).join('；') };
    }
  };

  const outcomes = await mapWithConcurrency(chunks, aiCallConcurrency(), async (chunk, index) => {
    if (signal?.aborted) return { scenarios: [], error: '任务已取消' };
    const outcome = await extractChunk(chunk, index);
    done += 1;
    emitted += outcome.scenarios.length;
    if (outcome.error) failedChunks += 1;
    reportProgress();
    return {
      scenarios: signal?.aborted ? [] : outcome.scenarios,
      error: outcome.error ? `第 ${index + 1}/${chunks.length} 段：${outcome.error}` : '',
    };
  });
  if (signal?.aborted) return { scenarios: [], failures: ['任务已取消'] };
  const merged: ScenarioDraft[] = [];
  const seen = new Set<string>();
  const failures: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.error) failures.push(outcome.error);
    for (const scenario of outcome.scenarios) {
      const key = normalizeForMatch(scenario.name);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(scenario);
    }
  }
  if (!merged.length) throw new AiError(`未能提取出业务场景。${failures[0] || '模型未返回有效场景，请重试'}`);
  if (failures.length) console.warn(`[ai] 提取业务场景部分分块失败（已跳过 ${failures.length} 段）：${failures.join('；')}`);
  return { scenarios: merged, failures };
}

export interface GeneratedCase {
  title: string;
  precondition: string;
  steps: string[];
  expected: string;
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  type: string;
  tags: string[];
  /** 由 source_point 序号映射出的需求点归属，导入用例库时落链 */
  requirement_point_id?: number | null;
  /** 来源测试点在本次提交列表中的下标：测试点级覆盖统计的事实来源 */
  test_point_index?: number | null;
  /** 来源测试点已落库 id：导入时写入 case_test_points，null = 测试点尚未落库 */
  test_point_id?: number | null;
  /** 生成结果的详细度问题（不阻塞导入，作为补生成与人工复核信号） */
  quality_issues?: string[];
  /** 事实性问题（数值截断/断言冲突/归属存疑/判定不唯一）：复核界面默认不勾选，须人工确认后才能导入 */
  blocking_issues?: string[];
  /** AI 受控提名的模块：只能来自项目模块清单，导入时服务端二次校验归属 */
  module_id?: number | null;
  module_name?: string | null;
  /** AI 受控提名的涉及端：只能来自项目启用端清单，导入时服务端二次校验；空数组 = 未提名 */
  endpoint_ids?: number[];
  endpoint_names?: string[];
  /** 业务场景 E2E 关联：非空表示该用例串起场景全链路，导入时写入 cases.scenario_id */
  scenario_id?: number | null;
  scenario_name?: string | null;
  /** E2E 用例覆盖的场景步骤点数与关联需求点总数（仅供复核展示，不落库） */
  scenario_point_count?: number;
  scenario_covered_point_count?: number;
  /** 生成类型：e2e=整链场景用例；point=点级用例 */
  case_kind?: 'e2e' | 'point';
}

export interface CaseGenerationProgress {
  done: number;
  total: number;
  cases: number;
}

/** 模块清单注入预算（字符）：超预算截断并显式告知模型只能选已展示的编号，防清单外编造。
 *  预算按「中等规模项目 300+ 模块的路径式全量目录」留量，实测 202 模块约 3.2K 字符。 */
