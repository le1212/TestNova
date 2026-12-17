/**
 * AI 质量评审引擎：用系统统一配置的对话模型（jsonCompletion）完成结构化判定，
 * 替代原先独立的 Jev 决策模型服务。
 *
 * 输入是「待评审内容 + 类型化问题集」，输出与旧协议同构的 answers（noul/choice/score + confidence），
 * 因此下游解释规则、低置信度降级与人工确认口径完全不变。
 */
import { getAiConfig, jsonCompletion } from './client.js';
import { getSetting } from '../db.js';

export interface DecisionConfig {
  enabled: boolean;
  model: string;
  /** 判定把握低于该值时一律降级为「需人工判断」（0~1） */
  min_confidence: number;
  /** 批量分流时的并发上限 */
  max_concurrency: number;
}

export const DECISION_MIN_CONFIDENCE_DEFAULT = 0.6;
export const DECISION_MAX_CONCURRENCY_DEFAULT = 3;

function boundedNumber(raw: string | null | undefined, min: number, max: number, fallback: number): number {
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function getDecisionConfig(): DecisionConfig {
  const ai = getAiConfig();
  return {
    enabled: Boolean(ai.api_key),
    model: ai.model,
    min_confidence: boundedNumber(getSetting('decision.min_confidence'), 0, 1, DECISION_MIN_CONFIDENCE_DEFAULT),
    max_concurrency: Math.round(boundedNumber(getSetting('decision.max_concurrency'), 1, 6, DECISION_MAX_CONCURRENCY_DEFAULT)),
  };
}

export type DecisionErrorCode = 'not_configured' | 'validation';

export class DecisionError extends Error {
  code: DecisionErrorCode;

  constructor(message: string, opts?: { code?: DecisionErrorCode }) {
    super(message);
    this.code = opts?.code || 'validation';
  }
}

/** 业务调用前的就绪检查：统一 AI 配置未填密钥时给出可操作的中文指引。 */
export function assertDecisionReady(cfg: DecisionConfig): void {
  if (!cfg.enabled) {
    throw new DecisionError('AI 评审未配置：请管理员在「系统设置 → AI 配置」中填写对话模型的服务地址与访问密钥', { code: 'not_configured' });
  }
}

export type DecisionQuestion =
  | { type: 'noul'; instructions: string; criteria?: { true: string; false: string } }
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'score'; instructions: string; criteria: string[] };

export type DecisionQuestions = Record<string, DecisionQuestion>;

export interface DecisionAnswer {
  type: 'noul' | 'choice' | 'score';
  noul?: number;
  choice?: string;
  score?: number;
  confidence?: number;
}

export interface DecisionResult {
  answers: Record<string, DecisionAnswer>;
  model: string;
  usage: { input_tokens: number; output_tokens: number };
  latency_ms: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isProbability(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** 逐题校验答案形状：核心字段缺失/越界即视为模型输出异常，不带病消费。 */
export function validateDecisionAnswers(raw: unknown, questions: DecisionQuestions): Record<string, DecisionAnswer> {
  if (!isRecord(raw)) throw new DecisionError('AI 评审返回内容缺少 answers 结构', { code: 'validation' });
  const answers: Record<string, DecisionAnswer> = {};
  for (const [key, question] of Object.entries(questions)) {
    const answer = raw[key];
    if (!isRecord(answer) || answer.type !== question.type) {
      throw new DecisionError(`AI 评审未返回问题「${key}」的有效答案`, { code: 'validation' });
    }
    if (question.type === 'noul' && !isProbability(answer.noul)) {
      throw new DecisionError(`AI 评审返回的问题「${key}」缺少有效的 noul 概率`, { code: 'validation' });
    }
    if (question.type === 'choice' && (typeof answer.choice !== 'string' || !question.criteria[answer.choice])) {
      throw new DecisionError(`AI 评审返回的问题「${key}」选项不在定义范围内`, { code: 'validation' });
    }
    if (question.type === 'score' && !Number.isFinite(Number(answer.score))) {
      throw new DecisionError(`AI 评审返回的问题「${key}」缺少有效分数`, { code: 'validation' });
    }
    if (answer.confidence !== undefined && answer.confidence !== null && !isProbability(answer.confidence)) {
      throw new DecisionError(`AI 评审返回的问题「${key}」置信度越界`, { code: 'validation' });
    }
    answers[key] = answer as unknown as DecisionAnswer;
  }
  return answers;
}

/** 问题集 → 模型可执行的评分说明：选项/分档原文全部带进提示词，避免模型自由发挥。 */
function describeQuestions(questions: DecisionQuestions): string {
  return Object.entries(questions).map(([key, question]) => {
    if (question.type === 'noul') {
      const trueText = question.criteria?.true || '是';
      const falseText = question.criteria?.false || '否';
      return `- ${key}（noul）：${question.instructions}\n  成立=${trueText}；不成立=${falseText}`;
    }
    if (question.type === 'choice') {
      return `- ${key}（choice）：${question.instructions}\n  可选值：${Object.entries(question.criteria).map(([value, text]) => `${value}=${text}`).join('；')}`;
    }
    return `- ${key}（score）：${question.instructions}\n  评分档位：${question.criteria.map((text, index) => `${index}分=${text}`).join('；')}`;
  }).join('\n');
}

export function buildDecisionPrompt(state: string, questions: DecisionQuestions): string {
  return `你是资深测试质量评审助手。请根据下方待评审内容，逐题给出带置信度的结构化判定。

【待评审内容】
${state}

【判定问题】
${describeQuestions(questions)}

只输出 JSON，结构如下：
{"answers":{"<问题key>":{"type":"noul","noul":0到1的概率,"confidence":0到1},"<问题key>":{"type":"choice","choice":"可选值之一","confidence":0到1},"<问题key>":{"type":"score","score":0到3的小数,"confidence":0到1}}}

要求：
- noul 表示「成立」侧的概率；choice 必须严格取自可选值；score 为 0~3 的连续小数；
- confidence 是你对本题判定的把握（0~1）；把握不足就如实给低分，不要拔高；
- 每个问题都必须作答，不要遗漏；不要输出任何解释或 JSON 以外的文字。`;
}

type CompletionFn = typeof jsonCompletion;

/**
 * 执行一次结构化评审。completion 可注入，测试无需真实模型；
 * 真实调用失败时抛 AiError，由路由层统一转 502。
 */
export async function decide(
  state: string,
  questions: DecisionQuestions,
  options: { config?: DecisionConfig; completion?: CompletionFn } = {}
): Promise<DecisionResult> {
  const config = options.config || getDecisionConfig();
  assertDecisionReady(config);
  const completion = options.completion || jsonCompletion;
  const startedAt = Date.now();
  const raw = await completion(buildDecisionPrompt(state, questions), {
    system: '你是严格的质量评审助手，只输出合法 JSON。',
    max_tokens: 6000,
    timeoutMs: 120_000,
    temperature: 0.2,
  });
  return {
    answers: validateDecisionAnswers(raw.answers, questions),
    model: config.model,
    // jsonCompletion 不回传 usage；留痕字段保持 0，不编造数字
    usage: { input_tokens: 0, output_tokens: 0 },
    latency_ms: Date.now() - startedAt,
  };
}
