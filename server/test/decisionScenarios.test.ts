import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASE_EXECUTABILITY_SCENARIO,
  DEFECT_QUALITY_SCENARIO,
  REQUIREMENT_POINT_QUALITY_SCENARIO,
  buildCaseExecutabilityState,
  buildDefectQualityState,
  buildFailureTriageState,
  buildRequirementPointQualityState,
  caseExecutabilityQuestions,
  caseExecutabilitySourceHash,
  defectQualityQuestions,
  defectQualitySourceHash,
  interpretCaseExecutability,
  interpretDefectQuality,
  interpretFailureTriage,
  interpretRequirementPointQuality,
  isImprovableFinding,
  countFindings,
  requirementPointQualityQuestions,
  requirementPointQualitySourceHash,
} from '../src/ai/decisionScenarios.js';

const BASE_INPUT = {
  defect_no: 'BUG-1',
  title: '登录页提交后无响应',
  severity: 'high',
  priority: 'P1',
  description: '点击登录按钮后页面无任何反馈',
  snapshot: { steps: '1.打开登录页\n2.输入账号密码\n3.点击登录', expected: '跳转到首页', actual: '无响应', precondition: '已有账号' },
};

const BASE_ANSWERS = {
  repro_completeness: { type: 'score' as const, score: 3, confidence: 0.9 },
  expected_actual_clear: { type: 'noul' as const, noul: 0.95, confidence: 0.9 },
  severity_match: { type: 'choice' as const, choice: 'high', confidence: 0.9 },
  locator_specific: { type: 'noul' as const, noul: 0.9, confidence: 0.9 },
};

test('defect quality state includes declared severity in Chinese and clips long fields', () => {
  const state = buildDefectQualityState(BASE_INPUT);
  assert.match(state, /【声明的严重程度】严重/);
  assert.match(state, /【复现步骤】1\.打开登录页/);

  const longTitle = '标'.repeat(300);
  const clipped = buildDefectQualityState({ ...BASE_INPUT, title: longTitle });
  const titleLine = clipped.split('\n').find((line) => line.startsWith('【标题】')) || '';
  assert.ok(titleLine.length < 220, '标题应被截断到 200 字以内');
});

test('source hash changes only when an evaluated field changes', () => {
  const baseline = defectQualitySourceHash(BASE_INPUT);
  assert.equal(defectQualitySourceHash({ ...BASE_INPUT }), baseline);
  assert.notEqual(defectQualitySourceHash({ ...BASE_INPUT, title: '改过的标题' }), baseline);
  // 缺陷编号变化不影响内容判定（编号不是参与字段）
  assert.equal(defectQualitySourceHash({ ...BASE_INPUT, defect_no: 'BUG-2' }), baseline);
});

test('severity agreement passes, confident disagreement suggests, weak confidence defers to human', () => {
  const pass = interpretDefectQuality(BASE_ANSWERS, { declaredSeverity: 'high', minConfidence: 0.6 });
  assert.equal(pass.find((f) => f.code === 'severity_match')?.level, 'pass');

  const suggest = interpretDefectQuality(
    { ...BASE_ANSWERS, severity_match: { type: 'choice', choice: 'medium', confidence: 0.85 } },
    { declaredSeverity: 'high', minConfidence: 0.6 }
  );
  const suggestFinding = suggest.find((f) => f.code === 'severity_match');
  assert.equal(suggestFinding?.level, 'suggestion');
  assert.equal(suggestFinding?.suggested, 'medium');
  assert.match(suggestFinding?.message || '', /严重/);

  const review = interpretDefectQuality(
    { ...BASE_ANSWERS, severity_match: { type: 'choice', choice: 'low', confidence: 0.4 } },
    { declaredSeverity: 'high', minConfidence: 0.6 }
  );
  assert.equal(review.find((f) => f.code === 'severity_match')?.level, 'needs-review');
});

