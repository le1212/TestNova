import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDecisionPrompt,
  decide,
  validateDecisionAnswers,
  DecisionError,
  type DecisionConfig,
  type DecisionQuestions,
} from '../src/ai/decisionEngine.js';

const questions: DecisionQuestions = {
  clarity: { type: 'noul', instructions: '预期与实际是否明确', criteria: { true: '明确', false: '模糊' } },
  severity: { type: 'choice', instructions: '严重程度', criteria: { low: '轻微', high: '严重' } },
  completeness: { type: 'score', instructions: '复现完整度', criteria: ['没有步骤', '模糊', '基本完整', '可直接复现'] },
};

const config: DecisionConfig = { enabled: true, model: 'test-model', min_confidence: 0.6, max_concurrency: 2 };

test('buildDecisionPrompt：待评审内容与全部问题口径都进入提示词', () => {
  const prompt = buildDecisionPrompt('【标题】支付失败', questions);
  assert.match(prompt, /支付失败/);
  assert.match(prompt, /clarity/);
  assert.match(prompt, /成立=明确；不成立=模糊/);
  assert.match(prompt, /low=轻微；high=严重/);
  assert.match(prompt, /0分=没有步骤/);
  assert.match(prompt, /只输出 JSON/);
});

test('decide：通过注入的模型输出规范化 answers，并返回模型与耗时', async () => {
  const result = await decide('state', questions, {
    config,
    completion: async () => ({
      answers: {
        clarity: { type: 'noul', noul: 0.82, confidence: 0.9 },
        severity: { type: 'choice', choice: 'high', confidence: 0.75 },
        completeness: { type: 'score', score: 2.4, confidence: 0.8 },
      },
    }) as any,
  });
  assert.equal(result.answers.clarity.noul, 0.82);
  assert.equal(result.answers.severity.choice, 'high');
  assert.equal(result.answers.completeness.score, 2.4);
  assert.equal(result.model, 'test-model');
  assert.ok(result.latency_ms >= 0);
  assert.deepEqual(result.usage, { input_tokens: 0, output_tokens: 0 });
});

test('decide：模型漏题、选项越界或置信度越界一律拒绝，不带病消费', async () => {
  await assert.rejects(
    decide('state', questions, {
      config,
      completion: async () => ({ answers: { clarity: { type: 'noul', noul: 0.8 } } }) as any,
    }),
    (error: unknown) => error instanceof DecisionError && error.code === 'validation'
  );
  assert.throws(
    () => validateDecisionAnswers({ clarity: { type: 'noul', noul: 1.2 } }, { clarity: questions.clarity }),
    /noul/
  );
  assert.throws(
    () => validateDecisionAnswers({
      clarity: { type: 'noul', noul: 0.5 },
      severity: { type: 'choice', choice: 'critical' },
      completeness: { type: 'score', score: 1 },
    }, questions),
    /选项不在定义范围内/
  );
  assert.throws(
    () => validateDecisionAnswers({
      clarity: { type: 'noul', noul: 0.5, confidence: 2 },
      severity: { type: 'choice', choice: 'low' },
      completeness: { type: 'score', score: 1 },
    }, questions),
    /置信度越界/
  );
});

test('decide：统一 AI 配置缺失时直接给出可操作提示，不调用模型', async () => {
  let called = false;
  await assert.rejects(
    decide('state', questions, {
      config: { ...config, enabled: false },
      completion: (async () => { called = true; return {}; }) as any,
    }),
    (error: unknown) => error instanceof DecisionError && error.code === 'not_configured' && /系统设置/.test(error.message)
  );
  assert.equal(called, false);
});
