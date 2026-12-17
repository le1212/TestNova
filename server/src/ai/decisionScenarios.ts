/**
 * AI 评审场景注册表：每个场景 = 状态构造 + 类型化问题集 + 答案解释规则，带版本号。
 * 解释规则只产出 findings（pass/suggestion/needs-review 三级 + 概率/置信度）；
 * 把握（结论侧概率与模型置信度中较低者）低于 min_confidence 的判定统一由
 * applyConfidenceDowngrade 降级为「需人工判断」——决策结果永远是建议，不直接改业务数据。
 */
import { createHash } from 'node:crypto';
import type { DecisionAnswer, DecisionQuestion } from './decisionEngine.js';

export type FindingLevel = 'pass' | 'suggestion' | 'needs-review';

export interface DecisionFinding {
  code: string;
  level: FindingLevel;
  message: string;
  /**
   * 该 finding 所断言结论的成立概率，方向必须与 message 一致：
   * noul 类问题返回的是 true 侧（如「前置条件充分」）的概率，否定侧结论（如「前置条件不足」）取 1 - noul，
   * 否则界面会把「支持结论的反面」当成结论的把握（历史缺陷：noul=0.66 的「不足」被展示成判定概率 66%）。
   */
  probability?: number | null;
  /** 模型自报置信度：choice / score 类问题的主要把握来源；noul 类问题以方向概率为主，二者取较低者 */
  confidence?: number | null;
  /** 仅严重度比对场景使用：模型建议的等级（仅在置信度足够时给出） */
  suggested?: string | null;
  /** 因把握不足被降级为「需人工判断」时为 true */
  downgraded?: boolean;
  /** 降级原因：模型未给出把握 / 把握低于阈值（两者界面提示不同，不能混为一谈） */
  downgrade_reason?: 'missing' | 'below';
  /** 降级前的判定等级，供界面说明「原本判定为什么」 */
  original_level?: FindingLevel;
  /** 触发降级的阈值，供界面给出可核对的依据（存触发时的值，避免事后调阈值改写历史解释） */
  min_confidence?: number;
}

export const SEVERITY_LABEL: Record<string, string> = { critical: '致命', high: '严重', medium: '一般', low: '轻微' };