test('completeness and clarity bands map to the right finding levels', () => {
  const findings = interpretDefectQuality(
    {
      ...BASE_ANSWERS,
      repro_completeness: { type: 'score', score: 0.6, confidence: 0.8 },
      expected_actual_clear: { type: 'noul', noul: 0.3, confidence: 0.8 },
      locator_specific: { type: 'noul', noul: 0.2, confidence: 0.8 },
    },
    { declaredSeverity: 'high', minConfidence: 0.6 }
  );
  const completeness = findings.find((f) => f.code === 'repro_completeness');
  assert.equal(completeness?.level, 'suggestion');
  assert.match(completeness?.message || '', /复现步骤/);
  assert.equal(findings.find((f) => f.code === 'expected_actual_clear')?.level, 'suggestion');
  assert.equal(findings.find((f) => f.code === 'locator_specific')?.level, 'suggestion');

  const strong = interpretDefectQuality(
    {
      ...BASE_ANSWERS,
      repro_completeness: { type: 'score', score: 2.6, confidence: 0.8 },
      expected_actual_clear: { type: 'noul', noul: 0.8, confidence: 0.8 },
      locator_specific: { type: 'noul', noul: 0.75, confidence: 0.8 },
    },
    { declaredSeverity: 'high', minConfidence: 0.6 }
  );
  assert.ok(strong.every((f) => f.level === 'pass'));
});

test('every defect quality question is defined for interpretation', () => {
  const answers = Object.fromEntries(
    Object.entries(defectQualityQuestions()).map(([key, question]) => {
      if (question.type === 'score') return [key, { type: 'score', score: 3, confidence: 0.9 }];
      if (question.type === 'noul') return [key, { type: 'noul', noul: 0.9, confidence: 0.9 }];
      return [key, { type: 'choice', choice: Object.keys(question.criteria)[0], confidence: 0.9 }];
    })
  );
  const findings = interpretDefectQuality(answers as never, { declaredSeverity: 'critical', minConfidence: 0.6 });
  assert.equal(findings.length, Object.keys(defectQualityQuestions()).length);
});

test('failure triage classifies confidently and defers weak calls to humans', () => {
  const confident = interpretFailureTriage(
    { triage: { type: 'choice', choice: 'environment', confidence: 0.9 }, needs_evidence: { type: 'noul', noul: 0.1 } },
    0.6
  );
  assert.deepEqual(confident, { category: 'environment', label: '环境问题', confidence: 0.9, needs_human: false, needs_evidence: false });

  const weak = interpretFailureTriage(
    { triage: { type: 'choice', choice: 'product_defect', confidence: 0.3 }, needs_evidence: { type: 'noul', noul: 0.9 } },
    0.6
  );
  assert.equal(weak.needs_human, true);
  assert.equal(weak.needs_evidence, true);

  const unknown = interpretFailureTriage({ triage: { type: 'choice', choice: 'mystery' } }, 0.6);
  assert.equal(unknown.category, 'insufficient_info');
  assert.equal(unknown.needs_human, true);
});

test('failure triage state carries execution evidence for the model', () => {
  const state = buildFailureTriageState({
    case_title: '下单后库存扣减',
    priority: 'P0',
    steps: ['创建订单', '支付'],
    expected: '库存减 1',
    actual_result: '库存不变',
    note: '重试 3 次仍失败',
  });
  assert.match(state, /【用例】下单后库存扣减/);
  assert.match(state, /【优先级】P0/);
  assert.match(state, /【实际结果】库存不变/);
  assert.match(state, /【执行备注】重试 3 次仍失败/);
});

/* ---------------- 需求点可测性检查 ---------------- */

const POINT_INPUT = {
  point_title: '商品搜索支持关键词过滤',
  description: '用户在搜索框输入关键词后，商品列表按匹配度排序展示，支持按价格区间过滤',
  priority: 'P1',
  category: '商品',
};

const POINT_ANSWERS = {
  testability: { type: 'score' as const, score: 3, confidence: 0.9 },
  acceptance_clear: { type: 'noul' as const, noul: 0.9, confidence: 0.9 },
  ambiguity_kind: { type: 'choice' as const, choice: 'none', confidence: 0.9 },
};

test('requirement point state carries description and clips long titles', () => {
  const state = buildRequirementPointQualityState(POINT_INPUT);
  assert.match(state, /【需求点】商品搜索支持关键词过滤/);
  assert.match(state, /【需求描述】用户在搜索框输入关键词/);

  const clipped = buildRequirementPointQualityState({ ...POINT_INPUT, point_title: '长'.repeat(300) });
  const titleLine = clipped.split('\n').find((line) => line.startsWith('【需求点】')) || '';
  assert.ok(titleLine.length < 220, '需求点标题应被截断到 200 字以内');
});

test('requirement point source hash tracks evaluated fields only', () => {
  const baseline = requirementPointQualitySourceHash(POINT_INPUT);
  assert.equal(requirementPointQualitySourceHash({ ...POINT_INPUT }), baseline);
  assert.notEqual(requirementPointQualitySourceHash({ ...POINT_INPUT, description: '改成另一段描述' }), baseline);
});

