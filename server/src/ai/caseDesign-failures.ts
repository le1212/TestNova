/** 需求测试点/用例生成：failures。 */
/** Requirement test-point extraction, case generation and failure analysis. */
import { type FailureAnalysis } from './caseDesign-report.js';

import { AiError, jsonCompletion } from './client.js';
import { formatRagContext, searchKnowledge } from './knowledge.js';
import { skillContext } from './skills.js';
import { listFailedExecutionRecords } from '../modules/ai/index.js';

/** 长文档分块后逐块调用模型（单次十秒级），以小并发池执行；并发再高容易触发服务限流（client 已带 429 退避）。 */
export async function analyzeFailures(projectId: number, roundId: number): Promise<FailureAnalysis> {
  const records = await listFailedExecutionRecords(roundId);
  if (!records.length) throw new AiError('本轮次没有失败用例可分析');
  const failureQuery = records.map((record) => record.case_title || '').filter(Boolean).join('\n');
  const ragContext = formatRagContext(await searchKnowledge(projectId, failureQuery, 6).catch(() => []));
  const system =
    (await skillContext(projectId, `分析失败用例 轮次#${roundId}`)) +
    (ragContext ? `\n${ragContext}` : '') +
    '\n你是资深测试工程师。请根据失败用例的执行信息，生成可直接粘贴到缺陷系统的缺陷描述建议。' +
    '输出 JSON 对象，格式: {"bug_reports": [{"title": "缺陷标题", "severity": "高|中|低", ' +
    '"reproduction_steps": ["步骤"], "expected": "预期", "actual": "实际", "suggestion": "修复建议"}]}。';
  const prompt = records
    .map((r, i) => {
      let snap: any = {};
      try {
        snap = JSON.parse(r.snapshot || '{}');
      } catch {
        snap = {};
      }
      return `【失败用例 ${i + 1}】标题: ${r.case_title || snap.title}\n步骤: ${JSON.stringify(snap.steps || [])}\n预期: ${snap.expected || ''}\n执行备注: ${r.note || '(无)'}\n附件: ${r.attachments || '[]'}`;
    })
    .join('\n\n');
  const result = await jsonCompletion(prompt, { system, max_tokens: 8000, expectedKeys: ['bug_reports'] });
  // 键缺失说明结构漂移，宁可报错也不能把「没建议」伪装成「分析完成但无建议」。
  if (!Array.isArray(result.bug_reports)) throw new AiError('AI 返回内容中没有 bug_reports 数组（输出可能被截断或结构不符）');
  const bugReports = result.bug_reports;
  return { bug_reports: bugReports as Array<{ title: string; severity: string; reproduction_steps: string[]; expected: string; actual: string; suggestion: string }> };
}