function clip(value: unknown, max: number): string {
  const text = String(Array.isArray(value) ? value.join('\n') : value ?? '').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function confidenceOf(answer: { confidence?: number } | undefined): number | null {
  return typeof answer?.confidence === 'number' ? answer.confidence : null;
}

/** noul 类问题的结论侧概率：断言 true 侧直接取 noul，断言否定侧取 1 - noul。
 *  按 4 位小数收口，避免 1 - 0.66 = 0.33999999999999997 这类浮点噪声进入存储与接口。 */
function conclusionProbability(noul: number | null, assertsTrueSide: boolean): number | null {
  if (noul == null) return null;
  return Number((assertsTrueSide ? noul : 1 - noul).toFixed(4));
}

/** 把握是否不足：缺失（模型未返回）一律视为不足，不允许拿不确定的判定冒充结论。 */
export function isLowConfidence(value: number | null, minConfidence: number): boolean {
  return value == null || value < minConfidence;
}

/** 判定把握：结论侧概率与模型置信度中较低者，两者皆缺失视为不足。 */
function decisionConfidence(finding: DecisionFinding): number | null {
  const values = [finding.probability, finding.confidence].filter((value): value is number => typeof value === 'number');
  return values.length ? Math.min(...values) : null;
}

/**
 * 低置信度统一收口：把握低于阈值的判定一律降级为「需人工判断」，四个场景共用同一条规则，
 * 与设置项承诺的「一律」保持一致（历史实现只在严重度比对/歧义归类/失败分流三处生效）。
 * 已判定为 needs-review 的不重复改写；降级时保留原等级与阈值，供界面说明依据。
 */
export function applyConfidenceDowngrade(findings: DecisionFinding[], minConfidence: number): DecisionFinding[] {
  return findings.map((finding) => {
    if (finding.level === 'needs-review') return finding;
    const confidence = decisionConfidence(finding);
    if (!isLowConfidence(confidence, minConfidence)) return finding;
    return {
      ...finding,
      level: 'needs-review',
      original_level: finding.level,
      downgraded: true,
      downgrade_reason: confidence == null ? 'missing' : 'below',
      min_confidence: minConfidence,
    };
  });
}

/** 结论是否指向可改进的问题：低置信度只影响「能否当结论」，不改变结论取向，原本判定通过的结论不该拿去起草改进稿。 */
export function isImprovableFinding(finding: { level: string; original_level?: string | null }): boolean {
  return finding.level !== 'pass' && finding.original_level !== 'pass';
}

/** 结论计数：供审计与提示使用，避免各处按 level !== 'pass' 把「需人工判断」笼统算成「建议」。 */
export function countFindings(findings: DecisionFinding[]): { pass: number; suggestion: number; review: number } {
  return {
    pass: findings.filter((finding) => finding.level === 'pass').length,
    suggestion: findings.filter((finding) => finding.level === 'suggestion').length,
    review: findings.filter((finding) => finding.level === 'needs-review').length,
  };
}

/* ---------------- 场景一：缺陷质量检查 ---------------- */

/** 版本 v2：判定概率改为结论侧方向、低置信度降级统一收口（旧结论经 stale 提示重新检查） */
export const DEFECT_QUALITY_SCENARIO = { id: 'defect-quality', version: 'v3' } as const;

export interface DefectQualityInput {
  defect_no: string;
  title: string;
  severity: string;
  priority: string;
  description: unknown;
  snapshot: { steps?: unknown; expected?: unknown; actual?: unknown; precondition?: unknown };
}

/** state 只包含判定所需字段并逐项限长，控制每次调用发送的内容面 */
export function buildDefectQualityState(input: DefectQualityInput): string {
  const sections = [
    `【编号】${input.defect_no}`,
    `【标题】${clip(input.title, 200)}`,
    `【声明的严重程度】${SEVERITY_LABEL[input.severity] || input.severity || '未填写'}`,
    `【优先级】${input.priority || '未填写'}`,
    `【问题描述】${clip(input.description, 1200) || '（未填写）'}`,
    `【复现步骤】${clip(input.snapshot.steps, 800) || '（未填写）'}`,
    `【预期结果】${clip(input.snapshot.expected, 400) || '（未填写）'}`,
    `【实际结果】${clip(input.snapshot.actual, 400) || '（未填写）'}`,
    `【前置条件】${clip(input.snapshot.precondition, 200) || '（未填写）'}`,
  ];
  return sections.join('\n');
}

/** 参与判定的字段哈希：缺陷任一字段变更即判过期（派生式，无需编辑埋点） */
export function defectQualitySourceHash(input: DefectQualityInput): string {
  const normalized = {
    title: clip(input.title, 200),
    severity: input.severity || '',
    priority: input.priority || '',
    description: clip(input.description, 1200),
    steps: clip(input.snapshot.steps, 800),
    expected: clip(input.snapshot.expected, 400),
    actual: clip(input.snapshot.actual, 400),
    precondition: clip(input.snapshot.precondition, 200),
  };
  return createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex');
}

export function defectQualityQuestions(): Record<string, DecisionQuestion> {
  return {
    repro_completeness: {
      type: 'score',
      instructions: '按该缺陷复现信息的完整可复现程度打分',
      criteria: [
        '没有复现步骤',
        '有步骤但模糊或不完整，照做难以复现',
        '步骤完整但缺少前置条件、测试数据或环境说明',
        '步骤完整且含前置/数据/环境，可直接照做复现',
      ],
    },
    expected_actual_clear: {
      type: 'noul',
      instructions: '该缺陷的预期结果与实际结果是否都写得明确、且能直接对比出问题？',
      criteria: { true: '两者均明确具体、可直接对比', false: '缺失、含糊或无法对比' },
    },
    severity_match: {
      type: 'choice',
      instructions: '仅依据问题描述、复现步骤与实际结果所体现的影响范围，严重程度应评为哪一级？',
      criteria: {
        critical: '致命：资金/数据错误或核心主流程完全不可用',
        high: '严重：主流程受损或有数据风险，存在绕过方式',
        medium: '一般：次要功能异常，有明显替代路径',
        low: '轻微：体验、提示文案类问题',
      },
    },
    locator_specific: {
      type: 'noul',
      instructions: '该缺陷是否写明了可定位问题的信息（具体接口编号/路径、页面或模块位置）？',
      criteria: { true: '有明确接口、页面或模块定位', false: '缺少定位信息，只能靠猜' },
    },
  };
}

export function interpretDefectQuality(
  answers: Record<string, DecisionAnswer>,
  input: { declaredSeverity: string; minConfidence: number }
): DecisionFinding[] {
  const findings: DecisionFinding[] = [];
  const completeness = answers.repro_completeness;
  const score = typeof completeness?.score === 'number' ? completeness.score : null;
  if (score != null) {
    if (score >= 2.5) {
      findings.push({ code: 'repro_completeness', level: 'pass', message: '复现信息完整，可直接照做复现', probability: null, confidence: confidenceOf(completeness) });
    } else if (score >= 1) {
      findings.push({ code: 'repro_completeness', level: 'suggestion', message: `复现信息欠完整（评分 ${score.toFixed(1)}/3）：建议补全前置条件、测试数据或环境说明`, probability: null, confidence: confidenceOf(completeness) });
    } else {
      findings.push({ code: 'repro_completeness', level: 'suggestion', message: '缺少可执行的复现步骤，处理人难以还原问题', probability: null, confidence: confidenceOf(completeness) });
    }
  }

  const clarity = answers.expected_actual_clear;
  const clarityP = typeof clarity?.noul === 'number' ? clarity.noul : null;
  if (clarityP != null) {
    findings.push(
      clarityP >= 0.7
        ? { code: 'expected_actual_clear', level: 'pass', message: '预期与实际结果明确，可直接对比', probability: conclusionProbability(clarityP, true), confidence: confidenceOf(clarity) }
        : { code: 'expected_actual_clear', level: 'suggestion', message: '预期/实际结果不够清晰，难以界定验收口径，建议改写为可观察的具体表现', probability: conclusionProbability(clarityP, false), confidence: confidenceOf(clarity) }
    );
  }

  const severity = answers.severity_match;
  const suggested = typeof severity?.choice === 'string' ? severity.choice : null;
  const severityConfidence = confidenceOf(severity);
  if (suggested) {
    if (suggested === input.declaredSeverity) {
      findings.push({ code: 'severity_match', level: 'pass', message: `严重程度「${SEVERITY_LABEL[suggested] || suggested}」与描述的影响相符`, probability: null, confidence: severityConfidence });
    } else if (!isLowConfidence(severityConfidence, input.minConfidence)) {
      findings.push({
        code: 'severity_match',
        level: 'suggestion',
        message: `声明的严重程度为「${SEVERITY_LABEL[input.declaredSeverity] || input.declaredSeverity}」，按描述的影响建议评估为「${SEVERITY_LABEL[suggested] || suggested}」`,
        probability: null,
        confidence: severityConfidence,
        suggested,
      });
    } else {
      findings.push({ code: 'severity_match', level: 'needs-review', message: '严重程度评估把握不足，建议人工确认级别是否恰当', probability: null, confidence: severityConfidence });
    }
  }

  const locator = answers.locator_specific;
  const locatorP = typeof locator?.noul === 'number' ? locator.noul : null;
  if (locatorP != null) {
    findings.push(
      locatorP >= 0.7
        ? { code: 'locator_specific', level: 'pass', message: '已包含可定位问题的信息', probability: conclusionProbability(locatorP, true), confidence: confidenceOf(locator) }
        : { code: 'locator_specific', level: 'suggestion', message: '缺少接口编号/页面路径等定位信息，建议补充以便开发快速定位', probability: conclusionProbability(locatorP, false), confidence: confidenceOf(locator) }
    );
  }
  return applyConfidenceDowngrade(findings, input.minConfidence);
}

/* ---------------- 场景二：执行失败分流 ---------------- */

export const FAILURE_TRIAGE_SCENARIO = { id: 'failure-triage', version: 'v2' } as const;

export const TRIAGE_LABEL: Record<string, string> = {
  product_defect: '产品缺陷',
  environment: '环境问题',
  test_data: '测试数据问题',
  automation_script: '自动化脚本问题',
  insufficient_info: '信息不足',
};

export function failureTriageQuestions(): Record<string, DecisionQuestion> {
  return {
    triage: {
      type: 'choice',
      instructions: '综合该失败用例的步骤、预期、实际结果与执行备注，失败原因最可能是哪一类？',
      criteria: {
        product_defect: '产品功能缺陷：代码行为与需求预期不符',
        environment: '环境问题：服务、网络、部署或配置异常导致',
        test_data: '测试数据问题：账号、前置数据或数据构造导致',
        automation_script: '自动化脚本问题：脚本或用例自身错误、元素失效或不稳定',
        insufficient_info: '信息不足：现有信息无法判断，需要补充证据',
      },
    },
    needs_evidence: {
      type: 'noul',
      instructions: '当前信息是否不足以定位，需要补充证据（日志/截图/录屏/接口抓包）？',
      criteria: { true: '需要补充证据', false: '现有信息足以判断' },
    },
  };
}

export interface FailureTriageResult {
  category: string;
  label: string;
  confidence: number | null;
  /** 置信度不足时为 true，UI 必须显式呈现「需人工判断」而非分类结论 */
  needs_human: boolean;
  needs_evidence: boolean;
}

export function buildFailureTriageState(input: { case_title: string; priority?: string; steps?: unknown; expected?: unknown; actual_result?: unknown; note?: unknown }): string {
  return [
    `【用例】${clip(input.case_title, 200)}`,
    `【优先级】${input.priority || '未填写'}`,
    `【执行步骤】${clip(input.steps, 600) || '（未填写）'}`,
    `【预期结果】${clip(input.expected, 300) || '（未填写）'}`,
    `【实际结果】${clip(input.actual_result, 400) || '（未填写）'}`,
    `【执行备注】${clip(input.note, 300) || '（无）'}`,
  ].join('\n');
}

export function interpretFailureTriage(answers: Record<string, DecisionAnswer>, minConfidence: number): FailureTriageResult {
  const triage = answers.triage;
  const category = typeof triage?.choice === 'string' && TRIAGE_LABEL[triage.choice] ? triage.choice : 'insufficient_info';
  const confidence = confidenceOf(triage);
  const needsEvidence = typeof answers.needs_evidence?.noul === 'number' ? answers.needs_evidence.noul >= 0.5 : false;
  return {
    category,
    label: TRIAGE_LABEL[category],
    confidence,
    needs_human: isLowConfidence(confidence, minConfidence),
    needs_evidence: needsEvidence,
  };
}

/* ---------------- 场景三：需求点可测性检查 ---------------- */

/** 版本 v2：判定概率改为结论侧方向、低置信度降级统一收口（旧结论经 stale 提示重新检查） */
export const REQUIREMENT_POINT_QUALITY_SCENARIO = { id: 'requirement-point-quality', version: 'v3' } as const;

export interface RequirementPointQualityInput {
  point_title: string;
  description: unknown;
  priority: string;
  category?: string | null;
}

export function buildRequirementPointQualityState(input: RequirementPointQualityInput): string {
  return [
    `【需求点】${clip(input.point_title, 200)}`,
    `【优先级】${input.priority || '未填写'}`,
    `【分类】${input.category || '未分类'}`,
    `【需求描述】${clip(input.description, 1500) || '（未填写）'}`,
  ].join('\n');
}

export function requirementPointQualitySourceHash(input: RequirementPointQualityInput): string {
  const normalized = {
    title: clip(input.point_title, 200),
    priority: input.priority || '',
    category: input.category || '',
    description: clip(input.description, 1500),
  };
  return createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex');
}

export function requirementPointQualityQuestions(): Record<string, DecisionQuestion> {
  return {
    testability: {
      type: 'score',
      instructions: '按该需求描述的可测试程度打分（能否直接推导出可执行的测试用例）',
      criteria: [
        '描述缺失或只有目标式口号，无法设计任何测试',
        '能设计少量测试，但主要规则需要靠猜',
        '规则明确，但缺少边界、异常分支或量化口径',
        '规则、边界、异常与量化口径齐全，可直接推导测试用例',
      ],
    },
    acceptance_clear: {
      type: 'noul',
      instructions: '仅凭该描述，不同的人是否能得出一致、可观察的验收结论（无歧义）？',
      criteria: { true: '描述无歧义，验收结论一致', false: '存在歧义，不同人理解会不一致' },
    },
    ambiguity_kind: {
      type: 'choice',
      instructions: '该描述最主要的问题是哪一类？（若已足够明确选 none）',
      criteria: {
        none: '没有明显问题：规则与边界清楚',
        vague_terms: '含模糊词：如「快速」「大致」「友好」等无法客观判定的表述',
        missing_boundary: '缺少边界与异常说明：未写数量上限、空值、并发或失败时的行为',
        conflict: '前后矛盾或依赖不明：与其他规则冲突，或指代对象不明确',
      },
    },
  };
}

const AMBIGUITY_MESSAGES: Record<string, string> = {
  vague_terms: '描述含「快速/大致」等模糊词，建议替换为可测量的量化口径',
  missing_boundary: '缺少边界与异常说明，建议补充数量上限、空值、并发或失败时的行为',
  conflict: '描述疑似前后矛盾或指代不明，建议与产品确认后再进入测试设计',
};

export function interpretRequirementPointQuality(
  answers: Record<string, DecisionAnswer>,
  options: { minConfidence: number }
): DecisionFinding[] {
  const findings: DecisionFinding[] = [];

  const testability = answers.testability;
  const score = typeof testability?.score === 'number' ? testability.score : null;
  if (score != null) {
    if (score >= 2.5) {
      findings.push({ code: 'testability', level: 'pass', message: `可测试性良好（评分 ${score.toFixed(1)}/3），可直接推导测试用例`, probability: null, confidence: confidenceOf(testability) });
    } else if (score >= 1) {
      findings.push({ code: 'testability', level: 'suggestion', message: `可测试性中等（评分 ${score.toFixed(1)}/3）：建议补充边界、异常分支或量化口径`, probability: null, confidence: confidenceOf(testability) });
    } else {
      findings.push({ code: 'testability', level: 'suggestion', message: '描述偏目标式口号，测试设计缺乏依据，建议改写为可观察的行为规则', probability: null, confidence: confidenceOf(testability) });
    }
  }

  const clarity = answers.acceptance_clear;
  const clarityP = typeof clarity?.noul === 'number' ? clarity.noul : null;
  if (clarityP != null) {
    findings.push(
      clarityP >= 0.7
        ? { code: 'acceptance_clear', level: 'pass', message: '描述无歧义，不同角色可得出一致的验收结论', probability: conclusionProbability(clarityP, true), confidence: confidenceOf(clarity) }
        : { code: 'acceptance_clear', level: 'suggestion', message: '描述存在歧义，不同人可能理解不一致，建议明确可观察的验收口径', probability: conclusionProbability(clarityP, false), confidence: confidenceOf(clarity) }
    );
  }

  const ambiguity = answers.ambiguity_kind;
  const kind = typeof ambiguity?.choice === 'string' ? ambiguity.choice : null;
  const ambiguityConfidence = confidenceOf(ambiguity);
  if (kind) {
    if (kind === 'none') {
      findings.push({ code: 'ambiguity_kind', level: 'pass', message: '未发现明显歧义，规则与边界清楚', probability: null, confidence: ambiguityConfidence });
    } else if (!isLowConfidence(ambiguityConfidence, options.minConfidence)) {
      // 矛盾类结论无论置信度都要求人工确认，其余类别给出定向修改建议
      findings.push({
        code: 'ambiguity_kind',
        level: kind === 'conflict' ? 'needs-review' : 'suggestion',
        message: AMBIGUITY_MESSAGES[kind] || '描述存在待澄清的问题',
        probability: null,
        confidence: ambiguityConfidence,
      });
    } else {
      findings.push({ code: 'ambiguity_kind', level: 'needs-review', message: '歧义归类把握不足，建议人工确认描述是否明确', probability: null, confidence: ambiguityConfidence });
    }
  }
  return applyConfidenceDowngrade(findings, options.minConfidence);
}

/* ---------------- 场景四：用例可执行性检查 ---------------- */

/** 版本 v2：判定概率改为结论侧方向、低置信度降级统一收口（旧结论经 stale 提示重新检查） */
export const CASE_EXECUTABILITY_SCENARIO = { id: 'case-executability', version: 'v3' } as const;

export interface CaseExecutabilityInput {
  case_title: string;
  priority?: string;
  case_type?: string | null;
  precondition?: unknown;
  /** cases.steps 存储为 JSON 数组文本，也兼容纯文本 */
  steps?: unknown;
  expected?: unknown;
}

/** 用例步骤统一转成逐行文本：state 与 source hash 共用同一口径 */
export function caseStepsText(steps: unknown, max = 800): string {
  let items: unknown[];
  if (Array.isArray(steps)) {
    items = steps;
  } else if (typeof steps === 'string' && steps.trim()) {
    try {
      const parsed: unknown = JSON.parse(steps);
      items = Array.isArray(parsed) ? parsed : [steps];
    } catch {
      return clip(steps, max);
    }
  } else {
    items = [];
  }
  return clip(items.map((item) => String(item)).filter((line) => line.trim()), max);
}

export function buildCaseExecutabilityState(input: CaseExecutabilityInput): string {
  return [
    `【用例】${clip(input.case_title, 200)}`,
    `【优先级】${input.priority || '未填写'}`,
    `【类型】${input.case_type || '未填写'}`,
    `【前置条件】${clip(input.precondition, 400) || '（未填写）'}`,
    `【测试步骤】${caseStepsText(input.steps) || '（未填写）'}`,
    `【预期结果】${clip(input.expected, 400) || '（未填写）'}`,
  ].join('\n');
}

export function caseExecutabilitySourceHash(input: CaseExecutabilityInput): string {
  const normalized = {
    title: clip(input.case_title, 200),
    priority: input.priority || '',
    type: input.case_type || '',
    precondition: clip(input.precondition, 400),
    steps: caseStepsText(input.steps),
    expected: clip(input.expected, 400),
  };
  return createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex');
}

export function caseExecutabilityQuestions(): Record<string, DecisionQuestion> {
  return {
    steps_executable: {
      type: 'score',
      instructions: '按测试步骤的明确可执行程度打分（执行者照做能否得到可与预期对比的结果）',
      criteria: [
        '没有测试步骤，或步骤与用例目标无关',
        '步骤严重缺失，照做无法得到结果',
        '步骤基本完整，但操作对象、入口或数据含糊',
        '步骤具体可操作，照做即可得到可与预期对比的结果',
      ],
    },
    expected_verifiable: {
      type: 'noul',
      instructions: '预期结果是否可观察、可判定（执行后能明确回答通过或不通过）？',
      criteria: { true: '可观察可判定', false: '含糊或主观，无法判定通过与否' },
    },
    precondition_adequate: {
      type: 'noul',
      instructions: '前置条件与测试数据是否足以让执行者直接开始执行？',
      criteria: { true: '前置充分', false: '缺少账号、数据或环境准备说明' },
    },
    boundary_covered: {
      type: 'noul',
      instructions: '该用例是否覆盖了边界或异常分支，而不是只有正常主流程？',
      criteria: { true: '覆盖边界/异常', false: '仅覆盖正常主流程' },
    },
  };
}

export function interpretCaseExecutability(
  answers: Record<string, DecisionAnswer>,
  options: { minConfidence: number }
): DecisionFinding[] {
  const findings: DecisionFinding[] = [];

  const steps = answers.steps_executable;
  const score = typeof steps?.score === 'number' ? steps.score : null;
  if (score != null) {
    if (score >= 2.5) {
      findings.push({ code: 'steps_executable', level: 'pass', message: `步骤明确可执行（评分 ${score.toFixed(1)}/3），照做即可对比预期`, probability: null, confidence: confidenceOf(steps) });
    } else if (score >= 1) {
      findings.push({ code: 'steps_executable', level: 'suggestion', message: `步骤可执行性不足（评分 ${score.toFixed(1)}/3）：建议明确操作对象、入口与所用的测试数据`, probability: null, confidence: confidenceOf(steps) });
    } else {
      findings.push({ code: 'steps_executable', level: 'suggestion', message: '缺少有效测试步骤，执行者无法照做，建议按操作顺序补全', probability: null, confidence: confidenceOf(steps) });
    }
  }

  const expected = answers.expected_verifiable;
  const expectedP = typeof expected?.noul === 'number' ? expected.noul : null;
  if (expectedP != null) {
    findings.push(
      expectedP >= 0.7
        ? { code: 'expected_verifiable', level: 'pass', message: '预期结果可观察、可判定', probability: conclusionProbability(expectedP, true), confidence: confidenceOf(expected) }
        : { code: 'expected_verifiable', level: 'suggestion', message: '预期结果含糊或主观，无法判定通过与否，建议改写为具体的可观察表现', probability: conclusionProbability(expectedP, false), confidence: confidenceOf(expected) }
    );
  }

  const precondition = answers.precondition_adequate;
  const preconditionP = typeof precondition?.noul === 'number' ? precondition.noul : null;
  if (preconditionP != null) {
    findings.push(
      preconditionP >= 0.7
        ? { code: 'precondition_adequate', level: 'pass', message: '前置条件与测试数据充分，可直接开始执行', probability: conclusionProbability(preconditionP, true), confidence: confidenceOf(precondition) }
        : { code: 'precondition_adequate', level: 'suggestion', message: '前置条件或测试数据不足，执行前需要先补齐账号、数据或环境说明', probability: conclusionProbability(preconditionP, false), confidence: confidenceOf(precondition) }
    );
  }

  const boundary = answers.boundary_covered;
  const boundaryP = typeof boundary?.noul === 'number' ? boundary.noul : null;
  if (boundaryP != null) {
    findings.push(
      boundaryP >= 0.5
        ? { code: 'boundary_covered', level: 'pass', message: '已覆盖边界或异常分支', probability: conclusionProbability(boundaryP, true), confidence: confidenceOf(boundary) }
        : { code: 'boundary_covered', level: 'suggestion', message: '仅覆盖正常主流程，建议补充边界值、空值或异常操作的用例', probability: conclusionProbability(boundaryP, false), confidence: confidenceOf(boundary) }
    );
  }
  return applyConfidenceDowngrade(findings, options.minConfidence);
}
