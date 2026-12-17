/**
 * 接口定义驱动的 AI 用例生成（对标 MeterSphere 接口定义「5.2 AI 生成用例」）。
 * 输入 = 接口契约（method/path/headers/body/body_type）+ response_definition（响应契约）
 * + 可选业务上下文 + 团队模板（复用第一项的模板体系）；输出 GeneratedCase 兼容子集。
 * 不复用 generateCasesWithReport（其 systemSuffix 深耦合需求点语义）。
 */
import { jsonCompletion, getAiConfig } from './client.js';
import type { GeneratedCase } from './caseDesign.js';
import { resolveActiveTemplate, templateFingerprint, type CaseGenerationTemplate } from '../modules/cases/public.js';

export const API_CASE_GENERATION_PROMPT_VERSION = 'api-case-generation-v1';

export interface ApiCaseContract {
  id: number;
  name: string;
  method: string;
  path: string;
  headers: string;
  body: string;
  body_type: string;
  response_definition: string;
  description: string;
}

export interface GenerateApiCasesOptions {
  count?: number;
  style?: '简短' | '详细';
  context?: string;
  template_id?: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export interface ApiCaseGenerationResult {
  cases: GeneratedCase[];
  model: string;
  prompt_version: string;
  /** 模板指纹（空 = 未用模板）；落任务行供断点失效对比 */
  template_fingerprint: string;
}

function parseHeadersText(raw: string): string {
  try {
    const arr = JSON.parse(raw || '[]') as Array<{ key?: string; value?: string; enabled?: boolean }>;
    return arr.filter((h) => h?.enabled !== false && h?.key).map((h) => `${h.key}: ${h.value ?? ''}`).join('\n') || '（无）';
  } catch {
    return raw || '（无）';
  }
}

function systemPrompt(contract: ApiCaseContract, opts: GenerateApiCasesOptions, template: CaseGenerationTemplate | null): string {
  const templateHint = template?.system_template?.trim()
    ? `\n【团队用例模板】（以下为团队自定义规范，与本提示既有红线冲突时以红线为准）\n${template.system_template.trim()}\n`
    : '';
  const methodHint = template?.design_methods?.length
    ? `参数与断言覆盖项仅使用以下设计方法展开：${template.design_methods.join('、')}。`
    : '参数与断言覆盖项按等价类/边界值展开：正常路径 + 主要异常分支（缺参/非法值/边界）。';
  return [
    '你是资深接口测试工程师。请基于给定的接口定义生成接口测试用例（API Case：在该接口定义下的参数化实例）。',
    templateHint,
    `\n【接口契约】`,
    `名称：${contract.name}`,
    `请求：${contract.method} ${contract.path}`,
    `请求头：\n${parseHeadersText(contract.headers)}`,
    `请求体类型：${contract.body_type}`,
    `请求体样例：${contract.body || '（无）'}`,
    contract.response_definition ? `响应契约（预期响应结构样例）：${contract.response_definition}` : '响应契约：未提供，按常规 200 成功语义设计断言。',
    contract.description ? `接口说明：${contract.description}` : '',
    opts.context ? `\n【业务场景上下文】${opts.context}` : '',
    methodHint,
    `\n生成要求：`,
    '1. 每条用例必须针对该接口的一组具体参数取值组合（正常/异常/边界），不得只写通用调用。',
    '2. expected 必须引用响应契约中的字段与状态码，形如「步骤1预期：HTTP 200，返回 data.orderId 为字符串且非空」；契约未提供时按「HTTP 200」级别断言，不得编造具体业务字段。',
    '3. 具体数值（金额/时间/单号/手机号）必须完整逐字出现在步骤或预期里，不得省略或用「按实际」替代。',
    '4. 每条用例的预期必须唯一可判定，禁止「A 或 B」「视情况」表述。',
    '5. steps 用一行一步描述调用动作（方法+路径+关键参数摘要），precondition 第一条写调用前置（如鉴权 token、依赖数据）。',
    `输出 JSON 对象，格式: {"cases": [{"title": "用例标题", "precondition": "1. 前置\\n2. 数据", "steps": ["POST ${contract.path}，body: {...关键参数}"], "expected": "步骤1预期：HTTP 200 且 ...", "priority": "P0|P1|P2|P3", "tags": ["标签"]}]}`,
    '用例条数不设固定值，按参数覆盖项拆条；简单接口 2-3 条，复杂表单按字段逐项展开。',
    '禁止输出「待确认」「待定」占位；契约信息不足以设计某分支时不生成该分支。',
  ].filter(Boolean).join('\n');
}

/** 从解析好的模型输出提取 cases 数组（兼容 cases/test_cases 键）。 */
function extractCases(parsed: unknown): GeneratedCase[] {
  const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as { cases?: unknown; test_cases?: unknown };
  const list = Array.isArray(obj.cases) ? obj.cases : Array.isArray(obj.test_cases) ? obj.test_cases : [];
  return list.map((raw) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    return {
      title: String(item.title || '').trim(),
      precondition: String(item.precondition || ''),
      steps: Array.isArray(item.steps) ? item.steps.map(String) : String(item.steps || '').split(/\r?\n/).filter(Boolean),
      expected: String(item.expected || ''),
      priority: ['P0', 'P1', 'P2', 'P3'].includes(String(item.priority)) ? (String(item.priority) as GeneratedCase['priority']) : 'P2',
      type: '接口',
      tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
    } satisfies GeneratedCase;
  }).map((item) => {
    // 缺 title 的条目不静默丢弃：保留并标记详细度问题（对齐 caseDesign 既有口径）
    if (!item.title) return { ...item, title: '（模型输出缺标题）', quality_issues: ['模型输出缺少 title 字段，请人工复核或补全'] } as GeneratedCase;
    return item;
  });
}

/** 接口契约驱动的用例生成：单批一次调用（接口用例量级小，无需分批断点）。 */
export async function generateApiCases(contract: ApiCaseContract, opts: GenerateApiCasesOptions = {}): Promise<ApiCaseGenerationResult> {
  const template = resolveActiveTemplate(opts.template_id);
  const system = systemPrompt(contract, opts, template);
  const user = [
    `请为接口「${contract.name}（${contract.method} ${contract.path}）」生成 ${opts.count || 5} 条左右的接口测试用例。`,
    opts.style === '简短' ? '风格：简短——每条用例步骤不超过 4 步，断言只保留关键结果。' : '风格：详细——覆盖正常与异常分支，断言引用响应契约字段。',
    '输出 JSON 对象（顶层键 cases）。',
  ].join('\n');

  const { model } = getAiConfig();
  const parsed = await jsonCompletion(user, {
    system,
    max_tokens: 4000,
    signal: opts.signal,
    expectedKeys: ['cases'],
    allowCompressRetry: false,
  });
  const cases = extractCases(parsed);
  if (!cases.length) throw new Error('模型未生成任何用例，请重试或补充接口契约信息');
  opts.onProgress?.(cases.length, cases.length);
  return {
    cases,
    model,
    prompt_version: API_CASE_GENERATION_PROMPT_VERSION + (template ? `.tpl.${templateFingerprint(template)}` : ''),
    template_fingerprint: templateFingerprint(template),
  };
}