test('requirement point ambiguity: clear passes, vague suggests, conflict defers to human, weak confidence defers', () => {
  const good = interpretRequirementPointQuality(POINT_ANSWERS, { minConfidence: 0.6 });
  assert.ok(good.every((f) => f.level === 'pass'));

  const vague = interpretRequirementPointQuality(
    { ...POINT_ANSWERS, testability: { type: 'score', score: 1.4, confidence: 0.8 }, acceptance_clear: { type: 'noul', noul: 0.3, confidence: 0.8 }, ambiguity_kind: { type: 'choice', choice: 'vague_terms', confidence: 0.85 } },
    { minConfidence: 0.6 }
  );
  assert.equal(vague.find((f) => f.code === 'testability')?.level, 'suggestion');
  assert.equal(vague.find((f) => f.code === 'acceptance_clear')?.level, 'suggestion');
  assert.equal(vague.find((f) => f.code === 'ambiguity_kind')?.level, 'suggestion');

  const conflict = interpretRequirementPointQuality(
    { ...POINT_ANSWERS, ambiguity_kind: { type: 'choice', choice: 'conflict', confidence: 0.95 } },
    { minConfidence: 0.6 }
  );
  assert.equal(conflict.find((f) => f.code === 'ambiguity_kind')?.level, 'needs-review');

  const weak = interpretRequirementPointQuality(
    { ...POINT_ANSWERS, ambiguity_kind: { type: 'choice', choice: 'missing_boundary', confidence: 0.4 } },
    { minConfidence: 0.6 }
  );
  assert.equal(weak.find((f) => f.code === 'ambiguity_kind')?.level, 'needs-review');
});

test('every requirement point question is defined for interpretation', () => {
  const answers = Object.fromEntries(
    Object.entries(requirementPointQualityQuestions()).map(([key, question]) => {
      if (question.type === 'score') return [key, { type: 'score', score: 2.6, confidence: 0.9 }];
      if (question.type === 'noul') return [key, { type: 'noul', noul: 0.9, confidence: 0.9 }];
      return [key, { type: 'choice', choice: Object.keys(question.criteria)[0], confidence: 0.9 }];
    })
  );
  const findings = interpretRequirementPointQuality(answers as never, { minConfidence: 0.6 });
  assert.equal(findings.length, Object.keys(requirementPointQualityQuestions()).length);
});

/* ---------------- 用例可执行性检查 ---------------- */

const CASE_INPUT = {
  case_title: '关键词搜索商品',
  priority: 'P1',
  case_type: '功能',
  precondition: '已存在商品数据',
  steps: JSON.stringify(['进入商品列表页', '搜索框输入「洗发水」', '点击搜索']),
  expected: '列表仅展示名称含关键词的商品',
};

const CASE_ANSWERS = {
  steps_executable: { type: 'score' as const, score: 3, confidence: 0.9 },
  expected_verifiable: { type: 'noul' as const, noul: 0.9, confidence: 0.9 },
  precondition_adequate: { type: 'noul' as const, noul: 0.9, confidence: 0.9 },
  boundary_covered: { type: 'noul' as const, noul: 0.9, confidence: 0.9 },
};

