import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FINDING_WRITABLE_FIELDS,
  buildImprovePrompt,
  draftFromModel,
  isRegisteredFindingCode,
  writableFieldsFor,
  type ImproveFindingInput,
} from '../src/modules/ai/index.js';
import { caseExecutabilityQuestions, interpretCaseExecutability } from '../src/ai/decisionScenarios.js';

const finding = (code: string, extra: Partial<ImproveFindingInput> = {}): ImproveFindingInput => ({
  code,
  level: 'suggestion',
  message: `${code} 的问题描述`,
  confidence: null,
  ...extra,
});

const CURRENT = { title: '取消未支付订单', precondition: '有待支付订单', steps: '1. 进入订单详情', expected: '订单取消成功' };

test('结论与可改写字段的映射：边界覆盖改步骤与预期，未登记结论不放行任何字段', () => {
  assert.deepEqual(FINDING_WRITABLE_FIELDS.precondition_adequate, ['precondition']);
  assert.deepEqual(FINDING_WRITABLE_FIELDS.steps_executable, ['steps']);
  assert.deepEqual(FINDING_WRITABLE_FIELDS.expected_verifiable, ['expected']);
  assert.deepEqual(FINDING_WRITABLE_FIELDS.boundary_covered, ['steps', 'expected']);
  assert.deepEqual([...writableFieldsFor([finding('boundary_covered')])].sort(), ['expected', 'steps']);
  // fail-closed：未登记的结论绝不能放行全部字段，否则「一次点击顺带改写无关字段」的缺陷会原样复活
  assert.equal(isRegisteredFindingCode('precondition_adequate'), true);
  assert.equal(isRegisteredFindingCode('brand_new_code'), false);
  assert.equal(writableFieldsFor([finding('brand_new_code')]).size, 0);
});

test('用例可执行性检查产出的每条结论都必须已登记（新增结论需同步登记，否则改进稿无法起草）', () => {
  const answers = Object.fromEntries(
    Object.entries(caseExecutabilityQuestions()).map(([key, question]) => {
      if (question.type === 'score') return [key, { type: 'score', score: 3, confidence: 0.9 }];
      if (question.type === 'noul') return [key, { type: 'noul', noul: 0.05 }];
      return [key, { type: 'choice', choice: Object.keys(question.criteria)[0], confidence: 0.9 }];
    })
  );
  const findings = interpretCaseExecutability(answers as never, { minConfidence: 0.6 });
  assert.ok(findings.length >= 4);
  for (const item of findings) {
    assert.ok(isRegisteredFindingCode(item.code), `结论 ${item.code} 未登记可改写字段`);
  }
});

test('提示词：只声明本次可改字段，并要求 notes 照常填写（不与范围限制自相矛盾）', () => {
  const prompt = buildImprovePrompt({ current: CURRENT, findings: [finding('precondition_adequate', { message: '前置条件或测试数据不足，执行前需要先补齐账号、数据或环境说明' })] });
  assert.match(prompt, /本次只允许改写：前置条件；测试步骤、预期结果必须返回空字符串或空数组；notes 仍需如实填写改动说明/);
  assert.match(prompt, /前置条件只保留执行者可直接开始执行所必需的条件（最小必要集）/);
  assert.match(prompt, /「确认 \/ 核对 \/ 记录基准值」这类动作属于测试步骤，不要写进前置条件/);
  assert.match(prompt, /保留原有可执行步骤，只补充或修正结论指出的部分/);
  assert.match(prompt, /前置条件或测试数据不足/);
  // 未涉及边界覆盖时不再拼入边界指引（避免诱导产出必然被裁掉的越界内容）
  assert.equal(prompt.includes('「边界覆盖」没有独立字段'), false);
});

test('提示词：边界覆盖结论改步骤与预期，并给出保留主流程的写法要求', () => {
  const prompt = buildImprovePrompt({ current: CURRENT, findings: [finding('boundary_covered', { level: 'needs-review' })] });
  const allowedLine = prompt.split('\n').find((line) => line.startsWith('本次只允许改写')) || '';
  const writablePart = allowedLine.split('；')[0];
  assert.match(writablePart, /测试步骤、预期结果/);
  assert.equal(writablePart.includes('前置条件'), false, '可改字段里不应出现前置条件');
  assert.match(allowedLine, /前置条件必须返回空字符串或空数组/, '前置条件属于「必须留空」之列，需显式点名');
  assert.match(prompt, /「边界覆盖」没有独立字段/);
  assert.match(prompt, /在保留原主流程步骤的前提下补充边界\/异常步骤/);
  assert.equal(prompt.includes('最小必要集'), false, '未涉及前置条件结论时不拼入前置条件写法要求');
});

