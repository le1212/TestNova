/** AI 能力：测试报告叙事（摘要 / 各章分析 / 结论建议），数字由系统计算，模型只负责叙述。 */
import { analyzeDocxReportData, analyzeReportData, REPORT_AI_TIMEOUT_MS } from '../reportAnalysis.js';
import { gatherReportData } from '../../services/reportDocx.js';
import { buildReportData } from '../../services/reportGenerator.js';
import { findRoundWithProject, findVersionByIdAsync } from '../../modules/execution/public.js';
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition } from './types.js';

export const reportNarrativeCapability: AiCapabilityDefinition = {
  id: 'report-narrative',
  label: '测试报告 AI 叙事',
  description: '按版本/轮次聚合执行数据，生成摘要、各章分析、综合评估与结论建议；不参与数字计算。',
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'integer', description: '项目 ID' },
      version_id: { type: 'integer', description: '版本 ID' },
      round_id: { type: 'integer', description: '轮次 ID（可选，缺省为全部轮次）' },
      mode: { type: 'string', enum: ['docx'], description: 'docx：返回面向 Word 报告全章节的叙事' },
    },
    required: ['project_id', 'version_id'],
  },
  resolveProjectId: (input) => Number(input.project_id),
  run: async (ctx) => {
    // 只接受服务端可验证的版本/轮次标识，不接受客户端直接投喂任意数据给模型
    const versionId = Number(ctx.payload.version_id);
    const roundId = ctx.payload.round_id == null ? null : Number(ctx.payload.round_id);
    // 版本必须属于当前项目，轮次必须属于该版本：防止用别的项目的版本 ID 借道生成叙事
    const version = await findVersionByIdAsync(versionId, ctx.database) as { project_id?: number } | undefined;
    if (!version || Number(version.project_id) !== ctx.projectId) {
      throw new CapabilityError(404, 'report_data_not_found', '版本不存在或轮次不属于该版本');
    }
    if (roundId != null) {
      const round = await findRoundWithProject(roundId, ctx.database);
      if (!round || Number(round.version_id) !== versionId) {
        throw new CapabilityError(404, 'report_data_not_found', '版本不存在或轮次不属于该版本');
      }
    }
    if (ctx.payload.mode === 'docx') {
      // 与 Word 导出共用同一套聚合，模型看到的是报告里即将渲染的全部事实
      const facts = await gatherReportData(ctx.database, versionId);
      const insight = await analyzeDocxReportData(facts, { signal: ctx.signal });
      return { data: insight };
    }
    const data = await buildReportData(versionId, roundId);
    if (!data) throw new CapabilityError(404, 'report_data_not_found', '版本不存在或轮次不属于该版本');
    const insight = await analyzeReportData(data, { signal: ctx.signal });
    return { data: insight };
  },
  timeoutMs: REPORT_AI_TIMEOUT_MS + 20_000,
  auditAction: 'ai_report_narrative',
};