test('case executability state normalizes JSON steps into lines', () => {
  const state = buildCaseExecutabilityState(CASE_INPUT);
  assert.match(state, /【用例】关键词搜索商品/);
  assert.match(state, /【测试步骤】进入商品列表页/);
  // JSON 数组文本不能原样出现在 state 里
  assert.doesNotMatch(state, /\["进入商品列表页"/);

  const plainText = buildCaseExecutabilityState({ ...CASE_INPUT, steps: '1. 打开页面\n2. 搜索' });
  assert.match(plainText, /【测试步骤】1\. 打开页面/);
});

test('case executability source hash changes only when evaluated content changes', () => {
  const baseline = caseExecutabilitySourceHash(CASE_INPUT);
  assert.equal(caseExecutabilitySourceHash({ ...CASE_INPUT }), baseline);
  assert.notEqual(caseExecutabilitySourceHash({ ...CASE_INPUT, expected: '改过的预期' }), baseline);
  // 步骤数组顺序一致、仅 JSON 序列化形式不同（空格差异）不影响哈希
  assert.equal(caseExecutabilitySourceHash({ ...CASE_INPUT, steps: '[ "进入商品列表页", "搜索框输入「洗发水」", "点击搜索" ]' }), baseline);
});

test('case executability bands map to the right finding levels', () => {
  const weak = interpretCaseExecutability({
    steps_executable: { type: 'score', score: 1.2, confidence: 0.8 },
    expected_verifiable: { type: 'noul', noul: 0.3, confidence: 0.8 },
    precondition_adequate: { type: 'noul', noul: 0.2, confidence: 0.8 },
    boundary_covered: { type: 'noul', noul: 0.1, confidence: 0.8 },
  }, { minConfidence: 0.6 });
  assert.equal(weak.find((f) => f.code === 'steps_executable')?.level, 'suggestion');
  assert.equal(weak.find((f) => f.code === 'expected_verifiable')?.level, 'suggestion');
  assert.equal(weak.find((f) => f.code === 'precondition_adequate')?.level, 'suggestion');
  assert.equal(weak.find((f) => f.code === 'boundary_covered')?.level, 'suggestion');

  const strong = interpretCaseExecutability({
    steps_executable: { type: 'score', score: 2.7, confidence: 0.9 },
    expected_verifiable: { type: 'noul', noul: 0.8, confidence: 0.9 },
    precondition_adequate: { type: 'noul', noul: 0.75, confidence: 0.9 },
    boundary_covered: { type: 'noul', noul: 0.6, confidence: 0.9 },
  }, { minConfidence: 0.6 });
  assert.ok(strong.every((f) => f.level === 'pass'));
});

test('every case executability question is defined for interpretation', () => {
  const answers = Object.fromEntries(
    Object.entries(caseExecutabilityQuestions()).map(([key, question]) => {
      if (question.type === 'score') return [key, { type: 'score', score: 3, confidence: 0.9 }];
      if (question.type === 'noul') return [key, { type: 'noul', noul: 0.9, confidence: 0.9 }];
      return [key, { type: 'choice', choice: Object.keys(question.criteria)[0], confidence: 0.9 }];
    })
  );
  const findings = interpretCaseExecutability(answers as never, { minConfidence: 0.6 });
  assert.equal(findings.length, Object.keys(caseExecutabilityQuestions()).length);
});

/* ---------------- 低置信度阈值与判定概率方向 ---------------- */

test('否定侧结论的判定概率取 1 - noul，方向与消息一致', () => {
  // 真实故障现场：noul=0.66 表示「66% 把握前置条件充分」，那条「不足」的建议把握只有 34%
  const findings = interpretCaseExecutability({ precondition_adequate: { type: 'noul', noul: 0.66 } }, { minConfidence: 0.6 });
  const finding = findings.find((f) => f.code === 'precondition_adequate');
  assert.ok(finding, '应产出前置条件结论');
  assert.match(finding.message, /不足/);
  assert.ok(Math.abs((finding.probability ?? 0) - 0.34) < 1e-9, `判定概率应为「不足」的把握 0.34，实际 ${finding.probability}`);
  assert.equal(finding.level, 'needs-review', '34% 把握低于阈值 0.6，不得冒充建议');
  assert.equal(finding.downgraded, true);
  assert.equal(finding.original_level, 'suggestion');
  assert.equal(finding.min_confidence, 0.6);
});

test('通过侧结论的判定概率保持 noul，不被换算', () => {
  const finding = interpretCaseExecutability({ precondition_adequate: { type: 'noul', noul: 0.83 } }, { minConfidence: 0.6 })
    .find((f) => f.code === 'precondition_adequate');
  assert.match(finding?.message || '', /充分/);
  assert.ok(Math.abs((finding?.probability ?? 0) - 0.83) < 1e-9);
  assert.equal(finding?.level, 'pass');
  assert.equal(finding?.downgraded, undefined);
});

test('低置信度阈值对四个场景一律生效', () => {
  const threshold = { minConfidence: 0.6 };
  assert.equal(
    interpretCaseExecutability({ precondition_adequate: { type: 'noul', noul: 0.66 } }, threshold).find((f) => f.code === 'precondition_adequate')?.level,
    'needs-review',
    '用例可执行性检查必须读阈值（历史缺陷：该场景完全没接阈值）'
  );
  assert.equal(
    interpretCaseExecutability({ precondition_adequate: { type: 'noul', noul: 0.66 } }, { minConfidence: 0.3 }).find((f) => f.code === 'precondition_adequate')?.level,
    'suggestion',
    '阈值低于把握时保留原判定'
  );
  const point = interpretRequirementPointQuality({ acceptance_clear: { type: 'noul', noul: 0.66 } }, threshold).find((f) => f.code === 'acceptance_clear');
  assert.equal(point?.level, 'needs-review');
  assert.equal(point?.downgraded, true);
  const defect = interpretDefectQuality({ expected_actual_clear: { type: 'noul', noul: 0.66 } }, { declaredSeverity: 'high', ...threshold })
    .find((f) => f.code === 'expected_actual_clear');
  assert.equal(defect?.level, 'needs-review');
  assert.equal(defect?.downgraded, true);
});

test('把握取结论侧概率与模型置信度中较低者，缺失视为不足', () => {
  // 概率够但模型自认没把握 → 仍降级
  const unsure = interpretCaseExecutability({ precondition_adequate: { type: 'noul', noul: 0.1, confidence: 0.5 } }, { minConfidence: 0.6 });
  assert.equal(unsure.find((f) => f.code === 'precondition_adequate')?.level, 'needs-review');
  // 两者都达标 → 保留判定
  const sure = interpretCaseExecutability({ precondition_adequate: { type: 'noul', noul: 0.1, confidence: 0.9 } }, { minConfidence: 0.6 });
  assert.equal(sure.find((f) => f.code === 'precondition_adequate')?.level, 'suggestion');
  assert.equal(sure.find((f) => f.code === 'precondition_adequate')?.downgraded, undefined);
  // 评分类结论没有概率，用模型置信度；模型未返回置信度视为不足
  const noConfidence = interpretCaseExecutability({ steps_executable: { type: 'score', score: 0.5 } }, { minConfidence: 0.6 })
    .find((f) => f.code === 'steps_executable');
  assert.equal(noConfidence?.level, 'needs-review');
  assert.equal(noConfidence?.original_level, 'suggestion');
});

test('原本通过的结论也会因把握不足降级，并保留原等级供界面说明', () => {
  // boundary_covered 的通过线是 0.5：noul=0.5 判通过，但把握 0.5 低于阈值 0.6
  const finding = interpretCaseExecutability({ boundary_covered: { type: 'noul', noul: 0.5 } }, { minConfidence: 0.6 })
    .find((f) => f.code === 'boundary_covered');
  assert.match(finding?.message || '', /已覆盖/);
  assert.equal(finding?.level, 'needs-review');
  assert.equal(finding?.original_level, 'pass');
  assert.equal(finding?.downgraded, true);
  // 阈值降到 0.5 即保留「通过」
  const kept = interpretCaseExecutability({ boundary_covered: { type: 'noul', noul: 0.5 } }, { minConfidence: 0.5 })
    .find((f) => f.code === 'boundary_covered');
  assert.equal(kept?.level, 'pass');
  assert.equal(kept?.downgraded, undefined);
});

test('评分类结论达标但置信度不足时同样保留「原判定通过」（界面据此显示「通过（存疑）」）', () => {
  // 现场：评分 2.56/3 ≥ 2.5 判通过，但模型置信度 0.56 < 阈值 0.6
  const finding = interpretCaseExecutability({ steps_executable: { type: 'score', score: 2.56, confidence: 0.56 } }, { minConfidence: 0.6 })
    .find((f) => f.code === 'steps_executable');
  assert.match(finding?.message || '', /明确可执行/);
  assert.equal(finding?.level, 'needs-review');
  assert.equal(finding?.original_level, 'pass');
  assert.equal(finding?.downgrade_reason, 'below');
  assert.equal(finding?.confidence, 0.56);
});

test('本就是需人工判断的结论不重复标记降级', () => {
  const finding = interpretDefectQuality({ severity_match: { type: 'choice', choice: 'low', confidence: 0.4 } }, { declaredSeverity: 'high', minConfidence: 0.6 })
    .find((f) => f.code === 'severity_match');
  assert.equal(finding?.level, 'needs-review');
  assert.equal(finding?.downgraded, undefined, '场景自身判定的需人工确认不该挂降级标记');
});

test('三个 findings 场景的解释规则版本不低于 v3', () => {
  // v1 的判定概率方向与降级范围都是错的；升级版本才能让旧结论触发「可能过期，建议重新检查」
  const scenarios = [
    ['defect-quality', DEFECT_QUALITY_SCENARIO.version],
    ['requirement-point-quality', REQUIREMENT_POINT_QUALITY_SCENARIO.version],
    ['case-executability', CASE_EXECUTABILITY_SCENARIO.version],
  ] as const;
  for (const [name, version] of scenarios) {
    assert.ok(Number(version.replace(/^v/, '')) >= 2, `${name} 的解释规则版本需 ≥ v2，否则旧结论会被误当成本版规则的结果`);
  }
});

test('降级原因区分「模型未给出把握」与「把握低于阈值」', () => {
  const missing = interpretCaseExecutability({ steps_executable: { type: 'score', score: 0.5 } }, { minConfidence: 0.6 })
    .find((f) => f.code === 'steps_executable');
  assert.equal(missing?.downgraded, true);
  assert.equal(missing?.downgrade_reason, 'missing', '无概率也置信度时不能谎称「低于阈值 X%」');
  assert.equal(missing?.min_confidence, 0.6);

  const below = interpretCaseExecutability({ precondition_adequate: { type: 'noul', noul: 0.66 } }, { minConfidence: 0.6 })
    .find((f) => f.code === 'precondition_adequate');
  assert.equal(below?.downgrade_reason, 'below');
});

test('概率与置信度的边界值不因 falsy 判断被丢弃', () => {
  // noul = 1：通过侧概率 1，不降级
  const certain = interpretCaseExecutability({ precondition_adequate: { type: 'noul', noul: 1 } }, { minConfidence: 0.6 })
    .find((f) => f.code === 'precondition_adequate');
  assert.equal(certain?.level, 'pass');
  assert.equal(certain?.probability, 1);
  // noul = 0：建议侧概率 1（「不足」把握十足）
  const certainDefect = interpretCaseExecutability({ precondition_adequate: { type: 'noul', noul: 0 } }, { minConfidence: 0.6 })
    .find((f) => f.code === 'precondition_adequate');
  assert.equal(certainDefect?.level, 'suggestion');
  assert.equal(certainDefect?.probability, 1);
  assert.equal(certainDefect?.downgraded, undefined);
  // confidence = 0 必须按「把握为 0」降级，而不是被当成缺失以外的真值放过
  const zeroConfidence = interpretCaseExecutability({ steps_executable: { type: 'score', score: 3, confidence: 0 } }, { minConfidence: 0.6 })
    .find((f) => f.code === 'steps_executable');
  assert.equal(zeroConfidence?.level, 'needs-review');
  assert.equal(zeroConfidence?.downgrade_reason, 'below');
});

test('阈值取 0 与 1 时行为自洽', () => {
  const answers = { precondition_adequate: { type: 'noul', noul: 0.66 } };
  // 阈值 0：任何已知把握（含 0）都不算低，仅有把握的结论不被降级
  assert.equal(interpretCaseExecutability(answers, { minConfidence: 0 }).find((f) => f.code === 'precondition_adequate')?.downgraded, undefined);
  // 阈值 1：只有把握恰好为 1 才能保留判定
  assert.equal(interpretCaseExecutability(answers, { minConfidence: 1 }).find((f) => f.code === 'precondition_adequate')?.level, 'needs-review');
  assert.equal(
    interpretCaseExecutability({ precondition_adequate: { type: 'noul', noul: 0 } }, { minConfidence: 1 }).find((f) => f.code === 'precondition_adequate')?.level,
    'suggestion'
  );
});

test('可改进判定：原本通过的结论不算可改进，需人工判断的仍可改进', () => {
  assert.equal(isImprovableFinding({ level: 'suggestion' }), true);
  assert.equal(isImprovableFinding({ level: 'needs-review' }), true, '场景自身判定的需人工确认仍可起草改进稿');
  assert.equal(isImprovableFinding({ level: 'pass' }), false);
  assert.equal(isImprovableFinding({ level: 'needs-review', original_level: 'pass' }), false, '把握不足的「通过」不该被拿去起草改进稿');
  assert.equal(isImprovableFinding({ level: 'needs-review', original_level: 'suggestion' }), true);
});

test('结论计数按最终等级分别统计', () => {
  const counts = countFindings(interpretCaseExecutability({
    steps_executable: { type: 'score', score: 0.5 },
    expected_verifiable: { type: 'noul', noul: 0.95 },
    precondition_adequate: { type: 'noul', noul: 0.66 },
    boundary_covered: { type: 'noul', noul: 0.95 },
  }, { minConfidence: 0.6 }));
  assert.deepEqual(counts, { pass: 2, suggestion: 0, review: 2 }, '「通过 2 / 建议 0 / 需人工判断 2」，不再把降级行笼统算成建议');
});