test('草稿整形：越界字段清空并如实报告，范围内字段保留', () => {
  const result = draftFromModel({
    precondition: '改写后的前置条件',
    steps: ['步骤一', '步骤二'],
    expected: '改写后的预期',
    notes: ['补充了边界', '收紧了前置'],
  }, [finding('precondition_adequate')]);
  assert.ok(result);
  assert.equal(result.draft.precondition, '改写后的前置条件');
  assert.deepEqual(result.draft.steps, []);
  assert.equal(result.draft.expected, '');
  assert.deepEqual(result.dropped, ['steps', 'expected'], '越界内容要如实报告给界面，不静默丢弃');
  assert.deepEqual(result.draft.notes, ['补充了边界', '收紧了前置']);

  const boundary = draftFromModel({ precondition: '不该改', steps: ['边界步骤'], expected: '边界预期', notes: [] }, [finding('boundary_covered')]);
  assert.equal(boundary?.draft.precondition, '');
  assert.deepEqual(boundary?.draft.steps, ['边界步骤']);
  assert.deepEqual(boundary?.dropped, ['precondition']);

  const merged = draftFromModel({ precondition: 'P', steps: ['S'], expected: 'E', notes: [] }, [finding('precondition_adequate'), finding('expected_verifiable')]);
  assert.equal(merged?.draft.precondition, 'P');
  assert.equal(merged?.draft.expected, 'E');
  assert.deepEqual(merged?.draft.steps, []);
  assert.deepEqual(merged?.dropped, ['steps']);
});

test('草稿整形：无可用内容或结论未登记时返回 null（由路由回 502/409）', () => {
  assert.equal(draftFromModel({ steps: ['只有步骤'] }, [finding('expected_verifiable')]), null);
  assert.equal(draftFromModel({}, [finding('precondition_adequate')]), null);
  assert.equal(draftFromModel(null, [finding('precondition_adequate')]), null);
  assert.equal(draftFromModel({ precondition: 'P' }, [finding('brand_new_code')]), null, '未登记结论不放行任何字段');
  assert.equal(draftFromModel({ precondition: 'P' }, []), null);
});

test('规范化：类型不符降级为空值，绝不 String() 出 "null" 这类脏值', () => {
  const result = draftFromModel({
    precondition: '  前后留白  ',
    steps: [' 步骤 ', '', 123, null, { 动作: '点击' }, ['嵌套']],
    expected: ['第一行', '第二行'],
    notes: ['1', '2', '3', '4', '5', '6', '7', '8'],
  }, [finding('precondition_adequate'), finding('steps_executable'), finding('expected_verifiable')]);
  assert.equal(result?.draft.precondition, '前后留白');
  assert.deepEqual(result?.draft.steps, ['步骤'], '只保留字符串步骤，数字/空值/对象/数组一律丢弃');
  assert.equal(result?.draft.expected, '第一行\n第二行', '文本字段收到字符串数组时按行合并');
  assert.deepEqual(result?.draft.notes, ['1', '2', '3', '4', '5', '6']);
});

test('规范化：步骤条数超过上限即截断（极端输出兜底）', () => {
  const steps = Array.from({ length: 130 }, (_, index) => `步骤${index + 1}`);
  const result = draftFromModel({ steps }, [finding('steps_executable')]);
  assert.equal(result?.draft.steps.length, 100);
  assert.equal(result?.draft.steps[99], '步骤100');
});

test('占位数据检测：抽象代号（账号A/等级A/B/某某/xxx）按字段检出并附样本', () => {
  const result = draftFromModel({
    precondition: '已准备好测试环境',
    steps: ['在后台输入账号A与密码', '将后台等级A/B 切换为一星', '提交订单'],
    expected: '订单提交成功，无某某异常',
    notes: [],
  }, [finding('steps_executable'), finding('expected_verifiable')]);
  assert.ok(result);
  const stepHits = result.placeholders.filter((item) => item.field === 'steps');
  assert.equal(stepHits.some((item) => item.samples.includes('账号A')), true, '「账号A」必须被检出');
  assert.equal(stepHits.some((item) => item.samples.includes('等级A')), true, '「等级A」必须被检出');
  assert.equal(stepHits.some((item) => item.samples.includes('A/B')), true, '「A/B」式代号必须被检出');
  assert.equal(result.placeholders.some((item) => item.field === 'expected' && item.samples.includes('某某')), true);
  // 正常具体示例值不应误报
  const clean = draftFromModel({
    precondition: '使用手机号 13800138000 的已注册账号',
    steps: ['进入登录页', '输入 admin 与对应密码'],
    expected: '登录成功',
    notes: [],
  }, [finding('precondition_adequate')]);
  assert.equal(clean?.placeholders.length, 0, '具体示例值与真实格式数据不应触发占位告警');
});

test('提示词：测试数据规则放开为受控示例值，并注入检查的判定标准口径', () => {
  const prompt = buildImprovePrompt({ current: CURRENT, findings: [finding('steps_executable', { message: '步骤可执行性不足' })] });
  assert.match(prompt, /严禁使用「账号A」「等级A\/B」「某某」「xxx」这类抽象代号/);
  assert.match(prompt, /可以写具体的通用示例值/);
  // 判定标准同源：改进稿按检查的评分口径写，消除「盲改 → 复检更差」
  assert.match(prompt, /判定标准（改进必须对齐这个口径）/);
  assert.match(prompt, /3分=步骤具体可操作/);
});
